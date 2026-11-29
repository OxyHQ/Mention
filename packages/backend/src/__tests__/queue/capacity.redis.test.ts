import IORedis from 'ioredis';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The queue bounds through real BullMQ queues, producers and workers. Its URL
 * must select a dedicated disposable Redis: every test flushes it.
 */

const mocks = vi.hoisted(() => ({
  connection: null as unknown,
  processInboxActivity: vi.fn(),
  deliverActivity: vi.fn(),
}));

vi.mock('../../queue/connection', () => ({
  isQueueEnabled: () => true,
  getQueueConnection: () => mocks.connection,
  closeQueueConnection: async () => undefined,
}));
vi.mock('../../queue/constants', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../queue/constants')>();
  return {
    ...original,
    PAYLOAD_RESERVATION_GRACE_MS: 200,
    PAYLOAD_RECOUNT_INTERVAL_MS: 1,
    QUEUE_CAPACITY: {
      ...original.QUEUE_CAPACITY,
      [original.FEDERATION_INBOX_QUEUE]: {
        maxPending: 5,
        payload: { smallBytes: 1_000, budgetBytes: 25_000, maxBytes: 20_000 },
      },
    },
    QUEUE_RETENTION: {
      ...original.QUEUE_RETENTION,
      [original.FEDERATION_INBOX_QUEUE]: {
        completed: { count: 3, age: 60 },
        failed: { count: 3, age: 60 },
      },
    },
    INBOX_BACKOFF_BASE_MS: 10,
  };
});
vi.mock('../../connectors/activitypub/followedPollSchedule', () => ({
  recordInboxDelivery: vi.fn(),
}));
vi.mock('../../connectors/activitypub/ActivityPubConnector', () => ({
  activityPubConnector: {
    processInboxActivity: mocks.processInboxActivity,
    deliverActivity: mocks.deliverActivity,
  },
}));
vi.mock('../../services/federation/FederationJobScheduler', () => ({
  federationJobScheduler: {},
}));

import { payloadKeys, settlePayload } from '../../queue/capacity';
import { enqueueDeliveryWithJobId, enqueueInboxActivity } from '../../queue/producers';
import { getDeliveryQueue, getInboxQueue, getPeriodicQueue } from '../../queue/queues';
import { reportQueueMetrics } from '../../queue/queueMetrics';
import { shutdownQueues, startWorkers } from '../../queue/workers';
import { metrics } from '../../utils/metrics';

const redisUrl = process.env.TEST_QUEUE_REDIS_URL ?? '';
const suite = redisUrl ? describe : describe.skip;

const ACTOR = 'https://remote.example/users/bob';
const inbound = (id: number, bytes = 0) => ({
  activity: { id: `${ACTOR}/a/${id}`, type: 'Create', content: 'x'.repeat(bytes) },
  verifiedActorUri: ACTOR,
});

