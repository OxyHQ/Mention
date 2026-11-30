import type { Job } from 'bullmq';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { config } from '../../config';

/**
 * The follow sync's retries: one job per pair, run from the pair's state read
 * then, and consumed only while the sync enforces. Over stand-in queues.
 */

const mocks = vi.hoisted(() => ({
  queue: undefined as unknown,
  convergeFollowPair: vi.fn(),
  workers: [] as string[],
}));

vi.mock('bullmq', async (importOriginal) => ({
  ...(await importOriginal<typeof import('bullmq')>()),
  Worker: class {
    constructor(readonly name: string) {
      mocks.workers.push(name);
    }
    on(): void {}
    async close(): Promise<void> {}
  },
}));
vi.mock('../../queue/admissionMode', () => ({ queueAdmissionMode: () => 'enforce' }));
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
  FOLLOW_SYNC_JOB_ATTEMPTS,
  QUEUE_CAPACITY,
} from '../../queue/constants';
import { enqueueFollowSyncRetry } from '../../queue/producers';
import { processFollowSyncJob, shutdownQueues, startWorkers } from '../../queue/workers';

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

beforeEach(async () => {
  vi.clearAllMocks();
  await shutdownQueues();
  mocks.workers.length = 0;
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
        backoff: expect.objectContaining({ type: 'exponential' }),
        removeOnComplete: true,
      }),
    );
    expect(addedJobId(queue)).not.toContain(':');
  });

  it('lets a waiting job of the pair cover a new failure', async () => {
    const { queue } = standIn('waiting');

    await expect(enqueueFollowSyncRetry(pair)).resolves.toBe(true);

    expect(queue.add).not.toHaveBeenCalled();
  });

  it.each(['completed', 'failed'] as const)('replaces a %s job that holds the id', async (held) => {
    const { queue, job } = standIn(held);

    await enqueueFollowSyncRetry(pair);

    expect(job.remove).toHaveBeenCalled();
    expect(queue.add).toHaveBeenCalledTimes(1);
  });

  it('adds beside a running job, which may have read the state before this', async () => {
    const first = standIn();
    await enqueueFollowSyncRetry(pair);
    const { queue, job } = standIn('active');

    await enqueueFollowSyncRetry(pair);

    expect(job.remove).not.toHaveBeenCalled();
    expect(addedJobId(queue)).not.toBe(addedJobId(first.queue));
  });

  it('says it holds nothing with a full queue or none', async () => {
    standIn(undefined, QUEUE_CAPACITY[FEDERATION_FOLLOW_SYNC_QUEUE].maxPending);
    await expect(enqueueFollowSyncRetry(pair)).resolves.toBe(false);

    mocks.queue = null;
    await expect(enqueueFollowSyncRetry(pair)).resolves.toBe(false);
  });
});

describe('the retry worker', () => {
  it('converges the pair, and fails the job while it does not', async () => {
    const job = { data: pair } as Job<typeof pair>;
    await processFollowSyncJob(job);
    expect(mocks.convergeFollowPair).toHaveBeenCalledWith(pair);

    mocks.convergeFollowPair.mockRejectedValueOnce(new Error('Oxy is down'));
    await expect(processFollowSyncJob(job)).rejects.toThrow('Oxy is down');
  });

  it.each([
    ['off', false],
    ['shadow', false],
    ['enforce', true],
  ] as const)('with the sync %s, consumes retries: %s', (mode, consumes) => {
    config.federation.followSync = mode;

    startWorkers();

    expect(mocks.workers.includes(FEDERATION_FOLLOW_SYNC_QUEUE)).toBe(consumes);
    config.federation.followSync = 'off';
  });
});
