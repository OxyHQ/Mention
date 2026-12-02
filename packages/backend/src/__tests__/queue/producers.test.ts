import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';

const mocks = vi.hoisted(() => ({
  inboxAdd: vi.fn(),
  deliveryAdd: vi.fn(),
  getInboxQueue: vi.fn(),
  getDeliveryQueue: vi.fn(),
  erasureAdd: vi.fn(),
  getAccountErasureQueue: vi.fn(),
  inboxGetJob: vi.fn(),
  inboxRemove: vi.fn(),
  deliveryGetJob: vi.fn(),
}));

vi.mock('../../queue/queues', () => ({
  getInboxQueue: mocks.getInboxQueue,
  getDeliveryQueue: mocks.getDeliveryQueue,
  getAccountErasureQueue: mocks.getAccountErasureQueue,
}));

import {
  enqueueAccountErasure,
  enqueueInboxActivity,
  enqueueDelivery,
} from '../../queue/producers';
import {
  DELIVERY_JOB_ATTEMPTS,
  DELIVERY_BACKOFF_STRATEGY,
  INBOX_JOB_ATTEMPTS,
  INBOX_BACKOFF_BASE_MS,
  ACCOUNT_ERASURE_JOB_ATTEMPTS,
} from '../../queue/constants';

/** Mirror the producer's jobId hash (sha256 hex, first 40 chars). */
function shortHash(input: string): string {
  return createHash('sha256').update(input).digest('hex').slice(0, 40);
}

/**
 * BullMQ rejects a custom jobId that contains a `:` unless it splits into
 * exactly 3 parts (a deprecated compat path). Producer jobIds must therefore
 * carry NO colon at all — a `<prefix>:<hash>` (2-part) id threw at enqueue time
 * and every job silently fell back to the legacy-store queue. This asserts the real
 * invariant the mocked `add` cannot enforce for us.
 */
function expectValidBullmqJobId(jobId: unknown): void {
  expect(typeof jobId).toBe('string');
  expect(jobId as string).not.toContain(':');
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getInboxQueue.mockReturnValue({
    add: mocks.inboxAdd,
    getJob: mocks.inboxGetJob,
  });
  mocks.inboxGetJob.mockResolvedValue(undefined);
  mocks.getDeliveryQueue.mockReturnValue({
    add: mocks.deliveryAdd,
    getJob: mocks.deliveryGetJob,
  });
  mocks.deliveryGetJob.mockResolvedValue(undefined);
  mocks.inboxAdd.mockResolvedValue(undefined);
  mocks.deliveryAdd.mockResolvedValue(undefined);
  mocks.getAccountErasureQueue.mockReturnValue({ add: mocks.erasureAdd });
  mocks.erasureAdd.mockResolvedValue(undefined);
});

