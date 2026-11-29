/**
 * Inbound removals: a `Delete`, delivered directly or relayed by a community
 * (`Announce { Delete }`). Its origin was answered 202 and will not send it
 * again, so some failures are worth waiting out for longer than other
 * activities' — within bounds:
 *
 *  - only what a removal needs is stored ({@link compactRemovalJob});
 *  - the long schedule is for an ownership question Oxy could not answer, a
 *    shorter one for a connection or timeout failure, and anything else keeps the
 *    ordinary short budget;
 *  - at most {@link INBOX_REMOVAL_MAX_DELAYED} wait at once, each at most
 *    {@link INBOX_REMOVAL_MAX_DATA_BYTES} of data.
 *
 * The extra waits are made by the processor (`moveToDelayed`), not by a custom
 * BullMQ backoff: a worker running other code reads these as ordinary jobs.
 */

import { apIri } from '@oxy.so/federation';
import { sqlStateOf } from '@oxy.so/db';
import { type Job, DelayedError } from 'bullmq';
import { PostOwnershipUnknownError } from '../services/federation/remoteAccountClassifier';
import { isStorableUri } from '../utils/federation/storableUri';
import { logger } from '../utils/logger';
import { metrics } from '../utils/metrics';
import { getQueueConnection } from './connection';
import {
  INBOX_REMOVAL_BACKOFF_INTERVALS_MS,
  INBOX_REMOVAL_MAX_DATA_BYTES,
  INBOX_REMOVAL_MAX_DELAYED,
  INBOX_REMOVAL_TRANSIENT_INTERVALS_MS,
} from './constants';
import type { InboxJobData } from './types';

/** The sorted set of waiting removals, scored by when each is due. */
export const INBOX_REMOVAL_WAITING_KEY = 'federation:inbox:removals-waiting';
/** The longest error text and stack a removal job keeps. */
const MAX_ERROR_MESSAGE_CHARS = 300;
const MAX_ERROR_STACK_CHARS = 1_000;

type Activity = Record<string, unknown>;

function asObject(value: unknown): Activity | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Activity) : null;
}

const typeOf = (value: unknown): unknown => (Array.isArray(value) ? value[0] : value);

export function isRemovalActivity(activity: Activity): boolean {
  const type = typeOf(activity.type);
  if (type === 'Delete') return true;
  return type === 'Announce' && typeOf(asObject(activity.object)?.type) === 'Delete';
}

/** A `Delete`'s object, reduced to its reference: an IRI, or `{ id, type }`. */
function objectReference(value: unknown): string | Activity | null {
  if (isStorableUri(value)) return value;
  const record = asObject(value);
  if (!record || !isStorableUri(record.id)) return null;
  const type = typeOf(record.type);
  return { id: record.id, ...(typeof type === 'string' && type.length < 64 ? { type } : {}) };
}

/**
 * The job a removal is stored as: only the fields its handlers read, so nothing
 * else a sender attached is held. Null when it names nothing that could be stored
 * here (`isStorableUri`): there is nothing to remove, and applying it could only
 * fail.
 */
export function compactRemovalJob(job: InboxJobData): InboxJobData | null {
  const { activity, verifiedActorUri } = job;
  if (!isStorableUri(verifiedActorUri)) return null;
  const idField = (value: unknown) => (isStorableUri(value) ? { id: value } : {});
  const relayed = typeOf(activity.type) === 'Announce' ? asObject(activity.object) : null;
  const removal = relayed ?? activity;
  const object = objectReference(removal.object);
  if (!object) return null;
  if (!relayed) {
    return {
      ...job,
      activity: { ...idField(activity.id), type: 'Delete', actor: verifiedActorUri, object },
    };
  }
  // A relayed activity is verified by its own id.
  if (!isStorableUri(relayed.id)) return null;
  const actor = apIri(relayed.actor);
  return {
    ...job,
    activity: {
      ...idField(activity.id),
      type: 'Announce',
      actor: verifiedActorUri,
      object: {
        id: relayed.id,
        type: 'Delete',
        ...(isStorableUri(actor) ? { actor } : {}),
        object,
      },
    },
  };
}

