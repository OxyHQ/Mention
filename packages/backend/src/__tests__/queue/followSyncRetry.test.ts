import { DelayedError, type Job } from 'bullmq';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { config } from '../../config';

/**
 * The follow sync's retries: one job per pair, run from the pair's state read
 * then, consumed only while the sync enforces, at a bounded rate and for about a
 * week. Over stand-in queues.
 */

const mocks = vi.hoisted(() => ({
  queue: undefined as unknown,
  convergeFollowPair: vi.fn(),
  admission: 'enforce',
  workers: [] as Array<{
    name: string;
    options: Record<string, unknown>;
    listeners: Map<string, Array<(...args: unknown[]) => void>>;
  }>,
}));

vi.mock('bullmq', async (importOriginal) => ({
  ...(await importOriginal<typeof import('bullmq')>()),
  Worker: class {
    readonly listeners = new Map<string, Array<(...args: unknown[]) => void>>();
    constructor(
      readonly name: string,
      _processor: unknown,
      readonly options: Record<string, unknown>,
    ) {
      mocks.workers.push(this);
    }
    on(event: string, listener: (...args: unknown[]) => void): void {
      this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener]);
    }
    async close(): Promise<void> {}
  },
}));
vi.mock('../../queue/admissionMode', () => ({ queueAdmissionMode: () => mocks.admission }));
vi.mock('../../queue/connection', () => ({
  isQueueEnabled: () => true,
  getQueueConnection: () => ({}),
  closeQueueConnection: async () => undefined,
}));
vi.mock('../../queue/queues', () => ({
  getFollowSyncQueue: () => mocks.queue,
  getInboxQueue: () => null,
  getDeliveryQueue: () => null,
  closeQueues: async () => undefined,
}));
vi.mock('../../queue/queueMetrics', () => ({
  startQueueMetrics: vi.fn(),
  stopQueueMetrics: vi.fn(),
}));
vi.mock('../../services/federation/followSync/converge', () => ({
  convergeFollowPair: mocks.convergeFollowPair,
}));
vi.mock('../../connectors/activitypub/ActivityPubConnector', () => ({ activityPubConnector: {} }));
vi.mock('../../services/federation/FederationJobScheduler', () => ({ federationJobScheduler: {} }));

import {
  FEDERATION_FOLLOW_SYNC_QUEUE,
  FOLLOW_SYNC_BACKOFF_MAX_MS,
  FOLLOW_SYNC_BACKOFF_STRATEGY,
  FOLLOW_SYNC_JOB_ATTEMPTS,
  FOLLOW_SYNC_RATE_DURATION_MS,
  FOLLOW_SYNC_RATE_MAX,
  FOLLOW_SYNC_THROTTLED_WAIT_MS,
  QUEUE_CAPACITY,
  QUEUE_RETENTION,
} from '../../queue/constants';
import { enqueueFollowSyncRetry } from '../../queue/producers';
import {
  followSyncBackoff,
  processFollowSyncJob,
  reportExhaustedFollowSyncJob,
  shutdownQueues,
  startWorkers,
} from '../../queue/workers';
import { FollowSyncDeferredError } from '../../services/federation/followSync/errors';
import { logger } from '../../utils/logger';

const pair = { followerId: 'follower', targetId: 'target' };

function standIn(held?: 'waiting' | 'active' | 'completed' | 'failed', pending = 0) {
  const job = {
    isCompleted: vi.fn(async () => held === 'completed'),
    isFailed: vi.fn(async () => held === 'failed'),
    isActive: vi.fn(async () => held === 'active'),
    remove: vi.fn(async () => undefined),
  };
  const queue = {
    name: FEDERATION_FOLLOW_SYNC_QUEUE,
    add: vi.fn(async (..._args: unknown[]) => undefined),
    getJob: vi.fn(async () => (held ? job : undefined)),
    getJobCountByTypes: vi.fn(async () => pending),
    toKey: (key: string) => key,
  };
  mocks.queue = queue;
  return { queue, job };
}

const addedJobId = (queue: ReturnType<typeof standIn>['queue']): string => {
  const [, , options] = queue.add.mock.calls[0] ?? [];
  return (options as { jobId: string }).jobId;
};