describe('enqueueInboxActivity', () => {
  it('dedupes inbound activities on a stable jobId derived from the verified actor and activity id', async () => {
    const activity = { id: 'https://remote/users/bob/statuses/1/activity', type: 'Like' };
    const ok = await enqueueInboxActivity({
      activity,
      verifiedActorUri: 'https://remote/users/bob',
    });

    expect(ok).toBe(true);
    const expectedJobId = `inbox-${shortHash(`https://remote/users/bob|${activity.id}`)}`;

    expect(mocks.inboxAdd).toHaveBeenCalledWith(
      'inbox',
      { activity, verifiedActorUri: 'https://remote/users/bob' },
      {
        jobId: expectedJobId,
        attempts: INBOX_JOB_ATTEMPTS,
        backoff: { type: 'exponential', delay: INBOX_BACKOFF_BASE_MS },
      },
    );
    // The generated id must be a legal BullMQ custom id (no colon).
    expectValidBullmqJobId(expectedJobId);
    expectValidBullmqJobId(mocks.inboxAdd.mock.calls[0][2].jobId);
  });

  it('produces the SAME jobId for a redelivered identical activity (idempotent enqueue)', async () => {
    const activity = { id: 'https://remote/users/bob/statuses/1/activity', type: 'Like' };
    await enqueueInboxActivity({ activity, verifiedActorUri: 'https://remote/users/bob' });
    await enqueueInboxActivity({ activity, verifiedActorUri: 'https://remote/users/bob' });

    const firstJobId = mocks.inboxAdd.mock.calls[0][2].jobId;
    const secondJobId = mocks.inboxAdd.mock.calls[1][2].jobId;
    expect(firstJobId).toBe(secondJobId);
  });

  it('does not collide when different verified actors reuse the same activity id', async () => {
    const activity = { id: 'https://remote/shared/activity', type: 'Like' };

    await enqueueInboxActivity({ activity, verifiedActorUri: 'https://remote/users/bob' });
    await enqueueInboxActivity({
      activity,
      verifiedActorUri: 'https://evil.example/users/mallory',
    });

    const firstJobId = mocks.inboxAdd.mock.calls[0][2].jobId;
    const secondJobId = mocks.inboxAdd.mock.calls[1][2].jobId;
    const bobJobId = `inbox-${shortHash(`https://remote/users/bob|${activity.id}`)}`;
    const malloryJobId = `inbox-${shortHash(`https://evil.example/users/mallory|${activity.id}`)}`;

    expect(firstJobId).toBe(bobJobId);
    expect(secondJobId).toBe(malloryJobId);
    expect(firstJobId).not.toBe(secondJobId);
  });

  const removal = (id: string, extra: Record<string, unknown> = {}) => ({
    activity: { id, type: 'Delete', object: 'https://remote/users/bob/statuses/1', ...extra },
    verifiedActorUri: 'https://remote/users/bob',
  });

  it('replaces a job that gave up, so a redelivery is not ignored', async () => {
    mocks.inboxGetJob.mockResolvedValue({ isFailed: async () => true, remove: mocks.inboxRemove });

    await enqueueInboxActivity(removal('https://remote/a/failed'));

    expect(mocks.inboxGetJob).toHaveBeenCalledWith(
      `inbox-${shortHash('https://remote/users/bob|https://remote/a/failed')}`,
    );
    expect(mocks.inboxRemove.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.inboxAdd.mock.invocationCallOrder[0],
    );
  });

  it('leaves a job that has not failed alone', async () => {
    mocks.inboxGetJob.mockResolvedValue({ isFailed: async () => false, remove: mocks.inboxRemove });

    await enqueueInboxActivity(removal('https://remote/a/2'));

    expect(mocks.inboxRemove).not.toHaveBeenCalled();
  });

  const huge = 'x'.repeat(500_000);

  it('stores a Delete reduced to what it needs, keeping one stack trace', async () => {
    await enqueueInboxActivity(
      removal('https://remote/a/3', {
        type: ['Delete', 'Extra'],
        summary: huge,
        signature: { signatureValue: huge },
        to: [huge],
        object: { id: 'https://remote/users/bob/statuses/1', type: 'Tombstone', content: huge },
      }),
    );

    const [, data, options] = mocks.inboxAdd.mock.calls[0];
    expect(data).toEqual({
      activity: {
        id: 'https://remote/a/3',
        type: 'Delete',
        actor: 'https://remote/users/bob',
        object: { id: 'https://remote/users/bob/statuses/1', type: 'Tombstone' },
      },
      verifiedActorUri: 'https://remote/users/bob',
    });
    expect(options).toMatchObject({ attempts: INBOX_JOB_ATTEMPTS, stackTraceLimit: 1 });
  });

  it('stores a relayed Delete reduced the same way', async () => {
    await enqueueInboxActivity(
      removal('https://remote/a/4', {
        type: 'Announce',
        summary: huge,
        object: {
          id: 'https://other/activities/1',
          type: 'Delete',
          actor: 'https://other/u/alice',
          summary: huge,
          object: 'https://other/post/1',
        },
      }),
    );

    expect(mocks.inboxAdd.mock.calls[0][1].activity).toEqual({
      id: 'https://remote/a/4',
      type: 'Announce',
      actor: 'https://remote/users/bob',
      object: {
        id: 'https://other/activities/1',
        type: 'Delete',
        actor: 'https://other/u/alice',
        object: 'https://other/post/1',
      },
    });
  });

  const unstorable: Array<[string, Record<string, unknown>]> = [
    ['an id that cannot be stored', { object: 'https://remote/\u0000' }],
    ['an oversized id', { object: `https://remote/${'x'.repeat(3_000)}` }],
    ['no object id', { object: { type: 'Tombstone' } }],
  ];
  for (const [what, shape] of unstorable) {
    it(`queues nothing for a Delete naming ${what}`, async () => {
      await expect(enqueueInboxActivity(removal('https://remote/a/5', shape))).resolves.toBe(true);

      expect(mocks.inboxAdd).not.toHaveBeenCalled();
    });
  }

  it('stores everything else as it arrived', async () => {
    const activity = { id: 'https://remote/a/6', type: 'Create', object: { content: 'hi' } };

    await enqueueInboxActivity({ activity, verifiedActorUri: 'https://remote/users/bob' });

    expect(mocks.inboxAdd.mock.calls[0][1].activity).toBe(activity);
    expect(mocks.inboxAdd.mock.calls[0][2]).not.toHaveProperty('stackTraceLimit');
  });

  it('falls back (returns false) when the activity has no stable id to dedupe on', async () => {
    const ok = await enqueueInboxActivity({
      activity: { type: 'Like' },
      verifiedActorUri: 'https://remote/users/bob',
    });

    expect(ok).toBe(false);
    expect(mocks.inboxAdd).not.toHaveBeenCalled();
  });

  it('returns false when no queue is available (caller processes inline)', async () => {
    mocks.getInboxQueue.mockReturnValue(null);
    const ok = await enqueueInboxActivity({
      activity: { id: 'https://remote/a/1', type: 'Like' },
      verifiedActorUri: 'https://remote/users/bob',
    });

    expect(ok).toBe(false);
  });
});

