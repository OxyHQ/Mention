/**
 * Reading one origin's totals for the view refresh: three providers, each a
 * bounded GET of a public document, none of which names a reader. The engager
 * lists (`people.ts`) and the post check (`postCheck.ts`) use the same clients.
 *
 * - Bluesky: `app.bsky.feed.getPosts` on the public AppView, up to
 *   {@link BLUESKY_BATCH} posts a request, through the XRPC client that honours
 *   its rate limits.
 * - X (reached through bird.makeup, which publishes no counts): FxTwitter's
 *   public status endpoint, which `activitypub/xFullText.ts` already reads.
 * - ActivityPub: the object itself, fetched signed from its own server. A server
 *   that publishes no totals (Lemmy, an older Mastodon) answers with none.
 */

import { readResponseBody, safeFetch } from '@oxy.so/core/server';
import { AP_CONTENT_TYPE, USER_AGENT } from '../activitypub/constants';
import { signedFetch } from '../activitypub/helpers';
import { PUBLIC_APPVIEW } from '../atproto/constants';
import { XrpcError, type XrpcOptions, xrpcGet } from '../atproto/xrpcClient';
import { activityPubCounts, blueskyViewCounts, fxTweetCounts, type OriginCounts } from './counts';

/** The AppView's maximum for one `getPosts`. */
export const BLUESKY_BATCH = 25;

const REQUEST_TIMEOUT_MS = 8_000;
const MAX_JSON_BYTES = 1024 * 1024;
const FXTWITTER_STATUS_API = 'https://api.fxtwitter.com/i/status';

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

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** An XRPC client error in this module's terms. */
export function xrpcFailure(err: unknown): FetchFailure {
  if (!(err instanceof XrpcError) || err.status === undefined) return { kind: 'unreachable' };
  return {
    kind: 'status',
    status: err.status,
    retryAfter:
      err.retryAfterMs === undefined ? undefined : String(Math.ceil(err.retryAfterMs / 1000)),
  };
}

/**
 * The totals of up to {@link BLUESKY_BATCH} posts by AT-URI. A post the AppView
 * does not return (deleted, hidden) is absent.
 */
export async function fetchBlueskyCounts(
  uris: readonly string[],
  options?: XrpcOptions,
): Promise<{ kind: 'ok'; counts: Map<string, OriginCounts> } | FetchFailure> {
  try {
    const response = await xrpcGet<{ posts?: unknown }>(
      PUBLIC_APPVIEW,
      'app.bsky.feed.getPosts',
      { uris: uris.slice(0, BLUESKY_BATCH) },
      options,
    );
    if (!Array.isArray(response?.posts)) return { kind: 'unusable' };
    const found = new Map<string, OriginCounts>();
    for (const raw of response.posts) {
      const view = asRecord(raw);
      if (typeof view?.uri === 'string') found.set(view.uri, blueskyViewCounts(view));
    }
    return { kind: 'ok', counts: found };
  } catch (err) {
    return xrpcFailure(err);
  }
}

/** One bounded GET of a FxTwitter document. */
export async function fetchFxJson(
  url: string,
): Promise<{ kind: 'ok'; body: unknown } | FetchFailure> {
  try {
    const { response, status, headers } = await safeFetch(url, {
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
    return { kind: 'ok', body: parseJson(body.body.toString('utf8')) };
  } catch {
    return { kind: 'unreachable' };
  }
}

export async function fetchXCounts(tweetId: string): Promise<CountsAnswer> {
  const answer = await fetchFxJson(`${FXTWITTER_STATUS_API}/${tweetId}`);
  if (answer.kind !== 'ok') return answer;
  const tweet = asRecord(asRecord(answer.body)?.tweet);
  if (!tweet || tweet.id !== tweetId) return { kind: 'unusable' };
  return { kind: 'ok', counts: fxTweetCounts(tweet) };
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return undefined;
  }
}

export type DocumentAnswer = { kind: 'ok'; document: Record<string, unknown> } | FetchFailure;

/** The object `uri` names, fetched signed from its own server. */
export async function fetchActivityPubDocument(uri: string): Promise<DocumentAnswer> {
  let response: Response;
  try {
    // Redirects are not followed: a stored object id is the object's address.
    response = await signedFetch(uri, AP_CONTENT_TYPE, {
      redirect: 'manual',
      // A repeat would be a request no budget counted.
      once: true,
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
  if (!object || object.id !== uri) return { kind: 'unusable' };
  return { kind: 'ok', document: object };
}

export async function fetchActivityPubCounts(uri: string): Promise<CountsAnswer> {
  const answer = await fetchActivityPubDocument(uri);
  return answer.kind === 'ok' ? { kind: 'ok', counts: activityPubCounts(answer.document) } : answer;
}
