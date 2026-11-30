/**
 * The background reads of origin totals for posts somebody is looking at.
 * Nothing waits for them: a view asks, and what is learned is stored for later
 * readers.
 *
 * - **Only what is being read.** A post is queued when it is hydrated. There is
 *   no sweep and no backfill.
 * - **Every limit is fleet-wide**, decided by the claim in `limits.ts`: requests
 *   per host and per network, reads per hour, host backoffs, and one read per
 *   post per interval. Without Redis nothing runs.
 * - **A small queue and two workers** per process. A full queue drops what is
 *   new, except that a post somebody opened displaces the oldest feed post. A
 *   refused claim pauses this process for what was refused, so a spent budget is
 *   not asked about again and again.
 * - **A failure that says nothing about the post gives the claim back** (no
 *   answer, 429, 5xx); one about the post (403, 404, a document that is not it)
 *   keeps it until the post is next due. Only 429 and 5xx rest the host.
 * - **A miss erases nothing**: a post its origin no longer returns (Bluesky), or
 *   answers 404 or 410 for (ActivityPub), only counts on its row's `miss_count`.
 *   FxTwitter answers 404 for live tweets too often for that to mean anything.
 *
 * In `shadow` the claims are taken, so the budgets are measured as they would be
 * spent, and no request is sent and no row is read or written.
 */

import { config } from '../../config';
import { readOriginRows, recordOriginMiss } from '../../db/posts/originEngagementRepository';
import type { PostOriginSource } from '../../db/schema/engagement';
import { logger } from '../../utils/logger';
import { metrics } from '../../utils/metrics';
import { retryAfterSeconds } from '../activitypub/mastodonPublicStatuses';
import type { OriginCounts } from './counts';
import {
  BLUESKY_BATCH,
  fetchActivityPubCounts,
  fetchBlueskyCounts,
  fetchXCounts,
  type FetchFailure,
} from './fetch';
import { backOffOriginHost, claimOriginReads, releaseOriginClaims } from './limits';
import { type OriginObservation, recordOriginTotals, refreshIntervalMs } from './record';
import { isHostHeld } from './hostHold';
import { reserveProcessRead, resetLocalGuard } from './localGuard';
import { tallyOrigin } from './tally';
import { type OriginPost, originTarget, type OriginTarget } from './target';

export const MAX_PENDING_REFRESHES = 200;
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

interface Job {
  postId: string;
  target: OriginTarget;
  /** Epoch ms of the post: how often its totals still move. */
  createdAt: number;
  /** Somebody opened this post: it goes first. */
  priority: boolean;
}

/** A post as a view holds it. */
export interface ViewedPost extends OriginPost {
  id?: string;
  createdAt?: unknown;
}

const pending = new Map<string, Job>();
const recentAttempts = new Map<string, number>();
const paused = new Map<string, number>();
let workers = 0;
let idle: Array<() => void> = [];

/** Test seam: empty the queue and forget pauses and attempts. */
export function resetOriginRefresh(): void {
  pending.clear();
  recentAttempts.clear();
  paused.clear();
  resetLocalGuard();
}

/** Test seam: resolves once no worker is running. */
export function originRefreshIdle(): Promise<void> {
  if (workers === 0) return Promise.resolve();
  return new Promise((resolve) => idle.push(resolve));
}

function createdAtMs(value: unknown, now: number): number {
  const ms =
    value instanceof Date ? value.getTime() : typeof value === 'string' ? Date.parse(value) : NaN;
  // Unknown counts as old: it is read least often.
  return Number.isFinite(ms) ? ms : now - 365 * 24 * 60 * 60_000;
}

/**
 * Queue a read for each imported post of a view. Never throws and does no I/O:
 * the caller's response is never behind it.
 */
export function refreshViewedOriginTotals(
  viewed: ReadonlyArray<ViewedPost>,
  options: { priority?: boolean } = {},
): void {
  if (config.federation.originTotals === 'off') return;
  const now = Date.now();
  const priority = options.priority === true;
  for (const post of viewed) {
    const { id } = post;
    if (!id || (recentAttempts.get(id) ?? 0) > now) continue;
    const target = originTarget(post);
    if (!target) continue;
    const queued = pending.get(id);
    if (queued) {
      queued.priority ||= priority;
      continue;
    }
    if (pending.size >= MAX_PENDING_REFRESHES) {
      if (!priority) continue;
      const displaced = [...pending.values()].find((candidate) => !candidate.priority);
      if (!displaced) continue;
      pending.delete(displaced.postId);
    }
    pending.set(id, { postId: id, target, createdAt: createdAtMs(post.createdAt, now), priority });
  }
  while (workers < MAX_WORKERS && pending.size > 0) {
    workers += 1;
    // A macrotask later, so the caller's own response is never behind the queue.
    setImmediate(() => void work());
  }
}

/** The next request's posts: an opened post first; Bluesky ones travel together. */
function takeBatch(): Job[] {
  const queued = [...pending.values()].sort((a, b) => Number(b.priority) - Number(a.priority));
  const first = queued[0];
  if (!first) return [];
  const batch =
    first.target.source === 'atproto'
      ? queued.filter((job) => job.target.source === 'atproto').slice(0, BLUESKY_BATCH)
      : [first];
  for (const job of batch) pending.delete(job.postId);
  return batch;
}

