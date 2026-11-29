/**
 * The background reads of origin totals, bounded on every axis. Nothing waits
 * for them: a request asks, and the next one shows what was learned.
 *
 * - **Only what is being read.** A post is queued when it is hydrated and its
 *   snapshot is missing or older than {@link refreshIntervalMs}. There is no
 *   sweep and no backfill.
 * - **Once per interval across the fleet.** A Redis claim that is never released,
 *   so it IS the cooldown, for a failed read too. Without Redis nothing runs.
 * - **A bounded queue and two workers** per process. A full queue drops what is
 *   new, except that a post somebody opened displaces the oldest feed post.
 * - **A request budget per host** per minute per process, and a host that asks
 *   to be left alone (429, 503, refusal) is, by every process.
 */

import { readPostCounters } from '../../db/posts/postRepository';
import {
  emitPostEngagement,
  POST_ENGAGEMENT_EVENTS,
} from '../../services/engagement/postEngagementBroadcast';
import { createCache } from '../../utils/cache';
import { logger } from '../../utils/logger';
import { createRedisLock, type DistributedLock } from '../../utils/redisLock';
import { retryAfterSeconds } from '../activitypub/mastodonPublicStatuses';
import { BLUESKY_BATCH, fetchActivityPubCounts, fetchBlueskyCounts, fetchXCounts } from './counts';
import {
  refreshIntervalMs,
  writeOriginSnapshot,
  type OriginCounts,
  type OriginNetwork,
} from './store';
import type { OriginTarget } from './target';

const MINUTE_MS = 60_000;

export const MAX_PENDING = 500;
const MAX_WORKERS = 2;

/** How long this process does not ask Redis about a post it just tried. */
const RECENT_ATTEMPT_MS = 5 * MINUTE_MS;
const MAX_RECENT_ATTEMPTS = 5_000;

/** Requests per minute this process sends to one host, by the network it serves. */
export const HOST_BUDGET_PER_MINUTE: Readonly<Record<OriginNetwork, number>> = {
  /** Each request covers up to {@link BLUESKY_BATCH} posts. */
  bluesky: 60,
  /** FxTwitter documents 1,000 a minute per IP, shared with the timeline reads. */
  x: 30,
  /** One ActivityPub server: Mastodon allows 60 a minute per IP for everything. */
  activitypub: 15,
};

/** Requests per minute to all ActivityPub servers together. */
export const ACTIVITYPUB_BUDGET_PER_MINUTE = 120;

/** A refusal (401/403) names no wait. */
const REFUSED_BACKOFF_SECONDS = 60 * 60;
/** A server error or a dead host: shorter, it may be one bad object. */
const ERROR_BACKOFF_SECONDS = 5 * 60;

const backoff = createCache({
  name: 'OriginEngagementBackoff',
  ttlSeconds: REFUSED_BACKOFF_SECONDS,
});
const backoffKey = (host: string) => `engagement:origin:backoff:v1:${host}`;

export interface OriginRefreshJob {
  postId: string;
  target: OriginTarget;
  /** Epoch ms of the post: how often its totals still move. */
  createdAt: number;
  /** Somebody opened this post: it goes first, and its room hears the result. */
  live: boolean;
}

const pending = new Map<string, OriginRefreshJob>();
const recentAttempts = new Map<string, number>();
const spent = new Map<string, number>();
let spentWindow = 0;
let workers = 0;
let idle: Array<() => void> = [];
let lock: DistributedLock | undefined;

/** Test seam: empty the queue and forget budgets and attempts. */
export function resetOriginRefresh(): void {
  pending.clear();
  recentAttempts.clear();
  spent.clear();
  spentWindow = 0;
  lock = undefined;
}

/** Test seam: resolves once no worker is running. */
export function originRefreshIdle(): Promise<void> {
  if (workers === 0) return Promise.resolve();
  return new Promise((resolve) => idle.push(resolve));
}

/** Queue reads that are due. Never throws, never awaits anything. */
export function requestOriginRefresh(jobs: readonly OriginRefreshJob[]): void {
  const now = Date.now();
  for (const job of jobs) {
    if ((recentAttempts.get(job.postId) ?? 0) > now) continue;
    const queued = pending.get(job.postId);
    if (queued) {
      queued.live ||= job.live;
      continue;
    }
    if (pending.size >= MAX_PENDING) {
      if (!job.live) continue;
      const displaced = [...pending.values()].find((candidate) => !candidate.live);
      if (!displaced) continue;
      pending.delete(displaced.postId);
    }
    pending.set(job.postId, { ...job });
  }
  while (workers < MAX_WORKERS && pending.size > 0) {
    workers += 1;
    // A macrotask later, so the caller's own response is never behind the queue.
    setImmediate(() => void work());
  }
}

/** The next request's posts: an opened post first; Bluesky ones travel together. */
function takeBatch(): OriginRefreshJob[] {
  const queued = [...pending.values()].sort((a, b) => Number(b.live) - Number(a.live));
  const first = queued[0];
  if (!first) return [];
  const batch =
    first.target.network === 'bluesky'
      ? queued.filter((job) => job.target.network === 'bluesky').slice(0, BLUESKY_BATCH)
      : [first];
  for (const job of batch) pending.delete(job.postId);
  return batch;
}

