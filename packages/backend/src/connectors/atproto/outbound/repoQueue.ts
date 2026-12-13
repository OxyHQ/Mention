import { randomUUID } from 'node:crypto';
import { findAccountByUser } from '../../../db/atproto/accountRepository';
import { getQueueConnection, isQueueEnabled } from '../../../queue/connection';
import { enqueueAtprotoRepoDrain } from '../../../queue/producers';
import { logger } from '../../../utils/logger';
import { PdsError } from '../pds/pdsClient';
import { applyRepoOp, isRepoOp, type RepoAccount, type RepoOp } from './repoOps';

/**
 * The writes queued for each of Mention's Bluesky repositories, applied in order
 * and one repository at a time (docs/bluesky-native.md#outbound).
 *
 * Each repository has an ordered list of writes in Redis (the queue's own
 * Redis, so the list and its jobs live and die together). Queuing a write
 * pushes it onto the list and adds a BullMQ job naming the repository
 * (`atproto-repo-writes`, the job id carries the DID). A job takes the
 * repository's lock and applies the list from its head, popping each write only
 * once it is applied, so:
 *
 * - writes of one repository run one at a time and in the order they were
 *   queued (the history oldest first, a live post never behind a write queued
 *   after it); different repositories run side by side;
 * - a job that finds the repository taken waits (without spending an attempt)
 *   and then finds the list empty, or what was pushed meanwhile;
 * - a failure that may pass (the PDS down, a 5xx) leaves the write at the head
 *   and fails the job, which BullMQ retries with an exponential backoff; a `429`
 *   pauses the repository for as long as the PDS asked; a write the PDS refuses
 *   for good (any other 4xx) is logged and dropped, so it cannot block the ones
 *   behind it.
 */

/** Writes one repository may have waiting; past it, new writes are refused. */
export const MAX_QUEUED_WRITES = 2_000;

/** How long a drain holds a repository before the lock lapses (renewed per write). */
const LOCK_TTL_MS = 5 * 60 * 1000;

/** How long a drain that found the repository taken waits before trying again. */
const LOCK_RETRY_MS = 5_000;

/** How long a drain waits for an account still being created. */
const PROVISIONING_WAIT_MS = 30_000;

/** The pause after a `429` that named no wait. */
const DEFAULT_RATE_LIMIT_PAUSE_MS = 60_000;

/** A repository's writes, its lock and its rate-limit pause, as the queue keeps them. */
export interface RepoQueueStore {
  /** Append `ops` to the repository's list; the list's new length. */
  push(did: string, ops: readonly string[]): Promise<number>;
  length(did: string): Promise<number>;
  /** The write at the head, or null when the list is empty. */
  head(did: string): Promise<string | null>;
  /** Remove the write at the head. */
  shift(did: string): Promise<void>;
  clear(did: string): Promise<void>;
  /** Milliseconds left of the repository's pause, 0 when it is not paused. */
  pausedFor(did: string): Promise<number>;
  pause(did: string, ms: number): Promise<void>;
  /** Take the repository's lock: its release and renewal, or null when another drain holds it. */
  lock(did: string, ttlMs: number): Promise<RepoLock | null>;
}

export interface RepoLock {
  renew(): Promise<void>;
  release(): Promise<void>;
}

const listKey = (did: string) => `atproto:repo-writes:v1:${did}`;
const lockKey = (did: string) => `atproto:repo-writes:lock:v1:${did}`;
const pauseKey = (did: string) => `atproto:repo-writes:pause:v1:${did}`;

const RELEASE_SCRIPT = `
if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`;
const RENEW_SCRIPT = `
if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('pexpire', KEYS[1], ARGV[2]) else return 0 end`;

/** The store on the queue's Redis connection. */
export function redisRepoQueueStore(): RepoQueueStore {
  const redis = () => getQueueConnection();
  return {
    push: (did, ops) => redis().rpush(listKey(did), ...ops),
    length: (did) => redis().llen(listKey(did)),
    head: (did) => redis().lindex(listKey(did), 0),
    shift: async (did) => {
      await redis().lpop(listKey(did));
    },
    clear: async (did) => {
      await redis().del(listKey(did));
    },
    pausedFor: async (did) => Math.max(0, await redis().pttl(pauseKey(did))),
    pause: async (did, ms) => {
      await redis().set(pauseKey(did), '1', 'PX', Math.max(1, Math.round(ms)));
    },
    lock: async (did, ttlMs) => {
      const token = randomUUID();
      const taken = await redis().set(lockKey(did), token, 'PX', ttlMs, 'NX');
      if (taken !== 'OK') return null;
      return {
        renew: async () => {
          await redis().eval(RENEW_SCRIPT, 1, lockKey(did), token, String(ttlMs));
        },
        release: async () => {
          await redis().eval(RELEASE_SCRIPT, 1, lockKey(did), token);
        },
      };
    },
  };
}

