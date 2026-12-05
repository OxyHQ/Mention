import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * What each producer does when its queue is over its bounds, in each mode, over
 * stand-in queues. The budget scripts themselves run against a real Redis in
 * `capacity.redis.test.ts`.
 */

const mocks = vi.hoisted(() => ({
  mode: 'enforce' as 'off' | 'shadow' | 'enforce',
  eval: vi.fn(),
  set: vi.fn(),
  exists: vi.fn(),
  lrange: vi.fn(),
  zrange: vi.fn(),
  hstrlen: vi.fn(),
  queues: new Map<string, unknown>(),
}));

vi.mock('../../queue/admissionMode', () => ({ queueAdmissionMode: () => mocks.mode }));
vi.mock('../../queue/connection', () => ({
  isQueueEnabled: () => true,
  getQueueConnection: () => ({
    eval: mocks.eval,
    set: mocks.set,
    exists: mocks.exists,
    lrange: mocks.lrange,
    zrange: mocks.zrange,
    pipeline: () => {
      const keys: string[] = [];
      return {
        hstrlen: (key: string) => keys.push(key),
        exec: async () => keys.map((key) => [null, mocks.hstrlen(key)]),
      };
    },
  }),
}));
vi.mock('../../queue/queues', () => {
  const queue = (name: string) => () => mocks.queues.get(name) ?? null;
  return {
    getInboxQueue: queue('federation-inbox'),
    getDeliveryQueue: queue('federation-delivery'),
    getPeriodicQueue: queue('federation-periodic'),
    getSharingCleanupQueue: queue('federation-sharing-cleanup'),
    getInstagramGraphSyncQueue: queue('instagram-graph-sync'),
    getMediaMetadataEnrichQueue: queue('media-metadata-enrich'),
    getSubscriberNotificationQueue: queue('subscriber-notifications'),
    getAccountErasureQueue: queue('account-erasure'),
    getPostPageEdgePurgeQueue: queue('post-page-edge-purge'),
    getFollowSyncQueue: queue('federation-follow-sync'),
  };
});

import { addWithinCapacity, settlePayload } from '../../queue/capacity';
import {
  DELIVERY_DRAIN_RESERVE_JOBS,
  INBOX_REMOVAL_MAX_DELAYED,
  QUEUE_CAPACITY,
  QUEUE_METRICS_INTERVAL_MS,
  QUEUE_METRICS_SCAN_LIMIT,
} from '../../queue/constants';
import {
  enqueueAccountErasure,
  enqueueDelivery,
  enqueueDeliveryWithJobId,
  enqueueInboxActivity,
  enqueueInstagramGraphSync,
  enqueueMediaMetadataEnrich,
  enqueuePostPageEdgePurge,
  enqueueSharingCleanup,
  enqueueSubscriberNotifications,
} from '../../queue/producers';
import { QueueFullError } from '../../queue/queueFullError';
import { reportQueueMetrics } from '../../queue/queueMetrics';
import { metrics } from '../../utils/metrics';

function standIn(name: string, pending = 0) {
  const queue = {
    name,
    pending,
    add: vi.fn(async () => undefined),
    getJob: vi.fn(async (_id: string): Promise<unknown> => undefined),
    getJobCountByTypes: vi.fn(async (..._types: string[]) => queue.pending),
    getJobCounts: vi.fn(async (..._types: string[]) => ({
      waiting: queue.pending,
      active: 0,
      delayed: 0,
      prioritized: 0,
      failed: 0,
    })),
    toKey: (key: string) => `bull:${name}:${key}`,
  };
  mocks.queues.set(name, queue);
  return queue;
}

