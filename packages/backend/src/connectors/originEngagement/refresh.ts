/**
 * The background reads of origin totals. Nothing waits for them: a request asks,
 * and the next one shows what was learned.
 *
 * - **Only what is being read.** A post is queued when it is hydrated and due.
 *   There is no sweep and no backfill.
 * - **Every limit is fleet-wide**, decided by the claim in `store.ts`: requests
 *   per host and per network, reads per hour, host backoffs, and one read per
 *   post per interval. Without Redis nothing runs.
 * - **A small queue and two workers** per process. A full queue drops what is
 *   new, except that a post somebody opened displaces the oldest feed post. A
 *   refused claim pauses this process for what was refused, so a spent budget is
 *   not asked about again and again.
 * - **A failure that says nothing about the post gives the claim back** (no
 *   answer, 429, 5xx); one about the post (403, 404, a document that is not it)
 *   keeps it until the post is next due. Only 429 and 5xx rest the host.
 */

import { logger } from '../../utils/logger';
import { retryAfterSeconds } from '../activitypub/mastodonPublicStatuses';
import {
  BLUESKY_BATCH,
  fetchActivityPubCounts,
  fetchBlueskyCounts,
  fetchXCounts,
  type FetchFailure,
} from './counts';
import {
  backOffOriginHost,
  claimOriginReads,
  refreshIntervalMs,
  releaseOriginClaims,
  writeOriginSnapshot,
  type OriginCounts,
} from './store';
import type { OriginTarget } from './target';

export const MAX_PENDING = 200;
const MAX_WORKERS = 2;

/** How long this process does not ask Redis about a post it just asked about. */
const RECENT_ATTEMPT_MS = 5 * 60_000;
const MAX_RECENT_ATTEMPTS = 2_000;

/** How long this process stops asking after each refusal. */
const PAUSE_MS = {
  backoff: 30_000,
  'host-rate': 15_000,
  'network-rate': 15_000,
  allowance: 60_000,
  unavailable: 30_000,
} as const;

/** A server error names no wait. */
const SERVER_ERROR_BACKOFF_SECONDS = 5 * 60;

export interface OriginRefreshJob {
  postId: string;
  target: OriginTarget;
  /** Epoch ms of the post: how often its totals still move. */
  createdAt: number;
  /** Somebody opened this post: it goes first. */
  priority: boolean;
}

const pending = new Map<string, OriginRefreshJob>();
const recentAttempts = new Map<string, number>();
const paused = new Map<string, number>();
let workers = 0;
let idle: Array<() => void> = [];

/** Test seam: empty the queue and forget pauses and attempts. */
export function resetOriginRefresh(): void {
  pending.clear();
  recentAttempts.clear();
  paused.clear();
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
      queued.priority ||= job.priority;
      continue;
    }
    if (pending.size >= MAX_PENDING) {
      if (!job.priority) continue;
      const displaced = [...pending.values()].find((candidate) => !candidate.priority);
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
  const queued = [...pending.values()].sort((a, b) => Number(b.priority) - Number(a.priority));
  const first = queued[0];
  if (!first) return [];
  const batch =
    first.target.network === 'bluesky'
      ? queued.filter((job) => job.target.network === 'bluesky').slice(0, BLUESKY_BATCH)
      : [first];
  for (const job of batch) pending.delete(job.postId);
  return batch;
}

/** What each refusal is about, and so what it pauses. */
function pauseKeys({ network, host }: OriginTarget) {
  return {
    backoff: `host:${host}`,
    'host-rate': `host:${host}`,
    'network-rate': `network:${network}`,
    allowance: 'all',
    unavailable: 'all',
  } as const;
}

function isPaused(target: OriginTarget, now = Date.now()): boolean {
  return Object.values(pauseKeys(target)).some((key) => (paused.get(key) ?? 0) > now);
}

function rememberAttempt(postId: string): void {
  if (recentAttempts.size >= MAX_RECENT_ATTEMPTS) {
    const oldest = recentAttempts.keys().next().value;
    if (oldest !== undefined) recentAttempts.delete(oldest);
  }
  recentAttempts.set(postId, Date.now() + RECENT_ATTEMPT_MS);
}

/**
 * What a failed request does to the claims it held. Only an answer that speaks
 * for the whole host (429, 5xx) rests it: a refusal or a missing page is about
 * one object, and no answer at all may be our own signing, DNS or network.
 */
async function settleFailure(
  host: string,
  failure: FetchFailure,
  postIds: string[],
  claimedAt: number,
): Promise<void> {
  const aboutHost = failure.kind === 'status' && (failure.status === 429 || failure.status >= 500);
  if (aboutHost) {
    const throttled = failure.status === 429 || failure.status === 503;
    await backOffOriginHost(
      host,
      throttled ? retryAfterSeconds(failure.retryAfter) : SERVER_ERROR_BACKOFF_SECONDS,
    );
  }
  if (aboutHost || failure.kind === 'unreachable') await releaseOriginClaims(postIds, claimedAt);
}

/** Store what was read. Empty counts are an answer too: this origin publishes none. */
async function store(job: OriginRefreshJob, counts: OriginCounts): Promise<void> {
  await writeOriginSnapshot(job.postId, {
    ...counts,
    network: job.target.network,
    fetchedAt: Date.now(),
  });
}

async function read(held: OriginRefreshJob[], claimedAt: number): Promise<void> {
  const [first] = held;
  const { target } = first;
  const postIds = held.map((job) => job.postId);

  if (target.network === 'bluesky') {
    const uris = held.map((job) => (job.target.network === 'bluesky' ? job.target.uri : ''));
    const answer = await fetchBlueskyCounts(uris);
    if (answer.kind !== 'ok') {
      await settleFailure(target.host, answer, postIds, claimedAt);
      return;
    }
    for (const [index, job] of held.entries()) {
      // A post the AppView omits (deleted, hidden) keeps its claim.
      const counts = answer.counts.get(uris[index]);
      if (counts) await store(job, counts);
    }
    return;
  }

  const answer =
    target.network === 'x'
      ? await fetchXCounts(target.tweetId)
      : await fetchActivityPubCounts(target.uri);
  if (answer.kind !== 'ok') {
    await settleFailure(target.host, answer, postIds, claimedAt);
    return;
  }
  await store(first, answer.counts);
}

async function run(batch: OriginRefreshJob[]): Promise<void> {
  const { target } = batch[0];
  if (isPaused(target)) return;
  const claim = await claimOriginReads({
    network: target.network,
    host: target.host,
    posts: batch.map((job) => ({
      postId: job.postId,
      intervalMs: refreshIntervalMs(job.createdAt),
    })),
  });
  if (claim.status !== 'ok') {
    paused.set(pauseKeys(target)[claim.status], Date.now() + PAUSE_MS[claim.status]);
    return;
  }
  for (const job of batch) rememberAttempt(job.postId);
  const held = claim.claimed.map((index) => batch[index]);
  if (held.length === 0) return;
  try {
    await read(held, claim.claimedAt);
  } catch (error) {
    await releaseOriginClaims(
      held.map((job) => job.postId),
      claim.claimedAt,
    );
    throw error;
  }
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
