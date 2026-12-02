/**
 * How much each queue may hold. The queues live in Redis memory, so every queue
 * that anything but a schedule fills has a ceiling on its unfinished jobs, and a
 * queue whose job data varies in size also has a byte budget for the large ones
 * (`QUEUE_CAPACITY`).
 *
 * `QUEUE_ADMISSION_MODE` decides what that does. `enforce` refuses a job over
 * either, and its producer says what happens instead (`queue/producers`): nothing
 * here discards work by itself. `shadow`, the default, makes the same judgement
 * and counts it, but adds every job, changes no job's data and lets no failure of
 * the judgement stand in the way. `off` does neither.
 *
 * The job ceiling is read before the add, so concurrent producers may pass it by
 * what they have in flight. The byte budget is reserved atomically: a hash of
 * the large jobs held, with their sum. A finished job gives its bytes back, and
 * under `enforce` lets go of its data. When the budget looks full it is recounted
 * from the jobs themselves, so a missed release corrects itself.
 */

import type { Queue } from 'bullmq';
import { logger } from '../utils/logger';
import { metrics } from '../utils/metrics';
import { type QueueAdmissionMode, queueAdmissionMode } from './admissionMode';
import { getQueueConnection } from './connection';
import {
  PAYLOAD_RECOUNT_INTERVAL_MS,
  PAYLOAD_RESERVATION_GRACE_MS,
  QUEUE_CAPACITY,
  type QueueCapacity,
} from './constants';
import type { RefusalReason } from './queueFullError';

/** The part of a BullMQ queue admission reads. */
type BoundedQueue = Pick<Queue, 'name' | 'getJob' | 'getJobCountByTypes' | 'toKey'>;

/** What a finished job's data is replaced with; nothing outside `enforce`. */
function strippedData(summary: Record<string, unknown> = {}): string {
  return queueAdmissionMode() === 'enforce' ? JSON.stringify({ ...summary, stripped: true }) : '';
}

/** The keys holding one queue's payload budget. */
export function payloadKeys(queue: Pick<Queue, 'toKey'>): {
  entries: string;
  total: string;
  recounted: string;
} {
  return {
    entries: queue.toKey('payload-entries'),
    total: queue.toKey('payload-bytes'),
    recounted: queue.toKey('payload-recounted'),
  };
}

/*
 * KEYS: entries, total, recounted, completed, failed
 * ARGV: job key prefix, job id, bytes, budget, small bytes, now, grace, recount interval,
 *       stripped data (empty: leave a finished job's data alone)
 */
const RESERVE_SCRIPT = `
local prefix, id = ARGV[1], ARGV[2]
local bytes, budget, small = tonumber(ARGV[3]), tonumber(ARGV[4]), tonumber(ARGV[5])
local now, grace = tonumber(ARGV[6]), tonumber(ARGV[7])
local function recorded(value) return tonumber(string.match(value, ':(%d+)$')) end
local function held()
  local value = redis.call('hget', KEYS[1], id)
  if value then return recorded(value) end
  return 0
end
local total = tonumber(redis.call('get', KEYS[2]) or '0')
if total - held() + bytes > budget and redis.call('set', KEYS[3], now, 'PX', ARGV[8], 'NX') then
  total = 0
  local all = redis.call('hgetall', KEYS[1])
  for i = 1, #all, 2 do
    local other, value = all[i], all[i + 1]
    local key = prefix .. other
    local length = redis.call('hstrlen', key, 'data')
    local size = 0
    if redis.call('zscore', KEYS[4], other) or redis.call('zscore', KEYS[5], other) then
      if length > small and ARGV[9] ~= '' then redis.call('hset', key, 'data', ARGV[9]) end
    elseif length > small then
      size = length
    elseif length == 0 and now - tonumber(string.match(value, '^(%d+):')) < grace then
      size = recorded(value)
    end
    if size > 0 then
      redis.call('hset', KEYS[1], other, string.match(value, '^(%d+):') .. ':' .. size)
      total = total + size
    else
      redis.call('hdel', KEYS[1], other)
    end
  end
  redis.call('set', KEYS[2], total)
end
local mine = held()
if total - mine + bytes > budget then return 0 end
redis.call('hset', KEYS[1], id, ARGV[6] .. ':' .. ARGV[3])
redis.call('set', KEYS[2], total - mine + bytes)
return 1
`;

/*
 * KEYS: entries, total, completed, failed
 * ARGV: job key prefix, job id, stripped data (empty: leave the data alone)
 */
const SETTLE_SCRIPT = `
local value = redis.call('hget', KEYS[1], ARGV[2])
if not value then return 0 end
local key = ARGV[1] .. ARGV[2]
if redis.call('exists', key) == 1 then
  if not (redis.call('zscore', KEYS[3], ARGV[2]) or redis.call('zscore', KEYS[4], ARGV[2])) then
    return 0
  end
  if ARGV[3] ~= '' then redis.call('hset', key, 'data', ARGV[3]) end
end
redis.call('hdel', KEYS[1], ARGV[2])
local total = tonumber(redis.call('get', KEYS[2]) or '0') - tonumber(string.match(value, ':(%d+)$'))
redis.call('set', KEYS[2], math.max(total, 0))
return 1
`;

async function reservePayload(
  queue: BoundedQueue,
  jobId: string,
  bytes: number,
  limits: { smallBytes: number; budgetBytes: number },
): Promise<boolean> {
  const keys = payloadKeys(queue);
  const reserved = await getQueueConnection().eval(
    RESERVE_SCRIPT,
    5,
    keys.entries,
    keys.total,
    keys.recounted,
    queue.toKey('completed'),
    queue.toKey('failed'),
    queue.toKey(''),
    jobId,
    bytes,
    limits.budgetBytes,
    limits.smallBytes,
    Date.now(),
    PAYLOAD_RESERVATION_GRACE_MS,
    PAYLOAD_RECOUNT_INTERVAL_MS,
    strippedData(),
  );
  return reserved === 1;
}