/** Whether one more request to `target`'s host fits this minute; counts it if so. */
function spendBudget(target: OriginTarget, now = Date.now()): boolean {
  const window = Math.floor(now / MINUTE_MS);
  if (window !== spentWindow) {
    spent.clear();
    spentWindow = window;
  }
  const take = (key: string, limit: number) => {
    const used = spent.get(key) ?? 0;
    if (used >= limit) return false;
    spent.set(key, used + 1);
    return true;
  };
  const fits = take(target.host, HOST_BUDGET_PER_MINUTE[target.network]);
  if (target.network !== 'activitypub') return fits;
  return fits && take('activitypub:all', ACTIVITYPUB_BUDGET_PER_MINUTE);
}

function rememberAttempt(postId: string): void {
  if (recentAttempts.size >= MAX_RECENT_ATTEMPTS) {
    const oldest = recentAttempts.keys().next().value;
    if (oldest !== undefined) recentAttempts.delete(oldest);
  }
  recentAttempts.set(postId, Date.now() + RECENT_ATTEMPT_MS);
}

/** The posts of `batch` whose interval this process now holds. */
async function claim(batch: readonly OriginRefreshJob[]): Promise<OriginRefreshJob[]> {
  lock ??= createRedisLock();
  const held: OriginRefreshJob[] = [];
  for (const job of batch) {
    const attempt = await lock.tryAcquire(
      `engagement:origin:claim:v1:${job.postId}`,
      refreshIntervalMs(job.createdAt),
    );
    if (attempt.status === 'unavailable') break;
    rememberAttempt(job.postId);
    if (attempt.status === 'acquired') held.push(job);
  }
  return held;
}

async function leaveAlone(host: string, status?: number, retryAfter?: string): Promise<void> {
  // 404/410 is about the one post.
  if (status === 404 || status === 410) return;
  const seconds =
    status === 429 || status === 503
      ? retryAfterSeconds(retryAfter)
      : status === 401 || status === 403
        ? REFUSED_BACKOFF_SECONDS
        : status === undefined || status >= 500
          ? ERROR_BACKOFF_SECONDS
          : undefined;
  if (seconds === undefined) return;
  await backoff.set(backoffKey(host), true, { ttlSeconds: seconds });
}

/** Store what was read and, for an opened post, tell whoever is looking at it. */
async function settle(
  job: OriginRefreshJob,
  network: OriginNetwork,
  counts: OriginCounts,
): Promise<void> {
  // Stored even when empty: "this origin publishes no totals" is an answer too.
  await writeOriginSnapshot(job.postId, { ...counts, network, fetchedAt: Date.now() });
  if (!job.live || Object.keys(counts).length === 0) return;
  const stored = await readPostCounters(job.postId);
  if (!stored) return;
  // The stored counters: the broadcast itself applies the totals just written.
  emitPostEngagement({
    event: POST_ENGAGEMENT_EVENTS.LIKED,
    postId: job.postId,
    ...(stored.oxyUserId ? { authorOxyUserId: stored.oxyUserId } : {}),
    counts: {
      likes: stored.likesCount,
      boosts: stored.boostsCount,
      replies: stored.commentsCount,
    },
  });
}

async function run(batch: OriginRefreshJob[]): Promise<void> {
  const [first] = batch;
  const { host } = first.target;
  // Both checks come BEFORE the claim: a post skipped here is tried by its next
  // reader instead of waiting out an interval nothing was read in. Only X and
  // ActivityPub failures back a host off here: the XRPC client paces Bluesky.
  if (await backoff.has(backoffKey(host))) return;
  if (!spendBudget(first.target)) return;
  const held = await claim(batch);
  if (held.length === 0) return;

  if (first.target.network === 'bluesky') {
    const targets = held.map((job) => ({
      job,
      uri: job.target.network === 'bluesky' ? job.target.uri : '',
    }));
    const answer = await fetchBlueskyCounts(targets.map(({ uri }) => uri));
    if (answer.kind !== 'ok') return;
    for (const { job, uri } of targets) {
      const counts = answer.counts.get(uri);
      if (counts) await settle(job, 'bluesky', counts);
    }
    return;
  }

  const [job] = held;
  const { target } = job;
  const answer =
    target.network === 'x'
      ? await fetchXCounts(target.tweetId)
      : target.network === 'activitypub'
        ? await fetchActivityPubCounts(target.uri)
        : undefined;
  if (!answer) return;
  if (answer.kind !== 'ok') {
    await leaveAlone(host, answer.status, answer.retryAfter);
    return;
  }
  await settle(job, target.network, answer.counts);
}

async function work(): Promise<void> {
  try {
    for (let batch = takeBatch(); batch.length > 0; batch = takeBatch()) {
      try {
        await run(batch);
      } catch (error) {
        logger.warn('[OriginEngagement] refresh failed', {
          network: batch[0].target.network,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
  } finally {
    workers -= 1;
    if (workers === 0) {
      for (const resolve of idle) resolve();
      idle = [];
    }
  }
}