const followWorker = () =>
  mocks.workers.find((worker) => worker.name === FEDERATION_FOLLOW_SYNC_QUEUE);

beforeEach(async () => {
  vi.clearAllMocks();
  await shutdownQueues();
  mocks.workers.length = 0;
  mocks.admission = 'enforce';
  config.federation.followSync = 'off';
});

describe('enqueueFollowSyncRetry', () => {
  it('queues only the pair, with bounded retries', async () => {
    const { queue } = standIn();

    await expect(enqueueFollowSyncRetry(pair)).resolves.toBe(true);

    expect(queue.add).toHaveBeenCalledWith(
      'follow-sync',
      pair,
      expect.objectContaining({
        attempts: FOLLOW_SYNC_JOB_ATTEMPTS,
        backoff: { type: FOLLOW_SYNC_BACKOFF_STRATEGY },
        removeOnComplete: true,
      }),
    );
    expect(addedJobId(queue)).not.toContain(':');
  });

  it.each(['waiting', 'completed', 'failed'] as const)(
    'replaces a %s job of the pair, so the new failure gets every attempt',
    async (held) => {
      const { queue, job } = standIn(held);

      await enqueueFollowSyncRetry(pair);

      expect(job.remove).toHaveBeenCalled();
      expect(queue.add).toHaveBeenCalledWith(
        'follow-sync',
        pair,
        expect.objectContaining({ attempts: FOLLOW_SYNC_JOB_ATTEMPTS }),
      );
    },
  );

  it('leaves a job a worker took while it was being replaced', async () => {
    const { queue, job } = standIn('waiting');
    job.remove.mockRejectedValueOnce(new Error('locked by another worker'));
    job.isActive.mockResolvedValueOnce(false).mockResolvedValueOnce(true);

    await expect(enqueueFollowSyncRetry(pair)).resolves.toBe(true);

    expect(queue.add).not.toHaveBeenCalled();
  });

  it('does not claim a pair whose old job cannot be replaced for another reason', async () => {
    const { job } = standIn('waiting');
    job.remove.mockRejectedValueOnce(new Error('Redis is down'));

    await expect(enqueueFollowSyncRetry(pair)).rejects.toThrow('Redis is down');
  });

  it('adds beside a running job, which may have read the state before this', async () => {
    const first = standIn();
    await enqueueFollowSyncRetry(pair);
    const own = addedJobId(first.queue);
    const { queue, job } = standIn('active');
    queue.getJob.mockImplementation(async (...args: unknown[]) =>
      args[0] === own ? job : undefined,
    );

    await enqueueFollowSyncRetry(pair);

    expect(job.remove).not.toHaveBeenCalled();
    expect(addedJobId(queue)).toBe(`${own}-next`);
  });

  it.each(['enforce', 'shadow', 'off'])(
    'refuses over its bound with queue admission %s, and holds nothing with no queue',
    async (admission) => {
      mocks.admission = admission;
      const { queue } = standIn(undefined, QUEUE_CAPACITY[FEDERATION_FOLLOW_SYNC_QUEUE].maxPending);
      await expect(enqueueFollowSyncRetry(pair)).resolves.toBe(false);
      expect(queue.add).not.toHaveBeenCalled();

      mocks.queue = null;
      await expect(enqueueFollowSyncRetry(pair)).resolves.toBe(false);
    },
  );

  it('replaces a waiting job in a full queue, which takes no more room', async () => {
    const { queue } = standIn(
      'waiting',
      QUEUE_CAPACITY[FEDERATION_FOLLOW_SYNC_QUEUE].maxPending - 1,
    );

    await expect(enqueueFollowSyncRetry(pair)).resolves.toBe(true);

    expect(queue.add).toHaveBeenCalledTimes(1);
  });
});