suite('queue bounds on a real Redis', () => {
  let redis: IORedis;

  beforeAll(() => {
    redis = new IORedis(redisUrl, { maxRetriesPerRequest: null });
    mocks.connection = redis;
  });

  afterAll(async () => {
    await shutdownQueues();
    await redis.flushdb();
    await redis.quit();
  });

  beforeEach(async () => {
    await shutdownQueues();
    await redis.flushdb();
    vi.clearAllMocks();
    mocks.processInboxActivity.mockResolvedValue(undefined);
  });

  function inbox() {
    const queue = getInboxQueue();
    if (!queue) throw new Error('no queue');
    return queue;
  }
  const budget = async () => Number((await redis.get(payloadKeys(inbox()).total)) ?? 0);
  const jobs = async () => {
    const all = await inbox().getJobs(['waiting', 'active', 'delayed', 'completed', 'failed']);
    return all.filter(Boolean);
  };

  it('holds no more unfinished jobs than the ceiling, delayed and paused ones included', async () => {
    await inbox().pause();
    for (let id = 0; id < 5; id += 1) await enqueueInboxActivity(inbound(id));

    await expect(enqueueInboxActivity(inbound(5))).rejects.toMatchObject({ reason: 'backlog' });
    await expect(enqueueInboxActivity(inbound(0))).resolves.toBe(true);
    expect(await jobs()).toHaveLength(5);
  });

  it('reserves the budget atomically under concurrent adds, leaving small jobs alone', async () => {
    const results = await Promise.allSettled(
      [0, 1, 2, 3, 4].map((id) => enqueueInboxActivity(inbound(id, 9_000))),
    );

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(2);
    expect(await budget()).toBeGreaterThan(18_000);
    expect(await budget()).toBeLessThanOrEqual(25_000);
    await expect(enqueueInboxActivity(inbound(9))).resolves.toBe(true);
  });

  it('lets go of a finished job’s large data, and takes large data again', async () => {
    await enqueueInboxActivity(inbound(1, 12_000));
    await enqueueInboxActivity(inbound(2, 12_000));
    await expect(enqueueInboxActivity(inbound(3, 12_000))).rejects.toMatchObject({
      reason: 'payload-budget',
    });
    mocks.processInboxActivity.mockImplementation(async (activity: { id: string }) => {
      if (activity.id.endsWith('/2')) throw new Error('y'.repeat(50_000));
    });

    startWorkers();

    await vi.waitFor(async () => expect(await budget()).toBe(0), { timeout: 10_000 });
    const finished = await jobs();
    expect(finished).toHaveLength(2);
    for (const job of finished) {
      expect(job.data).toMatchObject({ stripped: true, verifiedActorUri: ACTOR });
      expect(job.stacktrace.length).toBeLessThanOrEqual(1);
      expect((job.stacktrace[0] ?? '').length).toBeLessThanOrEqual(1_000);
      expect((job.failedReason ?? '').length).toBeLessThanOrEqual(300);
    }
    // Every attempt had the whole activity: only the finished job lets go of it.
    for (const [activity] of mocks.processInboxActivity.mock.calls) {
      expect((activity as { content: string }).content).toHaveLength(12_000);
    }
    expect(mocks.processInboxActivity).toHaveBeenCalledTimes(6);
    await expect(enqueueInboxActivity(inbound(3, 12_000))).resolves.toBe(true);
  });

  it('takes a redelivery of a job that gave up, with its data', async () => {
    mocks.processInboxActivity.mockRejectedValue(new Error('no'));
    await enqueueInboxActivity(inbound(1, 12_000));
    startWorkers();
    await vi.waitFor(async () => expect(await inbox().getJobCountByTypes('failed')).toBe(1), {
      timeout: 10_000,
    });
    await vi.waitFor(async () => expect(await budget()).toBe(0));
    mocks.processInboxActivity.mockClear().mockResolvedValue(undefined);

    await enqueueInboxActivity(inbound(1, 12_000));

    await vi.waitFor(() => expect(mocks.processInboxActivity).toHaveBeenCalledTimes(1));
    const [activity] = mocks.processInboxActivity.mock.calls[0];
    expect((activity as { content: string }).content).toHaveLength(12_000);
  });

  it('keeps no more finished jobs than the retention', async () => {
    startWorkers();
    for (let id = 0; id < 8; id += 1) {
      await enqueueInboxActivity(inbound(id));
      await vi.waitFor(async () =>
        expect(await inbox().getJobCountByTypes('waiting', 'active')).toBe(0),
      );
    }

    await vi.waitFor(async () => expect(await inbox().getJobCountByTypes('completed')).toBe(3));
  });

  it('recounts the budget from the jobs when releases were missed', async () => {
    await enqueueInboxActivity(inbound(1, 12_000));
    await enqueueInboxActivity(inbound(2, 12_000));
    for (const job of await jobs()) await job.remove();
    await new Promise((resolve) => setTimeout(resolve, 300));

    await expect(enqueueInboxActivity(inbound(3, 12_000))).resolves.toBe(true);
    expect(await budget()).toBeLessThan(13_000);
  });

  it('does not let go of a job that is still to run', async () => {
    await enqueueInboxActivity(inbound(1, 12_000));
    const [job] = await jobs();

    await settlePayload(inbox(), job.id ?? '');

    expect(await budget()).toBeGreaterThan(12_000);
    expect((await jobs())[0].data.stripped).toBeUndefined();
  });

  it('applies the defaults to scheduled jobs and table drains', async () => {
    const periodic = getPeriodicQueue();
    await periodic?.upsertJobScheduler(
      'test:schedule',
      { every: 60_000 },
      { name: 'task', data: { task: 'flushAffinityEvents' } },
    );
    const scheduled = await periodic?.getJobs(['delayed', 'waiting']);
    expect(scheduled?.[0]?.opts).toMatchObject({
      stackTraceLimit: 1,
      removeOnFail: { count: 100 },
    });

    await expect(
      enqueueDeliveryWithJobId(
        {
          activityJson: { id: 'https://local/a/1', content: 'x'.repeat(20_000) },
          targetInbox: 'https://remote.example/inbox',
          senderOxyUserId: 'u',
        },
        'delivery:migrated:1',
      ),
    ).resolves.toBe(true);
    const delivery = getDeliveryQueue();
    if (!delivery) throw new Error('no queue');
    expect(Number(await redis.get(payloadKeys(delivery).total))).toBeGreaterThan(20_000);

    await reportQueueMetrics();
    expect(metrics.getGauge('queue_pending_jobs', { queue: 'federation-delivery' })).toBe(1);
    expect(await redis.hget('bull:federation-delivery:meta', 'opts.maxLenEvents')).toBe('1000');
  });
});
