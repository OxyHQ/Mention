/**
 * Reading one origin's totals: three providers, each a bounded GET of a public
 * document, none of which names a reader.
 *
 * - Bluesky: `app.bsky.feed.getPosts` on the public AppView, up to
 *   {@link BLUESKY_BATCH} posts a request, through the XRPC client that honours
 *   its rate limits.
 * - X (reached through bird.makeup, which publishes no counts): FxTwitter's
 *   public status endpoint, which `activitypub/xFullText.ts` already reads.
 * - ActivityPub: the object itself, fetched signed from its own server.
 *   Mastodon puts `likes.totalItems` and `shares.totalItems` on a status (no
 *   reply total); Pleroma and Akkoma name their own fields. A server that
 *   publishes none (Lemmy, an older Mastodon) answers with empty counts.
 */

import { readResponseBody, safeFetch } from '@oxy.so/core/server';
import { asRecord, signedFetch } from '../activitypub/helpers';
import { AP_CONTENT_TYPE, USER_AGENT } from '../activitypub/constants';
import { PUBLIC_APPVIEW } from '../atproto/constants';
import { XrpcError, xrpcGet } from '../atproto/xrpcClient';
import type { OriginCounts } from './store';

/** The AppView's maximum for one `getPosts`. */
export const BLUESKY_BATCH = 25;

const REQUEST_TIMEOUT_MS = 8_000;
const MAX_JSON_BYTES = 1024 * 1024;
const FXTWITTER_STATUS_API = 'https://api.fxtwitter.com/i/status';
/** The largest number a counter here could hold; anything above is junk. */
const MAX_COUNT = 2_147_483_647;

/**
 * Why a request gave no counts, in the terms `refresh.ts` decides by:
 *  - `unreachable`: no usable answer came back (signing, DNS, network, a body
 *    that never ended). It says nothing about the post.
 *  - `status`: the server answered with this status.
 *  - `unusable`: it answered 2xx with something that is not this post.
 */
export type FetchFailure =
  | { kind: 'unreachable' }
  | { kind: 'status'; status: number; retryAfter?: string }
  | { kind: 'unusable' };

export type CountsAnswer = { kind: 'ok'; counts: OriginCounts } | FetchFailure;

function count(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= MAX_COUNT
    ? value
    : undefined;
}

/** The defined numbers only, so an absent total never reads as zero. */
function counts(values: Record<keyof OriginCounts, unknown>): OriginCounts {
  const result: OriginCounts = {};
  for (const key of ['likes', 'reposts', 'replies', 'quotes'] as const) {
    const value = count(values[key]);
    if (value !== undefined) result[key] = value;
  }
  return result;
}

/**
 * The totals of up to {@link BLUESKY_BATCH} posts by AT-URI. A post the AppView
 * does not return (deleted, hidden) is absent.
 */
export async function fetchBlueskyCounts(
  uris: readonly string[],
): Promise<{ kind: 'ok'; counts: Map<string, OriginCounts> } | FetchFailure> {
  try {
    const response = await xrpcGet<{ posts?: unknown }>(PUBLIC_APPVIEW, 'app.bsky.feed.getPosts', {
      uris: uris.slice(0, BLUESKY_BATCH),
    });
    const found = new Map<string, OriginCounts>();
    for (const raw of Array.isArray(response?.posts) ? response.posts : []) {
      const view = asRecord(raw);
      if (typeof view?.uri !== 'string') continue;
      found.set(
        view.uri,
        counts({
          likes: view.likeCount,
          reposts: view.repostCount,
          replies: view.replyCount,
          quotes: view.quoteCount,
        }),
      );
    }
    return { kind: 'ok', counts: found };
  } catch (err) {
    return err instanceof XrpcError && err.status !== undefined
      ? { kind: 'status', status: err.status }
      : { kind: 'unreachable' };
  }
}

export async function fetchXCounts(tweetId: string): Promise<CountsAnswer> {
  let raw: string;
  try {
    const { response, status, headers } = await safeFetch(`${FXTWITTER_STATUS_API}/${tweetId}`, {
      redirect: 'manual',
      headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headersTimeoutMs: REQUEST_TIMEOUT_MS,
    });
    if (status < 200 || status >= 300) {
      response.destroy();
      const retryAfter = headers['retry-after'];
      return {
        kind: 'status',
        status,
        retryAfter: typeof retryAfter === 'string' ? retryAfter : undefined,
      };
    }
    const body = await readResponseBody(response, {
      maxBytes: MAX_JSON_BYTES,
      timeoutMs: REQUEST_TIMEOUT_MS,
    });
    if (body.kind !== 'ok') return { kind: body.kind === 'too_large' ? 'unusable' : 'unreachable' };
    raw = body.body.toString('utf8');
  } catch {
    return { kind: 'unreachable' };
  }
  const tweet = asRecord(asRecord(parseJson(raw))?.tweet);
  if (tweet?.id !== tweetId) return { kind: 'unusable' };
  return {
    kind: 'ok',
    counts: counts({
      likes: tweet.likes,
      reposts: tweet.retweets,
      replies: tweet.replies,
      quotes: tweet.quotes,
    }),
  };
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

/** The totals an ActivityPub object carries about itself. */
export function activityPubCounts(object: Record<string, unknown>): OriginCounts {
  const total = (collection: unknown) => asRecord(collection)?.totalItems;
  return counts({
    likes: total(object.likes) ?? object.like_count,
    reposts: total(object.shares) ?? object.announcement_count,
    replies: total(object.replies) ?? object.repliesCount,
    quotes: undefined,
  });
}

export async function fetchActivityPubCounts(uri: string): Promise<CountsAnswer> {
  let response: Response;
  try {
    // Redirects are not followed: a stored object id is the object's address.
    response = await signedFetch(uri, AP_CONTENT_TYPE, {
      redirect: 'manual',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    return { kind: 'unreachable' };
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined);
    return {
      kind: 'status',
      status: response.status,
      retryAfter: response.headers.get('retry-after') ?? undefined,
    };
  }
  const object = asRecord(await response.json().catch(() => undefined));
  // Only the object asked for may speak for it.
  if (object?.id !== uri) return { kind: 'unusable' };
  return { kind: 'ok', counts: activityPubCounts(object) };
}
