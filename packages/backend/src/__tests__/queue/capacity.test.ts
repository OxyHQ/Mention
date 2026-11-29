import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DelayedError, UnrecoverableError } from 'bullmq';

/**
 * What each producer does when its queue is full, over stand-in queues. The
 * budget scripts themselves run against a real Redis in
 * `capacity.redis.test.ts`.
 */

const mocks = vi.hoisted(() => ({
  eval: vi.fn(),
  get: vi.fn(),
  queues: new Map<string, unknown>(),
}));

vi.mock('../../queue/connection', () => ({
  isQueueEnabled: () => true,
  getQueueConnection: () => ({ eval: mocks.eval, get: mocks.get }),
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
  };
});

import { addWithinCapacity, QueueFullError } from '../../queue/capacity';
import { INBOX_REMOVAL_MAX_DELAYED, QUEUE_CAPACITY } from '../../queue/constants';
import { shortenJobError, withShortFailures } from '../../queue/jobError';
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
import { reportQueueMetrics } from '../../queue/queueMetrics';
import { metrics } from '../../utils/metrics';

function standIn(name: string, pending = 0) {
  const queue = {
    name,
    pending,
    add: vi.fn(async () => undefined),
    getJob: vi.fn(async (_id: string): Promise<unknown> => undefined),
    getJobCountByTypes: vi.fn(async (..._types: string[]) => queue.pending),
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

beforeEach(() => {
  vi.clearAllMocks();
  mocks.queues.clear();
  mocks.eval.mockResolvedValue(1);
  metrics.reset();
});

describe('the job ceiling', () => {
  it('refuses an inbox activity to its caller, and counts it', async () => {
    const queue = full('federation-inbox');

    await expect(enqueueInboxActivity(like())).rejects.toMatchObject({
      name: 'QueueFullError',
      reason: 'backlog',
    });
    expect(queue.add).not.toHaveBeenCalled();
    expect(
      metrics.getCounter('queue_admission_refused_total', {
        queue: 'federation-inbox',
        reason: 'backlog',
      }),
    ).toBe(1);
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

    queue.getJob.mockResolvedValue({});
    await expect(enqueueDelivery(delivery())).resolves.toBe(true);
    expect(queue.add).not.toHaveBeenCalled();
  });

  it('stops draining table rows short of the ceiling', async () => {
    standIn('federation-delivery', QUEUE_CAPACITY['federation-delivery'].maxPending * 0.9);

    await expect(enqueueDeliveryWithJobId(delivery(), 'delivery:migrated:1')).resolves.toBe(false);
    await expect(enqueueDelivery(delivery())).resolves.toBe(true);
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

describe('the payload budget', () => {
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

  it('refuses data no job may carry', async () => {
    standIn('federation-inbox');
    const max = QUEUE_CAPACITY['federation-inbox'].payload?.maxBytes ?? 0;

    await expect(enqueueInboxActivity(like('x'.repeat(max)))).rejects.toMatchObject({
      reason: 'payload-size',
    });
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

describe('what a failed job stores', () => {
  it('shortens the message and the stack, keeping the error itself', async () => {
    for (const error of [
      new UnrecoverableError('y'.repeat(100_000)),
      new DelayedError('y'.repeat(100_000)),
    ]) {
      const processor = withShortFailures(async () => {
        throw error;
      });

      await expect(processor({})).rejects.toBe(error);
      expect(error.message).toHaveLength(300);
      expect(error.stack?.length).toBeLessThanOrEqual(1_000);
    }
  });

  it('passes the job and its token through, and leaves what is not an error', async () => {
    const processor = vi.fn(async (job: string, token?: string) => `${job}:${token}`);

    await expect(withShortFailures(processor)('job', 'token')).resolves.toBe('job:token');
    expect(() => shortenJobError('text')).not.toThrow();
  });
});

describe('reportQueueMetrics', () => {
  it('publishes each queue and how full the fullest bound is', async () => {
    standIn('federation-inbox', QUEUE_CAPACITY['federation-inbox'].maxPending / 4);
    standIn('federation-periodic', 9);
    mocks.get.mockResolvedValue(
      String((QUEUE_CAPACITY['federation-inbox'].payload?.budgetBytes ?? 0) / 2),
    );

    await reportQueueMetrics();

    expect(metrics.getGauge('queue_pending_jobs', { queue: 'federation-periodic' })).toBe(9);
    expect(metrics.getGauge('queue_fill_percent_max')).toBe(50);
  });

  it('never rejects', async () => {
    standIn('federation-inbox').getJobCountByTypes.mockRejectedValue(new Error('down'));

    await expect(reportQueueMetrics()).resolves.toBeUndefined();
  });
});
