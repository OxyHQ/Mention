/**
 * Opening an imported post is when Mention copies the replies its origin lists
 * under it: the replies feed (`GET /feed/replies/:id`, the post's page, Watch's
 * and Clips' replies, signed in or out) asks here, and the replies become posts
 * through the ordinary import (`atproto/threadReplies.ts`).
 *
 * - **The first page never waits.** The request answers with what Mention holds
 *   and says the origin's replies are on their way (`importing`); the import runs
 *   in the background and ends with a `post:replied` to the post's room, which the
 *   app reads the replies again on. A failure says `failed`, and the reader's
 *   retry reads them again.
 * - **The next pages are a signed-in reader's.** When one reaches the end of what
 *   Mention holds and the origin lists more, the next {@link REPLIES_PER_IMPORT}
 *   are copied while that page waits, at most {@link NEXT_PAGE_WAIT_MS} (the
 *   public API refuses a signed-out reader's cursor before it gets here).
 * - **Bounds**, all the origin lists' own (`originEngagement/limits.ts`, the
 *   `list` budget): the first page at most once a post per
 *   {@link FIRST_PAGE_COOLDOWN_MS}, each next page once per
 *   {@link NEXT_PAGE_CLAIM_MS}, Bluesky's per-minute request ceiling, the hourly
 *   reads fleet-wide and per person, and the host backoffs; at most
 *   {@link MAX_IN_FLIGHT} imports in one process and {@link REPLIES_PER_IMPORT}
 *   new replies per read. Without Redis nothing is read.
 *
 * Bluesky only, native or through Bridgy Fed. ActivityPub's `replies` collection
 * is not read yet: on Mastodon it lists the author's own replies only, and its
 * import would need a reason of its own in the import ledger.
 */

import type { ReplyFeedOrigin } from '@mention/shared-types';
import { readOriginRows } from '../db/posts/originEngagementRepository';
import { readPostCounters } from '../db/posts/postRepository';
import {
  emitPostEngagement,
  POST_ENGAGEMENT_EVENTS,
} from '../services/engagement/postEngagementBroadcast';
import { createCache } from '../utils/cache';
import { logger } from '../utils/logger';
import { metrics } from '../utils/metrics';
import { sleep } from '../utils/sleep';
import { ATPROTO_ENABLED } from './atproto/constants';
import {
  fetchBlueskyReplies,
  importBlueskyReplies,
  nextRepliesSlice,
  REPLIES_PER_IMPORT,
} from './atproto/threadReplies';
import {
  failureResult,
  isAppViewHostFailure,
  settleOriginFailure,
} from './originEngagement/failure';
import type { FetchFailure } from './originEngagement/fetch';
import { claimOriginReads, type OriginClaim, releaseOriginClaims } from './originEngagement/limits';
import { type OriginPost, type OriginTarget, originTarget } from './originEngagement/target';

export { REPLIES_PER_IMPORT };

/** A post's first page of origin replies is read at most this often. */
export const FIRST_PAGE_COOLDOWN_MS = 30 * 60 * 1000;
/** How long the claim of one next page keeps other readers from reading it again. */
export const NEXT_PAGE_CLAIM_MS = 30_000;
/** The longest a signed-in reader's next page waits for the replies it asked for. */
export const NEXT_PAGE_WAIT_MS = 8_000;
/** An import still `importing` after this long died with its process. */
export const IMPORT_STALE_MS = 2 * 60 * 1000;
/** Imports one process runs at once; more are refused (`failed`, retried on the next read). */
export const MAX_IN_FLIGHT = 4;
const PROGRESS_TTL_SECONDS = 24 * 60 * 60;
const POLL_MS = 500;

/** Where a post's origin replies stand, shared by every process. */
export interface RepliesProgress {
  status: 'importing' | 'failed' | 'done';
  /** Where the next page starts in the origin's list. */
  offset: number;
  /** How many replies the origin listed at the last read. */
  listed: number;
  /** When the status was written (ms). */
  at: number;
}

/** What the replies feed says about the origin's replies, and whether it has more of them. */
export interface OriginRepliesNotice {
  origin?: ReplyFeedOrigin;
  /** The origin lists replies past those copied: a signed-in reader's next page asks for them. */
  more: boolean;
}

export interface RepliesPost extends OriginPost {
  id: string;
  oxyUserId?: string | null;
  /** The replies held here, against the origin's own count. */
  stats?: { commentsCount?: number | null };
}

type BlueskyTarget = Extract<OriginTarget, { source: 'atproto' }>;

const progressCache = createCache({
  name: 'OriginRepliesProgress',
  ttlSeconds: PROGRESS_TTL_SECONDS,
});
const inFlight = new Map<string, Promise<void>>();

export const originRepliesKeys = {
  progress: (postId: string) => `origin:replies:v1:${postId}`,
  /** The claim names (`limits.ts` prefixes them). */
  firstPage: (postId: string) => `replies:${postId}:first`,
  nextPage: (postId: string, offset: number) => `replies:${postId}:${offset}`,
};