describe('enqueueDelivery', () => {
  it('dedupes deliveries on (targetInbox + activity id) with retry options', async () => {
    const activityJson = { id: 'https://local/a/1', type: 'Create' };
    const ok = await enqueueDelivery({
      activityJson,
      targetInbox: 'https://remote/inbox',
      senderOxyUserId: 'oxy_alice',
    });

    expect(ok).toBe(true);
    expect(mocks.deliveryAdd).toHaveBeenCalledWith(
      'delivery',
      { activityJson, targetInbox: 'https://remote/inbox', senderOxyUserId: 'oxy_alice' },
      {
        jobId: `delivery-${shortHash('https://remote/inbox|https://local/a/1')}`,
        attempts: DELIVERY_JOB_ATTEMPTS,
        backoff: { type: DELIVERY_BACKOFF_STRATEGY },
      },
    );
  });

  it('builds a colon-free jobId even though the inbox URL and activity id contain colons', async () => {
    // Regression: the raw inputs are full URLs (`https://…`), so a naive jobId
    // carried colons and BullMQ rejected it — every delivery fell back to the legacy store.
    const ok = await enqueueDelivery({
      activityJson: { id: 'https://local.example/users/alice/statuses/1', type: 'Create' },
      targetInbox: 'https://remote.example:8443/users/bob/inbox',
      senderOxyUserId: 'oxy_alice',
    });

    expect(ok).toBe(true);
    expectValidBullmqJobId(mocks.deliveryAdd.mock.calls[0][2].jobId);
  });

  it('produces the SAME colon-free jobId for an identical redelivery (stable dedupe)', async () => {
    const data = {
      activityJson: { id: 'https://local/a/1', type: 'Create' },
      targetInbox: 'https://remote/inbox',
      senderOxyUserId: 'oxy_alice',
    };
    await enqueueDelivery(data);
    await enqueueDelivery(data);

    const firstJobId = mocks.deliveryAdd.mock.calls[0][2].jobId;
    const secondJobId = mocks.deliveryAdd.mock.calls[1][2].jobId;
    expect(firstJobId).toBe(secondJobId);
    expectValidBullmqJobId(firstJobId);
  });

  it.each([
    ['completed', true, false, 1],
    ['failed', false, true, 1],
    ['still waiting', false, false, 0],
  ])('a Follow sent again over a %s job', async (_state, completed, failed, removals) => {
    const remove = vi.fn();
    mocks.deliveryGetJob.mockResolvedValue({
      isCompleted: async () => completed,
      isFailed: async () => failed,
      remove,
    });
    const activityJson = { id: 'https://local/users/a/follows/1', type: 'Follow' };

    await expect(
      enqueueDelivery({
        activityJson,
        targetInbox: 'https://remote/inbox',
        senderOxyUserId: 'oxy_alice',
      }),
    ).resolves.toBe(true);

    expect(remove).toHaveBeenCalledTimes(removals);
    expect(mocks.deliveryAdd).toHaveBeenCalledTimes(1);
  });

  it('omits the jobId (every enqueue is distinct) when the activity has no id', async () => {
    const ok = await enqueueDelivery({
      activityJson: { type: 'Create' },
      targetInbox: 'https://remote/inbox',
      senderOxyUserId: 'oxy_alice',
    });

    expect(ok).toBe(true);
    const options = mocks.deliveryAdd.mock.calls[0][2];
    expect(options.jobId).toBeUndefined();
    expect(options.attempts).toBe(DELIVERY_JOB_ATTEMPTS);
  });
});

describe('enqueueAccountErasure', () => {
  it('keys the job on the event id AND the attempt generation, one attempt, not kept once done', async () => {
    await expect(enqueueAccountErasure({ eventId: 'evt:1' }, 0)).resolves.toBe(true);
    await enqueueAccountErasure({ eventId: 'evt:1' }, 0);
    await enqueueAccountErasure({ eventId: 'evt:1' }, 2);

    const [first, redelivered, retried] = mocks.erasureAdd.mock.calls;
    expect(first[0]).toBe('account-erasure');
    expect(first[1]).toEqual({ eventId: 'evt:1' });
    expect(first[2]).toMatchObject({
      jobId: `accounterasure-${shortHash('evt:1|0')}`,
      attempts: 1,
      removeOnComplete: true,
    });
    expect(ACCOUNT_ERASURE_JOB_ATTEMPTS).toBe(1);
    expect(first[2].backoff).toBeUndefined();
    expectValidBullmqJobId(first[2].jobId);
    // A redelivery of a pending event dedupes; a retry after a failure does not.
    expect(redelivered[2].jobId).toBe(first[2].jobId);
    expect(retried[2].jobId).not.toBe(first[2].jobId);
  });

  it('returns false when no queue is available', async () => {
    mocks.getAccountErasureQueue.mockReturnValueOnce(null);
    await expect(enqueueAccountErasure({ eventId: 'evt-2' }, 0)).resolves.toBe(false);
  });
});