/**
 * Give back the budget of a job that is finished or was never added. Under
 * `enforce` a finished job's data is replaced with `summary`. Does nothing to a
 * job still to run, or to one that holds no budget.
 */
export async function settlePayload(
  queue: Pick<Queue, 'toKey'>,
  jobId: string,
  summary?: Record<string, unknown>,
): Promise<void> {
  if (queueAdmissionMode() === 'off') return;
  const keys = payloadKeys(queue);
  await getQueueConnection().eval(
    SETTLE_SCRIPT,
    4,
    keys.entries,
    keys.total,
    queue.toKey('completed'),
    queue.toKey('failed'),
    queue.toKey(''),
    jobId,
    strippedData(summary),
  );
}

/** BullMQ states counted against a queue's pending capacity. */
export const PENDING_JOB_TYPES = ['waiting', 'active', 'delayed', 'prioritized'] as const;

/** Jobs of a queue that are not finished. */
export function countPending(queue: Pick<Queue, 'getJobCountByTypes'>): Promise<number> {
  return queue.getJobCountByTypes(...PENDING_JOB_TYPES);
}

/** Adds this process has under way, per queue: not in the count yet. */
const adding = new Map<string, number>();

const REFUSAL_LOG_INTERVAL_MS = 60_000;
const lastRefusalLog = new Map<string, number>();

function reportRefusal(queueName: string, reason: RefusalReason, mode: QueueAdmissionMode): void {
  metrics.incrementCounter('queue_admission_refused_total', 1, {
    queue: queueName,
    reason,
    mode,
  });
  const now = Date.now();
  if (now - (lastRefusalLog.get(queueName) ?? 0) < REFUSAL_LOG_INTERVAL_MS) return;
  lastRefusalLog.set(queueName, now);
  logger.warn(
    mode === 'enforce'
      ? '[Queue] full; refusing a job'
      : '[Queue] full by its bounds; a job would be refused',
    { queue: queueName, reason },
  );
}

export interface AdmissionRequest {
  /** Needed for large data: the budget is held per job id. */
  jobId?: string;
  data: unknown;
  /** Replaces the queue's job ceiling, for work given less or more room. */
  maxPending?: number;
  /** Replaces the queue's byte budget, likewise. */
  budgetBytes?: number;
  /** A refusal of work that is kept and offered again: not counted. */
  quiet?: boolean;
}

interface Verdict {
  refused: RefusalReason | null;
  /** Over a bound, but a job is already held under its id. */
  held: boolean;
  reserved: boolean;
}

const ROOM: Verdict = { refused: null, held: false, reserved: false };

async function judge(
  queue: BoundedQueue,
  capacity: QueueCapacity,
  request: AdmissionRequest,
  ahead: number,
): Promise<Verdict> {
  const { jobId } = request;
  const { payload } = capacity;
  const bytes = payload ? Buffer.byteLength(JSON.stringify(request.data)) : 0;
  // A job already held under this id takes no more room.
  const refuse = async (reason: RefusalReason): Promise<Verdict> =>
    jobId && (await queue.getJob(jobId)) ? { ...ROOM, held: true } : { ...ROOM, refused: reason };

  if (payload && bytes > payload.maxBytes) return refuse('payload-size');
  if ((await countPending(queue)) + ahead >= (request.maxPending ?? capacity.maxPending)) {
    return refuse('backlog');
  }
  if (!payload || bytes <= payload.smallBytes) return ROOM;
  const limits = {
    smallBytes: payload.smallBytes,
    budgetBytes: request.budgetBytes ?? payload.budgetBytes,
  };
  if (!(jobId && (await reservePayload(queue, jobId, bytes, limits)))) {
    return refuse('payload-budget');
  }
  return { ...ROOM, reserved: true };
}

/**
 * Run `add` if the queue has room for the job, or in any case outside `enforce`.
 * Returns null when it was added, or is already held under its id, and otherwise
 * why it was refused.
 */
export async function addWithinCapacity(
  queue: BoundedQueue,
  request: AdmissionRequest,
  add: () => Promise<unknown>,
): Promise<RefusalReason | null> {
  const mode = queueAdmissionMode();
  const capacity = QUEUE_CAPACITY[queue.name];
  if (mode === 'off' || !capacity) {
    await add();
    return null;
  }
  const ahead = adding.get(queue.name) ?? 0;
  adding.set(queue.name, ahead + 1);
  try {
    let verdict = ROOM;
    try {
      verdict = await judge(queue, capacity, request, ahead);
    } catch (error) {
      if (mode === 'enforce') throw error;
      logger.debug('[Queue] capacity could not be measured', { queue: queue.name, error });
    }
    if (verdict.refused) {
      if (!request.quiet) reportRefusal(queue.name, verdict.refused, mode);
      if (mode === 'enforce') return verdict.refused;
    }
    if (verdict.held && mode === 'enforce') return null;
    try {
      await add();
    } catch (error) {
      if (verdict.reserved && request.jobId) {
        await settlePayload(queue, request.jobId).catch((releaseError: unknown) => {
          logger.debug('[Queue] payload budget left to the next recount', { error: releaseError });
        });
      }
      throw error;
    }
    return null;
  } finally {
    adding.set(queue.name, (adding.get(queue.name) ?? 1) - 1);
  }
}