function blueskyTargetOf(post: RepliesPost): BlueskyTarget | undefined {
  if (!ATPROTO_ENABLED) return undefined;
  const target = originTarget(post);
  return target?.source === 'atproto' ? target : undefined;
}

/**
 * Whether the origin's last known count says it has no reply Mention lacks (none
 * at all, or no more than are held here): nothing is read for it. An unknown
 * count is read.
 */
async function nothingToCopy(post: RepliesPost): Promise<boolean> {
  const origin = (await readOriginRows([post.id])).get(post.id);
  const replies = origin?.replies;
  return typeof replies === 'number' && replies <= (post.stats?.commentsCount ?? 0);
}

function count(page: 'first' | 'next', result: string): void {
  metrics.incrementCounter('federation_origin_replies_total', 1, { page, result });
}

async function readProgress(postId: string): Promise<RepliesProgress | undefined> {
  return progressCache.get<RepliesProgress>(originRepliesKeys.progress(postId));
}

function writeProgress(postId: string, progress: RepliesProgress): Promise<void> {
  return progressCache.set(originRepliesKeys.progress(postId), progress);
}

function noticeOf(progress: RepliesProgress | undefined, now = Date.now()): OriginRepliesNotice {
  if (!progress) return { more: false };
  if (progress.status === 'importing') {
    const status = now - progress.at < IMPORT_STALE_MS ? 'importing' : 'failed';
    return { origin: { status, network: 'bluesky' }, more: false };
  }
  if (progress.status === 'failed') {
    return { origin: { status: 'failed', network: 'bluesky' }, more: false };
  }
  return { more: progress.offset < progress.listed };
}

const NO_MORE: OriginRepliesNotice = { more: false };

const IMPORTING: OriginRepliesNotice = {
  origin: { status: 'importing', network: 'bluesky' },
  more: false,
};

/** The post's room hears that its replies changed: the app reads them again. */
async function announce(post: RepliesPost): Promise<void> {
  const counters = await readPostCounters(post.id).catch(() => null);
  if (!counters) return;
  emitPostEngagement({
    event: POST_ENGAGEMENT_EVENTS.REPLIED,
    postId: post.id,
    ...(counters.oxyUserId ? { authorOxyUserId: counters.oxyUserId } : {}),
    imported: true,
    originReplies: true,
    counts: { replies: counters.commentsCount ?? 0 },
  });
}

/** A failed read: the host rested if it spoke for itself, the claim given back unless the post is at fault. */
async function settleFailure(
  failure: FetchFailure,
  target: BlueskyTarget,
  claimId: string,
  claimedAt: number,
  person: string | undefined,
): Promise<void> {
  await settleOriginFailure({
    failure,
    host: target.host,
    claims: [claimId],
    claimedAt,
    budget: 'list',
    person,
    aboutHost: isAppViewHostFailure,
  });
  // An AppView 500 is about the post but says nothing lasting: the reader's retry may read again.
  if (failure.kind === 'status' && failure.status >= 500 && !isAppViewHostFailure(failure.status)) {
    await releaseOriginClaims([claimId], claimedAt, 'list', person ? { person } : {});
  }
}

/**
 * One import, under a claim already taken: read the origin's list, copy the
 * next slice of it (from the start for the first page), record where it ended
 * and tell the post's room.
 */
async function runImport(input: {
  post: RepliesPost;
  target: BlueskyTarget;
  page: 'first' | 'next';
  claimId: string;
  claimedAt: number;
  person?: string;
}): Promise<void> {
  const { post, target, page, claimId, claimedAt, person } = input;
  const before = await readProgress(post.id);
  const base = { offset: before?.offset ?? 0, listed: before?.listed ?? 0 };
  await writeProgress(post.id, { status: 'importing', ...base, at: Date.now() });
  try {
    const answer = await fetchBlueskyReplies(target.uri);
    if (answer.kind !== 'ok') {
      count(page, failureResult(answer));
      await settleFailure(answer, target, claimId, claimedAt, person);
      await writeProgress(post.id, { status: 'failed', ...base, at: Date.now() });
      return;
    }
    const slice = await nextRepliesSlice(answer.replies, page === 'first' ? 0 : base.offset);
    await importBlueskyReplies(slice.fresh);
    count(page, 'ok');
    await writeProgress(post.id, {
      status: 'done',
      offset: slice.end,
      listed: answer.replies.length,
      at: Date.now(),
    });
  } catch (error) {
    count(page, 'failed');
    logger.warn('[OriginReplies] import failed', {
      postId: post.id,
      error: error instanceof Error ? error.message : String(error),
    });
    await releaseOriginClaims([claimId], claimedAt, 'list', person ? { person } : {});
    await writeProgress(post.id, { status: 'failed', ...base, at: Date.now() });
  } finally {
    await announce(post).catch(() => undefined);
  }
}