/** What each refusal is about, and so what it pauses. */
function pauseKeys({ source, host }: OriginTarget) {
  return {
    backoff: `host:${host}`,
    'host-rate': `host:${host}`,
    'network-rate': `network:${source}`,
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

function countRequest(source: PostOriginSource, result: string): void {
  tallyOrigin('request', source, result);
  metrics.incrementCounter('federation_origin_request_total', 1, {
    mode: config.federation.originTotals,
    source,
    result,
  });
}

function countPost(source: PostOriginSource, result: string, amount = 1): void {
  if (amount === 0) return;
  tallyOrigin('view', source, result, amount);
  metrics.incrementCounter('federation_origin_totals_total', amount, {
    mode: config.federation.originTotals,
    source,
    via: 'view',
    post: 'stored',
    result,
  });
}

/** The origin no longer shows the post: counted on its row, nothing erased. */
async function miss(job: Job): Promise<void> {
  await recordOriginMiss(job.postId);
  countPost(job.target.source, 'miss');
}

/**
 * What a failed request does to the claims it held. Only an answer that speaks
 * for the whole host (429, 5xx) rests it: a refusal or a missing page is about
 * one object, and no answer at all may be our own signing, DNS or network.
 */
async function settleFailure(failure: FetchFailure, jobs: Job[], claimedAt: number): Promise<void> {
  const [{ target }] = jobs;
  const status = failure.kind === 'status' ? failure.status : undefined;
  const aboutHost = status !== undefined && (status === 429 || status >= 500);
  const throttled = status === 429 || status === 503;
  countRequest(
    target.source,
    throttled
      ? 'throttled'
      : failure.kind === 'status'
        ? `http-${Math.floor(failure.status / 100)}xx`
        : failure.kind,
  );
  if (aboutHost) {
    await backOffOriginHost(
      target.host,
      throttled
        ? retryAfterSeconds(failure.kind === 'status' ? failure.retryAfter : undefined)
        : SERVER_ERROR_BACKOFF_SECONDS,
    );
  }
  if (aboutHost || failure.kind === 'unreachable') {
    await releaseOriginClaims(
      jobs.map((job) => job.postId),
      claimedAt,
    );
    return;
  }
  if (target.source === 'activitypub' && (status === 404 || status === 410)) await miss(jobs[0]);
}

async function store(read: Array<{ job: Job; counts: OriginCounts }>): Promise<void> {
  const observedAt = new Date();
  const observations: OriginObservation[] = read.map(({ job, counts }) => ({
    postId: job.postId,
    source: job.target.source,
    counts,
    observedAt,
    createdAt: new Date(job.createdAt),
    via: 'view',
  }));
  for (const { observation, result } of await recordOriginTotals(observations)) {
    countPost(observation.source, result);
  }
}

async function read(due: Job[], claimedAt: number): Promise<void> {
  const [first] = due;
  const { target } = first;

  if (target.source === 'atproto') {
    const uriOf = (job: Job) => (job.target.source === 'atproto' ? job.target.uri : '');
    // Asked once: a retry would be a request no budget counted. The pause the
    // host asked for comes back on the failure.
    const answer = await fetchBlueskyCounts(due.map(uriOf), { attempts: 1 });
    if (answer.kind !== 'ok') return settleFailure(answer, due, claimedAt);
    countRequest(target.source, 'ok');
    const found: Array<{ job: Job; counts: OriginCounts }> = [];
    for (const job of due) {
      const counts = answer.counts.get(uriOf(job));
      if (counts) found.push({ job, counts });
      else await miss(job);
    }
    return store(found);
  }

  const answer =
    target.source === 'x'
      ? await fetchXCounts(target.tweetId)
      : await fetchActivityPubCounts(target.uri);
  if (answer.kind !== 'ok') return settleFailure(answer, due, claimedAt);
  countRequest(target.source, 'ok');
  return store([{ job: first, counts: answer.counts }]);
}

/** A refused read: this process stops asking for what was refused. */
function refuse(target: OriginTarget, refusal: keyof typeof PAUSE_MS): void {
  paused.set(pauseKeys(target)[refusal], Date.now() + PAUSE_MS[refusal]);
  countRequest(target.source, refusal);
}

async function run(wanted: Job[]): Promise<void> {
  const { target } = wanted[0];
  if (isPaused(target)) return;
  // This process's own ceilings and backoffs first: they hold if Redis lost its.
  if (isHostHeld(target.host)) return refuse(target, 'backoff');
  const own = reserveProcessRead(target.source, target.host, wanted.length);
  if (own.status !== 'ok') return refuse(target, own.status);
  const batch = wanted.slice(0, own.claims);
  const claim = await claimOriginReads({
    source: target.source,
    host: target.host,
    posts: batch.map((job) => ({
      postId: job.postId,
      intervalMs: refreshIntervalMs(job.createdAt),
    })),
  });
  if (claim.status !== 'ok') {
    own.refund(batch.length, true);
    return refuse(target, claim.status);
  }
  for (const job of batch) rememberAttempt(job.postId);
  const held = claim.claimed.map((index) => batch[index]);
  own.refund(batch.length - held.length, held.length === 0);
  if (held.length === 0) return;
  if (config.federation.originTotals !== 'enforce') {
    countRequest(target.source, 'would_send');
    countPost(target.source, 'would_read', held.length);
    return;
  }
  try {
    // A row an import has just written needs no request.
    const rows = await readOriginRows(held.map((job) => job.postId));
    const now = Date.now();
    const due = held.filter((job) => {
      const observedAt = rows.get(job.postId)?.observedAt.getTime();
      return observedAt === undefined || now - observedAt >= refreshIntervalMs(job.createdAt, now);
    });
    countPost(target.source, 'fresh', held.length - due.length);
    if (due.length > 0) await read(due, claim.claimedAt);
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
          source: batch[0].target.source,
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