/** A repository's writes could not be queued. */
export class RepoQueueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'RepoQueueError';
  }
}

export interface RepoQueueDeps {
  store: RepoQueueStore;
  /** Add a drain job for the repository; false when no queue took it. */
  enqueueDrain: (account: RepoAccount) => Promise<boolean>;
  /** The account as it is now: null, or not active, means its writes are dropped. */
  findAccount: (oxyUserId: string) => Promise<{ did: string | null; status: string } | null>;
  apply: (account: RepoAccount, op: RepoOp) => Promise<unknown>;
}

/** The queue's own dependencies, or null when Redis is not configured. */
function defaultDeps(): RepoQueueDeps | null {
  if (!isQueueEnabled()) return null;
  return {
    store: redisRepoQueueStore(),
    enqueueDrain: (account) => enqueueAtprotoRepoDrain(account),
    findAccount: findAccountByUser,
    apply: applyRepoOp,
  };
}

/**
 * Queue writes for the account's repository, in order. Throws when they cannot
 * be queued (no queue, a full list), so a durable caller retries.
 */
export async function queueRepoWrites(
  account: RepoAccount,
  ops: readonly RepoOp[],
  deps: RepoQueueDeps | null = defaultDeps(),
): Promise<void> {
  if (ops.length === 0) return;
  if (!deps) throw new RepoQueueError('No queue for Bluesky repository writes');
  if ((await deps.store.length(account.did)) + ops.length > MAX_QUEUED_WRITES) {
    throw new RepoQueueError('Too many Bluesky repository writes waiting');
  }
  await deps.store.push(
    account.did,
    ops.map((op) => JSON.stringify(op)),
  );
  if (!(await deps.enqueueDrain(account))) {
    // The writes are in the list; the next write queued for the account drains them.
    logger.warn('[BlueskyOutbound] no drain job queued; writes wait for the next one');
  }
}

/** What a drain came to: the list is done, or the job waits and runs again. */
export type DrainOutcome = { kind: 'drained'; applied: number } | { kind: 'wait'; ms: number };

/** Whether a failure is the PDS refusing the write for good. */
function isPermanent(error: unknown): boolean {
  return (
    error instanceof PdsError &&
    error.status >= 400 &&
    error.status < 500 &&
    ![401, 408, 429].includes(error.status)
  );
}

/**
 * Apply the repository's queued writes in order, holding its lock. Throws on a
 * failure that may pass, with the write still at the head, so the job retries.
 */
export async function drainRepository(
  account: RepoAccount,
  deps: RepoQueueDeps | null = defaultDeps(),
): Promise<DrainOutcome> {
  if (!deps) throw new RepoQueueError('No queue for Bluesky repository writes');
  const { store } = deps;
  const paused = await store.pausedFor(account.did);
  if (paused > 0) return { kind: 'wait', ms: paused };
  const lock = await store.lock(account.did, LOCK_TTL_MS);
  if (!lock) return { kind: 'wait', ms: LOCK_RETRY_MS };

  let applied = 0;
  try {
    const current = await deps.findAccount(account.oxyUserId);
    if (current?.status === 'provisioning' && current.did === account.did) {
      // Its opening writes are queued just before it turns active.
      return { kind: 'wait', ms: PROVISIONING_WAIT_MS };
    }
    if (current?.status !== 'active' || current.did !== account.did) {
      // Torn down: nothing is written into it any more.
      await store.clear(account.did);
      return { kind: 'drained', applied };
    }
    for (;;) {
      const raw = await store.head(account.did);
      if (raw === null) return { kind: 'drained', applied };
      let op: unknown;
      try {
        op = JSON.parse(raw);
      } catch {
        op = null;
      }
      if (!isRepoOp(op)) {
        logger.warn('[BlueskyOutbound] dropped an unreadable queued write');
        await store.shift(account.did);
        continue;
      }
      try {
        await deps.apply(account, op);
      } catch (error) {
        if (error instanceof PdsError && error.status === 429) {
          const ms = error.retryAfterMs ?? DEFAULT_RATE_LIMIT_PAUSE_MS;
          await store.pause(account.did, ms);
          return { kind: 'wait', ms };
        }
        if (!isPermanent(error)) throw error;
        logger.warn('[BlueskyOutbound] the PDS refused a write; dropped', {
          op: op.op,
          status: (error as PdsError).status,
          error: (error as PdsError).error,
        });
      }
      await store.shift(account.did);
      applied++;
      await lock.renew();
    }
  } finally {
    await lock.release();
  }
}