const full = (name: string) => standIn(name, QUEUE_CAPACITY[name].maxPending);
const large = 'x'.repeat(20_000);
const ACTOR = 'https://remote.example/users/bob';
const like = (content?: string) => ({
  activity: { id: `${ACTOR}/likes/1`, type: 'Like', ...(content ? { content } : {}) },
  verifiedActorUri: ACTOR,
});
const delivery = (content?: string, id: string | undefined = 'https://local/a/1') => ({
  activityJson: { ...(id ? { id } : {}), type: 'Create', ...(content ? { content } : {}) },
  targetInbox: 'https://remote.example/inbox',
  senderOxyUserId: 'oxy_alice',
});
const refusals = (queue: string, reason: string, mode = 'enforce') =>
  metrics.getCounter('queue_admission_refused_total', { queue, reason, mode });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.mode = 'enforce';
  mocks.queues.clear();
  mocks.eval.mockResolvedValue(1);
  // No overflow is under way.
  mocks.exists.mockResolvedValue(0);
  metrics.reset();
});

describe('the job ceiling, enforced', () => {
  it('refuses an inbox activity to its caller, and counts it', async () => {
    const queue = full('federation-inbox');

    await expect(enqueueInboxActivity(like())).rejects.toMatchObject({
      name: 'QueueFullError',
      reason: 'backlog',
    });
    expect(queue.add).not.toHaveBeenCalled();
    expect(refusals('federation-inbox', 'backlog')).toBe(1);
  });

  it('keeps room for a removal, up to what may wait at once', async () => {
    const queue = full('federation-inbox');
    const removal = {
      activity: { id: `${ACTOR}/d/1`, type: 'Delete', object: `${ACTOR}/statuses/1` },
      verifiedActorUri: ACTOR,
    };

    await expect(enqueueInboxActivity(removal)).resolves.toBe(true);
    expect(queue.add).toHaveBeenCalledTimes(1);

    queue.pending += INBOX_REMOVAL_MAX_DELAYED;
    await expect(enqueueInboxActivity(removal)).rejects.toBeInstanceOf(QueueFullError);
  });

  it('accepts a redelivery of a job already held, however full it is', async () => {
    const queue = full('federation-inbox');
    queue.getJob.mockResolvedValue({ isFailed: async () => false });

    await expect(enqueueInboxActivity(like())).resolves.toBe(true);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('turns a delivery away to the table, and a job already held is not turned away', async () => {
    const queue = full('federation-delivery');

    await expect(enqueueDelivery(delivery())).resolves.toBe(false);
    expect(mocks.set).toHaveBeenLastCalledWith(
      'bull:federation-delivery:overflow-at',
      expect.any(Number),
    );

    queue.getJob.mockResolvedValue({});
    await expect(enqueueDelivery(delivery())).resolves.toBe(true);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('sends deliveries after the ones already in the table, even with room', async () => {
    const queue = standIn('federation-delivery');
    mocks.exists.mockResolvedValue(1);

    await expect(enqueueDelivery(delivery())).resolves.toBe(false);
    expect(queue.add).not.toHaveBeenCalled();
    expect(refusals('federation-delivery', 'backlog')).toBe(0);
    // Following the table does not extend the overflow.
    expect(mocks.set).not.toHaveBeenCalled();

    queue.getJob.mockResolvedValue({});
    await expect(enqueueDelivery(delivery())).resolves.toBe(true);
  });

  it('gives the table drain a reserve above the ceiling, and counts no refusal of it', async () => {
    const queue = full('federation-delivery');

    await expect(enqueueDeliveryWithJobId(delivery(), 'delivery:migrated:1')).resolves.toBe(
      'queued',
    );

    queue.pending += DELIVERY_DRAIN_RESERVE_JOBS;
    await expect(enqueueDeliveryWithJobId(delivery(), 'delivery:migrated:2')).resolves.toBe(
      'backlog',
    );
    expect(metrics.getSeries('queue_admission_refused_total')).toEqual([]);
  });

  it('leaves the callers that can do the work themselves to do it', async () => {
    full('federation-sharing-cleanup');
    full('subscriber-notifications');
    full('media-metadata-enrich');

    await expect(
      enqueueSharingCleanup({ oxyUserId: 'u', username: 'alice', nonce: '1' }),
    ).resolves.toBe(false);
    await expect(enqueueSubscriberNotifications({ postId: 'p', authorId: 'a' })).resolves.toBe(
      false,
    );
    await expect(enqueueMediaMetadataEnrich({ postId: 'p' })).resolves.toBe(false);
  });

  it('drops an Instagram sync rather than have it run in this process', async () => {
    const queue = full('instagram-graph-sync');

    await expect(enqueueInstagramGraphSync({ actorId: 'a', trigger: 'follow' })).resolves.toBe(
      true,
    );
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('throws for an erasure, which its ledger keeps', async () => {
    full('account-erasure');

    await expect(enqueueAccountErasure({ eventId: 'e' }, 0)).rejects.toBeInstanceOf(QueueFullError);
  });

  it('keeps half the purge queue for a person’s own change', async () => {
    standIn('post-page-edge-purge', QUEUE_CAPACITY['post-page-edge-purge'].maxPending / 2);
    const job = { kind: 'posts' as const, postIds: ['p'], reason: 'delete' as const };

    await expect(enqueuePostPageEdgePurge(job, { priority: 5, delayMs: 0 })).rejects.toBeInstanceOf(
      QueueFullError,
    );
    await expect(enqueuePostPageEdgePurge(job, { priority: 1, delayMs: 0 })).resolves.toBe(true);
  });

  it('retries a media purge for about a day, a post page for ten minutes', async () => {
    const queue = standIn('post-page-edge-purge');

    await enqueuePostPageEdgePurge(
      { kind: 'media', zoneId: 'z', tags: ['t'], reason: 'media_moderation' },
      { priority: 1, delayMs: 0 },
    );
    await enqueuePostPageEdgePurge(
      { kind: 'posts', postIds: ['p'], reason: 'delete' },
      { priority: 1, delayMs: 0 },
    );

    const options = queue.add.mock.calls.map(
      (call) => (call as unknown[])[2] as { attempts: number; backoff: { delay: number } },
    );
    expect(options.map((o) => o.attempts)).toEqual([15, 8]);
    // 14 exponential waits from 5 s: (2^14 - 1) x 5 s, about 22.7 hours.
    expect(((2 ** 14 - 1) * options[0].backoff.delay) / 3_600_000).toBeGreaterThan(22);
  });

  it('counts the adds still under way', async () => {
    const queue = standIn('account-erasure', QUEUE_CAPACITY['account-erasure'].maxPending - 1);
    let finish: () => void = () => undefined;
    const first = addWithinCapacity(
      queue,
      { jobId: 'one', data: {} },
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );

    await expect(
      addWithinCapacity(queue, { jobId: 'two', data: {} }, async () => undefined),
    ).resolves.toBe('backlog');
    await vi.waitFor(() => expect(queue.getJobCountByTypes).toHaveBeenCalledTimes(2));
    finish();
    await expect(first).resolves.toBeNull();
  });

  it('leaves a queue without a ceiling alone', async () => {
    const queue = standIn('federation-periodic', 1_000_000);
    const add = vi.fn(async () => undefined);

    await expect(addWithinCapacity(queue, { data: {} }, add)).resolves.toBeNull();
    expect(add).toHaveBeenCalledTimes(1);
  });
});

describe('shadow, the default', () => {
  beforeEach(() => {
    mocks.mode = 'shadow';
  });

  it('counts what would be refused, and adds it all the same', async () => {
    const inbox = full('federation-inbox');
    const deliveries = full('federation-delivery');
    const erasures = full('account-erasure');

    await expect(enqueueInboxActivity(like())).resolves.toBe(true);
    await expect(enqueueDelivery(delivery())).resolves.toBe(true);
    await expect(enqueueAccountErasure({ eventId: 'e' }, 0)).resolves.toBe(true);

    for (const queue of [inbox, deliveries, erasures]) {
      expect(queue.add).toHaveBeenCalledTimes(1);
    }
    expect(refusals('federation-inbox', 'backlog', 'shadow')).toBe(1);
    expect(refusals('federation-delivery', 'backlog', 'shadow')).toBe(1);
    expect(mocks.exists).not.toHaveBeenCalled();
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it('adds the job when the measurement fails', async () => {
    const queue = standIn('federation-inbox');
    queue.getJobCountByTypes.mockRejectedValue(new Error('count failed'));

    await expect(enqueueInboxActivity(like())).resolves.toBe(true);
    expect(queue.add).toHaveBeenCalledTimes(1);

    queue.getJobCountByTypes.mockResolvedValue(0);
    mocks.eval.mockRejectedValue(new Error('script failed'));
    await expect(enqueueInboxActivity(like(large))).resolves.toBe(true);
    expect(queue.add).toHaveBeenCalledTimes(2);
  });

  it('asks the budget without ever asking it to change a job’s data', async () => {
    standIn('federation-inbox');
    mocks.eval.mockResolvedValue(0);

    await expect(enqueueInboxActivity(like(large))).resolves.toBe(true);
    await settlePayload({ toKey: (key: string) => key }, 'job', { activity: {} });

    expect(refusals('federation-inbox', 'payload-budget', 'shadow')).toBe(1);
    // The stripped data is each script's last argument.
    for (const call of mocks.eval.mock.calls) expect(call.at(-1)).toBe('');
  });
});

describe('off', () => {
  it('reads nothing and adds everything', async () => {
    mocks.mode = 'off';
    const queue = full('federation-inbox');

    await expect(enqueueInboxActivity(like(large))).resolves.toBe(true);
    await settlePayload({ toKey: (key: string) => key }, 'job');

    expect(queue.add).toHaveBeenCalledTimes(1);
    expect(queue.getJobCountByTypes).not.toHaveBeenCalled();
    expect(mocks.eval).not.toHaveBeenCalled();
  });
});

describe('the payload budget, enforced', () => {
  it('is not asked about small data', async () => {
    standIn('federation-inbox');

    await enqueueInboxActivity(like());

    expect(mocks.eval).not.toHaveBeenCalled();
  });

  it('refuses large data when it is spent, and the data stays as it arrived', async () => {
    const queue = standIn('federation-inbox');
    mocks.eval.mockResolvedValue(0);

    await expect(enqueueInboxActivity(like(large))).rejects.toMatchObject({
      reason: 'payload-budget',
    });
    expect(queue.add).not.toHaveBeenCalled();

    mocks.eval.mockResolvedValue(1);
    const job = like(large);
    await enqueueInboxActivity(job);
    expect(queue.add).toHaveBeenCalledWith('inbox', job, expect.anything());
  });

  it('refuses data no job may carry, without holding the delivery overflow open', async () => {
    standIn('federation-inbox');
    standIn('federation-delivery');
    const max = QUEUE_CAPACITY['federation-inbox'].payload?.maxBytes ?? 0;

    await expect(enqueueInboxActivity(like('x'.repeat(max)))).rejects.toMatchObject({
      reason: 'payload-size',
    });
    await expect(enqueueDelivery(delivery('x'.repeat(max)))).resolves.toBe(false);
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it('turns away a large delivery with no id to hold its budget under', async () => {
    standIn('federation-delivery');

    await expect(enqueueDelivery(delivery(large, ''))).resolves.toBe(false);
    expect(mocks.eval).not.toHaveBeenCalled();
  });

  it('is given back when the add fails, and the failure is the caller’s', async () => {
    const queue = standIn('federation-delivery');
    queue.add.mockRejectedValue(new Error('add failed'));
    mocks.eval.mockResolvedValueOnce(1).mockRejectedValueOnce(new Error('release failed'));

    await expect(enqueueDelivery(delivery(large))).rejects.toThrow('add failed');
    expect(mocks.eval).toHaveBeenCalledTimes(2);
  });
});

describe('reportQueueMetrics', () => {
  beforeEach(() => {
    mocks.set.mockResolvedValue('OK');
    mocks.lrange.mockResolvedValue([]);
    mocks.zrange.mockResolvedValue([]);
  });

  it('publishes depths, data bytes and how full the fullest bound is', async () => {
    mocks.mode = 'shadow';
    const inboxQueue = standIn('federation-inbox');
    inboxQueue.getJobCounts.mockResolvedValue({
      waiting: 1,
      active: 0,
      delayed: 1,
      prioritized: 0,
      failed: 1,
    });
    standIn('federation-periodic', 9);
    const budget = QUEUE_CAPACITY['federation-inbox'].payload?.budgetBytes ?? 0;
    mocks.lrange.mockImplementation(async (key: string) =>
      key.endsWith(':wait') ? ['small', 'big'] : [],
    );
    mocks.zrange.mockImplementation(async (key: string) =>
      key.endsWith(':failed') ? ['gone'] : [],
    );
    mocks.hstrlen.mockImplementation((key: string) => (key.endsWith(':big') ? budget / 2 : 100));

    await reportQueueMetrics();

    const inbox = { queue: 'federation-inbox' };
    expect(inboxQueue.getJobCounts).toHaveBeenCalledExactlyOnceWith(
      'waiting',
      'active',
      'delayed',
      'prioritized',
      'failed',
    );
    expect(metrics.getGauge('queue_pending_jobs', { queue: 'federation-periodic' })).toBe(9);
    expect(metrics.getGauge('queue_pending_jobs', inbox)).toBe(2);
    expect(metrics.getGauge('queue_delayed_jobs', inbox)).toBe(1);
    expect(metrics.getGauge('queue_failed_jobs', inbox)).toBe(1);
    expect(metrics.getGauge('queue_pending_data_bytes', inbox)).toBe(budget / 2 + 100);
    expect(metrics.getGauge('queue_pending_large_bytes', inbox)).toBe(budget / 2);
    expect(metrics.getGauge('queue_failed_data_bytes', inbox)).toBe(100);
    expect(metrics.getGauge('queue_fill_percent_max')).toBe(50);
  });

  it('only lets the worker claiming the interval scan the queues', async () => {
    const inbox = standIn('federation-inbox');
    mocks.set.mockResolvedValueOnce(null);
    const now = vi.spyOn(Date, 'now').mockReturnValue(3 * QUEUE_METRICS_INTERVAL_MS);
    try {
      await reportQueueMetrics();
      expect(inbox.getJobCounts).not.toHaveBeenCalled();
      expect(mocks.set).toHaveBeenCalledExactlyOnceWith(
        'mention:queue-metrics:3',
        '1',
        'PX',
        2 * QUEUE_METRICS_INTERVAL_MS,
        'NX',
      );
      now.mockReturnValue(4 * QUEUE_METRICS_INTERVAL_MS);
      await reportQueueMetrics();
      expect(mocks.set).toHaveBeenLastCalledWith(
        'mention:queue-metrics:4',
        '1',
        'PX',
        2 * QUEUE_METRICS_INTERVAL_MS,
        'NX',
      );
      expect(inbox.getJobCounts).toHaveBeenCalledOnce();
    } finally {
      now.mockRestore();
    }
  });

  it('publishes zero bytes for an empty queue without reading job IDs', async () => {
    standIn('federation-inbox');
    await reportQueueMetrics();
    expect(mocks.lrange).not.toHaveBeenCalled();
    expect(mocks.zrange).not.toHaveBeenCalled();
    expect(mocks.hstrlen).not.toHaveBeenCalled();
    expect(metrics.getGauge('queue_pending_data_bytes', { queue: 'federation-inbox' })).toBe(0);
  });

  it('only requests enough pending IDs to fill the scan budget', async () => {
    standIn('federation-inbox', QUEUE_METRICS_SCAN_LIMIT);
    mocks.lrange
      .mockResolvedValueOnce(['one'])
      .mockResolvedValueOnce(Array.from({ length: QUEUE_METRICS_SCAN_LIMIT - 1 }, () => 'active'));
    mocks.hstrlen.mockReturnValue(1);

    await reportQueueMetrics();

    expect(mocks.lrange).toHaveBeenNthCalledWith(
      2,
      'bull:federation-inbox:active',
      0,
      QUEUE_METRICS_SCAN_LIMIT - 2,
    );
    expect(mocks.zrange).not.toHaveBeenCalled();
    expect(mocks.hstrlen).toHaveBeenCalledTimes(QUEUE_METRICS_SCAN_LIMIT);
  });

  it('never rejects', async () => {
    standIn('federation-inbox').getJobCounts.mockRejectedValue(new Error('down'));

    await expect(reportQueueMetrics()).resolves.toBeUndefined();
  });
});