/** Connection and timeout failures, told by their code and never by their message. */
const TRANSIENT_CODES: ReadonlySet<string> = new Set([
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EAI_AGAIN',
  'ENOTFOUND',
  'EPIPE',
  'ETIMEDOUT',
  'CONNECT_TIMEOUT',
  'CONNECTION_CLOSED',
  'CONNECTION_DESTROYED',
  'CONNECTION_ENDED',
]);
/** SQLSTATEs of a database that is unreachable, restarting, full or too slow. */
const TRANSIENT_SQL_STATES: ReadonlySet<string> = new Set([
  '25006',
  '40001',
  '40P01',
  '53300',
  '53400',
  '57014',
  '57P01',
  '57P02',
  '57P03',
]);
const TRANSIENT_NAMES: ReadonlySet<string> = new Set(['AbortError', 'TimeoutError']);

export function isTransientFailure(error: unknown): boolean {
  const state = sqlStateOf(error);
  if (state && (state.startsWith('08') || TRANSIENT_SQL_STATES.has(state))) return true;
  let current = asObject(error);
  for (let depth = 0; current && depth < 5; depth += 1) {
    if (typeof current.code === 'string' && TRANSIENT_CODES.has(current.code)) return true;
    if (typeof current.name === 'string' && TRANSIENT_NAMES.has(current.name)) return true;
    current = asObject(current.cause);
  }
  return false;
}

export type RemovalRetryCause = 'ownership' | 'transient';

/**
 * How long to wait before attempt number `retried + 2` of a removal that failed
 * with `error`, or null when it gets nothing beyond the ordinary budget.
 */
export function removalRetry(
  error: unknown,
  retried: number,
): { delayMs: number; cause: RemovalRetryCause } | null {
  const cause: RemovalRetryCause | null =
    error instanceof PostOwnershipUnknownError
      ? 'ownership'
      : isTransientFailure(error)
        ? 'transient'
        : null;
  if (!cause) return null;
  const delayMs = (
    cause === 'ownership'
      ? INBOX_REMOVAL_BACKOFF_INTERVALS_MS
      : INBOX_REMOVAL_TRANSIENT_INTERVALS_MS
  )[retried];
  return delayMs === undefined ? null : { delayMs, cause };
}

/** Whether a job is small enough to be held for a long wait. */
export function fitsRemovalRetry(job: InboxJobData): boolean {
  return Buffer.byteLength(JSON.stringify(job)) <= INBOX_REMOVAL_MAX_DATA_BYTES;
}

/**
 * Take a place among the waiting removals until `dueAt`. False when they are
 * full. Entries past due are dropped first, so the set holds only what still
 * waits; two workers may overshoot the cap by their concurrency.
 */
async function reserveWaitingPlace(jobId: string, dueAt: number): Promise<boolean> {
  const redis = getQueueConnection();
  await redis.zremrangebyscore(INBOX_REMOVAL_WAITING_KEY, 0, Date.now());
  const held = await redis.zscore(INBOX_REMOVAL_WAITING_KEY, jobId);
  if (
    held === null &&
    (await redis.zcard(INBOX_REMOVAL_WAITING_KEY)) >= INBOX_REMOVAL_MAX_DELAYED
  ) {
    return false;
  }
  await redis.zadd(INBOX_REMOVAL_WAITING_KEY, dueAt, jobId);
  return true;
}

/** Keep what the job stores of a failure short. */
function shortenError(error: unknown): void {
  if (!(error instanceof Error)) return;
  error.message = error.message.slice(0, MAX_ERROR_MESSAGE_CHARS);
  error.stack = error.stack?.slice(0, MAX_ERROR_STACK_CHARS);
}

/**
 * Handle a removal job's failure: put it back to wait when its schedule and the
 * bounds allow (throwing BullMQ's `DelayedError`), otherwise rethrow so the
 * ordinary budget applies.
 */
export async function deferFailedRemoval(
  job: Job<InboxJobData>,
  token: string | undefined,
  error: unknown,
): Promise<never> {
  shortenError(error);
  const retried = job.data.removalRetries ?? 0;
  const retry = removalRetry(error, retried);
  if (!retry || !token || !job.id || !fitsRemovalRetry(job.data)) throw error;
  const dueAt = Date.now() + retry.delayMs;
  if (!(await reserveWaitingPlace(job.id, dueAt))) {
    metrics.incrementCounter('federation_inbound_removal_retry_total', 1, {
      outcome: 'capped',
      cause: retry.cause,
    });
    logger.warn('[Queue] too many removals waiting; this one keeps the short budget', {
      cause: retry.cause,
    });
    throw error;
  }
  await job.updateData({ ...job.data, removalRetries: retried + 1 });
  await job.moveToDelayed(dueAt, token);
  metrics.incrementCounter('federation_inbound_removal_retry_total', 1, {
    outcome: 'scheduled',
    cause: retry.cause,
  });
  throw new DelayedError();
}