function start(post: RepliesPost, run: () => Promise<void>): Promise<void> {
  const pending = run().finally(() => inFlight.delete(post.id));
  inFlight.set(post.id, pending);
  return pending;
}

async function claim(
  target: BlueskyTarget,
  claimId: string,
  intervalMs: number,
  person: string | undefined,
): Promise<OriginClaim> {
  return claimOriginReads({
    budget: 'list',
    source: 'atproto',
    host: target.host,
    person,
    posts: [{ postId: claimId, intervalMs }],
  });
}

/**
 * The replies feed's first page of `post`: start copying the origin's replies
 * when they are due, and say where they stand. Never waits for the origin, never
 * throws; `undefined` for a post with no origin replies to read.
 */
export async function originRepliesForFirstPage(
  post: RepliesPost,
  viewerId?: string,
): Promise<OriginRepliesNotice | undefined> {
  const target = blueskyTargetOf(post);
  if (!target) return undefined;
  try {
    if (inFlight.has(post.id)) return IMPORTING;
    const [progress, nothing] = await Promise.all([readProgress(post.id), nothingToCopy(post)]);
    if (nothing) return progress ? noticeOf(progress) : undefined;
    if (inFlight.size >= MAX_IN_FLIGHT) {
      count('first', 'busy');
      return progress
        ? noticeOf(progress)
        : { origin: { status: 'failed', network: 'bluesky' }, more: false };
    }
    const claimId = originRepliesKeys.firstPage(post.id);
    const claimed = await claim(target, claimId, FIRST_PAGE_COOLDOWN_MS, viewerId);
    if (claimed.status === 'ok' && claimed.claimed.length > 0) {
      void start(post, () =>
        runImport({
          post,
          target,
          page: 'first',
          claimId,
          claimedAt: claimed.claimedAt,
          person: viewerId,
        }),
      );
      return IMPORTING;
    }
    if (claimed.status !== 'ok') count('first', claimed.status);
    // Refused, or read lately: what is known. Nothing known after a refusal is no answer yet.
    if (progress) return noticeOf(progress);
    return claimed.status === 'ok'
      ? { more: false }
      : { origin: { status: 'failed', network: 'bluesky' }, more: false };
  } catch (error) {
    logger.warn('[OriginReplies] could not start an import', {
      postId: post.id,
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

/**
 * A signed-in reader reached the end of the replies Mention holds: copy the next
 * page the origin lists, waiting at most `waitMs` (an import still running then
 * goes on, and the reader's next request finds it). Never throws.
 */
export async function importNextOriginReplies(
  post: RepliesPost,
  viewerId: string,
  waitMs: number = NEXT_PAGE_WAIT_MS,
): Promise<OriginRepliesNotice | undefined> {
  const target = blueskyTargetOf(post);
  if (!target) return undefined;
  const deadline = Date.now() + waitMs;
  const remaining = () => Math.max(0, deadline - Date.now());
  try {
    // An import of this post running here or elsewhere is waited for, not doubled.
    let progress = await readProgress(post.id);
    while (remaining() > 0) {
      const running = inFlight.get(post.id);
      if (running) {
        await Promise.race([running, sleep(remaining())]);
      } else if (progress?.status === 'importing' && Date.now() - progress.at < IMPORT_STALE_MS) {
        await sleep(Math.min(POLL_MS, remaining()));
      } else {
        break;
      }
      progress = await readProgress(post.id);
    }
    if (inFlight.has(post.id)) return IMPORTING;
    if (progress?.status !== 'done' || progress.offset >= progress.listed)
      return noticeOf(progress);
    // A page refused now ends the list for this request: answering `more` would only send the
    // reader straight back to be refused again.
    if (inFlight.size >= MAX_IN_FLIGHT) {
      count('next', 'busy');
      return NO_MORE;
    }

    const claimId = originRepliesKeys.nextPage(post.id, progress.offset);
    const claimed = await claim(target, claimId, NEXT_PAGE_CLAIM_MS, viewerId);
    if (claimed.status !== 'ok' || claimed.claimed.length === 0) {
      count('next', claimed.status === 'ok' ? 'claimed-elsewhere' : claimed.status);
      return NO_MORE;
    }
    const running = start(post, () =>
      runImport({
        post,
        target,
        page: 'next',
        claimId,
        claimedAt: claimed.claimedAt,
        person: viewerId,
      }),
    );
    await Promise.race([running, sleep(remaining())]);
    if (inFlight.has(post.id)) return IMPORTING;
    return noticeOf(await readProgress(post.id));
  } catch (error) {
    logger.warn('[OriginReplies] could not import the next page', {
      postId: post.id,
      error: error instanceof Error ? error.message : String(error),
    });
    return undefined;
  }
}

/** Test seam: the imports this process runs. */
export function originRepliesInFlight(postId: string): Promise<void> | undefined {
  return inFlight.get(postId);
}

/** Test seam. */
export function resetOriginReplies(): void {
  inFlight.clear();
}