describe('the retry worker', () => {
  const job = () =>
    ({ data: pair, moveToDelayed: vi.fn(async () => undefined) }) as unknown as Job<typeof pair>;

  it('converges the pair, and fails the job while it does not', async () => {
    await processFollowSyncJob(job());
    expect(mocks.convergeFollowPair).toHaveBeenCalledWith(pair);

    mocks.convergeFollowPair.mockRejectedValueOnce(new Error('Oxy is down'));
    await expect(processFollowSyncJob(job())).rejects.toThrow('Oxy is down');
  });

  it.each([
    ['has to wait', new FollowSyncDeferredError('the budget has no room', 120_000), 120_000],
    [
      'meets a throttling Oxy',
      Object.assign(new Error('slow down'), { status: 429 }),
      FOLLOW_SYNC_THROTTLED_WAIT_MS,
    ],
    [
      'is told how long to wait',
      Object.assign(new Error('slow down'), { status: 429, details: { retryAfterSeconds: 300 } }),
      300_000,
    ],
  ])('delays a job that %s, spending no attempt', async (_label, error, waitMs) => {
    mocks.convergeFollowPair.mockRejectedValueOnce(error);
    const delayed = job();
    const before = Date.now();

    await expect(processFollowSyncJob(delayed, 'token')).rejects.toBeInstanceOf(DelayedError);

    const [until, token] = vi.mocked(delayed.moveToDelayed).mock.calls[0] ?? [];
    expect(token).toBe('token');
    expect(Number(until) - before).toBeGreaterThanOrEqual(waitMs);
    expect(Number(until) - before).toBeLessThan(waitMs + 5_000);
  });

  it('spends an attempt on an Oxy that cannot answer, so the pair can run out', async () => {
    const unavailable = Object.assign(new Error('unavailable'), { status: 503 });
    mocks.convergeFollowPair.mockRejectedValueOnce(unavailable);

    await expect(processFollowSyncJob(job(), 'token')).rejects.toBe(unavailable);
  });

  it.each([
    ['off', false],
    ['shadow', false],
    ['enforce', true],
  ] as const)('with the sync %s, consumes retries: %s', (mode, consumes) => {
    config.federation.followSync = mode;

    startWorkers();

    expect(followWorker() !== undefined).toBe(consumes);
  });

  it('runs no faster than a share of Oxy’s allowance, with its own backoff', () => {
    config.federation.followSync = 'enforce';

    startWorkers();

    expect(followWorker()?.options).toMatchObject({
      limiter: { max: FOLLOW_SYNC_RATE_MAX, duration: FOLLOW_SYNC_RATE_DURATION_MS },
      settings: { backoffStrategy: followSyncBackoff },
    });
    // At most about six requests a retry, against 600 a minute.
    expect((FOLLOW_SYNC_RATE_MAX * 6 * 60_000) / FOLLOW_SYNC_RATE_DURATION_MS).toBeLessThanOrEqual(
      150,
    );
  });

  it('keeps trying for about a week, and keeps what gave up for a month', () => {
    const waits = Array.from({ length: FOLLOW_SYNC_JOB_ATTEMPTS - 1 }, (_, index) =>
      followSyncBackoff(index + 1),
    );
    const days = waits.reduce((sum, wait) => sum + wait, 0) / (24 * 60 * 60_000);

    expect(waits[0]).toBe(30_000);
    expect(waits[1]).toBe(60_000);
    expect(Math.max(...waits)).toBe(FOLLOW_SYNC_BACKOFF_MAX_MS);
    expect(days).toBeGreaterThan(6);
    expect(QUEUE_RETENTION[FEDERATION_FOLLOW_SYNC_QUEUE].failed.age).toBe(30 * 24 * 60 * 60);
  });

  it('says so when a retry has used its last attempt, and only then', () => {
    config.federation.followSync = 'enforce';
    startWorkers();
    const failed = followWorker()?.listeners.get('failed') ?? [];
    expect(failed).toContain(reportExhaustedFollowSyncJob);
    const attempt = (attemptsMade: number) =>
      ({ attemptsMade, opts: { attempts: FOLLOW_SYNC_JOB_ATTEMPTS } }) as Job<typeof pair>;

    reportExhaustedFollowSyncJob(attempt(FOLLOW_SYNC_JOB_ATTEMPTS - 1), new Error('Oxy is down'));
    expect(logger.error).not.toHaveBeenCalled();
    reportExhaustedFollowSyncJob(attempt(FOLLOW_SYNC_JOB_ATTEMPTS), new Error('Oxy is down'));

    expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('last retry'), {
      attempts: FOLLOW_SYNC_JOB_ATTEMPTS,
      reason: 'Error: Oxy is down',
    });
  });
});
