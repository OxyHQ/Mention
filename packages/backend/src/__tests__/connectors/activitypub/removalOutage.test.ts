import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import { DelayedError, type Job } from 'bullmq';

/**
 * A remote `Delete` while Oxy is down, through the real producer, worker
 * processor and inbox handlers against real rows. The origin was answered 202 and
 * will not send it again, so an outage should not lose it, within the bounds of
 * `queue/inboxRemoval`.
 *
 * The queue and its connection are the stand-ins. They keep the BullMQ behaviour
 * that matters: an add for an id already held is ignored; a failed attempt spends
 * one of the job's attempts; `moveToDelayed` does not; a job that spent them all
 * stays, as `failed`.
 */

interface StoredJob {
  id: string;
  data: Record<string, unknown>;
  opts: { jobId: string; attempts: number };
  state: 'waiting' | 'completed' | 'failed';
  attemptsMade: number;
}

const mocks = vi.hoisted(() => ({
  lookupMany: vi.fn(),
  jobs: new Map<string, unknown>(),
  queue: { current: null as unknown },
  /** The one sorted set the removal bound keeps: member to score. */
  waiting: new Map<string, number>(),
}));

vi.mock('../../../connectors/activitypub/crypto', () => ({
  getPublicKey: vi.fn(),
  signViaOxy: vi.fn(),
  signRequest: vi.fn(),
}));
vi.mock('../../../utils/oxyHelpers', () => ({
  getServiceOxyClient: vi.fn(() => ({ users: { lookupMany: mocks.lookupMany } })),
}));
vi.mock('../../../connectors/activitypub/outbox.service', () => ({
  outboxSyncService: { syncOutboxPosts: vi.fn() },
}));
vi.mock('../../../services/webshell/postPageEdgePurge', () => ({ purgePostPages: vi.fn() }));
vi.mock('../../../queue/queues', () => ({
  getInboxQueue: () => mocks.queue.current,
}));
vi.mock('../../../queue/connection', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../queue/connection')>()),
  getQueueConnection: () => ({
    zremrangebyscore: async (_key: string, min: number, max: number) => {
      for (const [member, score] of mocks.waiting) {
        if (score >= min && score <= max) mocks.waiting.delete(member);
      }
    },
    zscore: async (_key: string, member: string) => mocks.waiting.get(member) ?? null,
    zcard: async () => mocks.waiting.size,
    zadd: async (_key: string, score: number, member: string) => {
      mocks.waiting.set(member, score);
    },
  }),
}));

import { inboxProcessingService } from '../../../connectors/activitypub/inbox.service';
import { closePostgres, connectPostgres, getDb } from '../../../db/postgres';
import { posts } from '../../../db/schema/posts';
import {
  INBOX_JOB_ATTEMPTS,
  INBOX_REMOVAL_BACKOFF_INTERVALS_MS,
  INBOX_REMOVAL_MAX_DATA_BYTES,
  INBOX_REMOVAL_MAX_DELAYED,
  INBOX_REMOVAL_TRANSIENT_INTERVALS_MS,
} from '../../../queue/constants';
import { MAX_PENDING_INLINE_REMOVALS, processInboxInline } from '../../../queue/inboxInline';
import { compactRemovalJob, removalRetry } from '../../../queue/inboxRemoval';
import { enqueueInboxActivity } from '../../../queue/producers';
import type { InboxJobData } from '../../../queue/types';
import { processInboxJob } from '../../../queue/workers';
import {
  isAccountHere,
  PostOwnershipUnknownError,
} from '../../../services/federation/remoteAccountClassifier';
import {
  clearFederationScope,
  federationScope,
  seedActor,
  seedFollow,
  seedPost,
} from '../../helpers/federationFixtures';

const scope = federationScope('removal-outage');
const AUTHOR_URI = `${scope.origin}/users/bob`;
const AUTHOR = scope.user('bob');
const NOTE = `${AUTHOR_URI}/statuses/1`;
const HOUR = 60 * 60 * 1000;
const sum = (delays: readonly number[]) => delays.reduce((total, delay) => total + delay, 0);
const WINDOW = sum(INBOX_REMOVAL_BACKOFF_INTERVALS_MS);

const jobs = mocks.jobs as Map<string, StoredJob>;
const fakeQueue = {
  async add(_name: string, data: StoredJob['data'], opts: StoredJob['opts']) {
    if (!jobs.has(opts.jobId)) {
      jobs.set(opts.jobId, {
        id: opts.jobId,
        data,
        opts,
        state: 'waiting',
        attemptsMade: 0,
      });
    }
  },
  async getJob(id: string) {
    const job = jobs.get(id);
    return job
      ? { isFailed: async () => job.state === 'failed', remove: async () => jobs.delete(id) }
      : undefined;
  },
};

/** Simulated time since the `Delete` arrived; Oxy is down before `outageEnds`. */
let clock = 0;
let outageEnds = 0;

/** Run every waiting job as the worker would, advancing the clock over each wait. */
async function work(): Promise<number> {
  let runs = 0;
  for (const job of jobs.values()) {
    while (job.state === 'waiting') {
      runs += 1;
      let wait = 0;
      const handle = {
        id: job.id,
        data: job.data,
        async updateData(data: StoredJob['data']) {
          job.data = data;
        },
        async moveToDelayed(timestamp: number) {
          wait = timestamp - Date.now();
        },
      };
      try {
        await processInboxJob(handle as unknown as Job<InboxJobData>, 'token');
        job.state = 'completed';
      } catch (error) {
        if (!(error instanceof DelayedError)) {
          job.attemptsMade += 1;
          if (job.attemptsMade >= job.opts.attempts) job.state = 'failed';
          else wait = 5_000 * 2 ** (job.attemptsMade - 1);
        }
        clock += wait;
        // The wait is over: its place among the waiting removals is free.
        mocks.waiting.clear();
      }
    }
  }
  return runs;
}

const deleteActivity = {
  id: `${NOTE}#delete`,
  type: 'Delete',
  actor: AUTHOR_URI,
  object: { id: NOTE, type: 'Tombstone' },
};
const deliver = () =>
  enqueueInboxActivity({ activity: deleteActivity, verifiedActorUri: AUTHOR_URI });

const stamped = () =>
  seedPost(scope, { oxyUserId: AUTHOR, federation: { activityId: NOTE, actorUri: AUTHOR_URI } });
/** A legacy row with no actor URI: while Oxy is down nothing here settles whose it is. */
const actorless = () => seedPost(scope, { oxyUserId: AUTHOR, federation: { activityId: NOTE } });

async function exists(id: string): Promise<boolean> {
  const rows = await getDb().select({ id: posts.id }).from(posts).where(eq(posts.id, id));
  return rows.length === 1;
}

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(async () => {
  await clearFederationScope(scope);
  await seedActor(scope, { username: 'bob', uri: AUTHOR_URI, oxyUserId: AUTHOR });
  jobs.clear();
  mocks.waiting.clear();
  mocks.queue.current = fakeQueue;
  clock = 0;
  outageEnds = 0;
  mocks.lookupMany.mockReset();
  mocks.lookupMany.mockImplementation(async (ids: string[]) => {
    if (clock < outageEnds) throw new Error('Oxy is down');
    return { found: ids.map((id) => ({ id, type: 'federated' })), missing: [], failed: [] };
  });
});

afterEach(async () => {
  await clearFederationScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

describe('a Delete that arrives during an Oxy outage', () => {
  it("is applied at once when the signer's own stamp and the rows here settle it", async () => {
    outageEnds = WINDOW * 2;
    const post = await stamped();

    await deliver();
    const runs = await work();

    expect(runs).toBe(1);
    expect(await exists(post.id)).toBe(false);
  });

  for (const outage of [2 * 60_000, 2 * HOUR, 30 * HOUR]) {
    it(`is applied once Oxy returns after ${outage / HOUR} h, when only Oxy can settle it`, async () => {
      outageEnds = outage;
      const post = await actorless();

      await deliver();
      await work();

      expect(clock).toBeGreaterThanOrEqual(outage);
      expect(await exists(post.id)).toBe(false);
    });
  }

  it('is not lost for good by an outage longer than the whole retry window', async () => {
    outageEnds = WINDOW + HOUR;
    const post = await actorless();
    await deliver();

    const runs = await work();

    // Every wait and then the ordinary budget spent, nothing removed on a guess,
    // and the job says so.
    expect(runs).toBe(INBOX_REMOVAL_BACKOFF_INTERVALS_MS.length + INBOX_JOB_ATTEMPTS);
    expect(clock).toBeGreaterThanOrEqual(WINDOW);
    expect(clock).toBeLessThan(WINDOW + HOUR);
    expect([...jobs.values()].map((job) => job.state)).toEqual(['failed']);
    expect(await exists(post.id)).toBe(true);

    // The retained job does not swallow a redelivery once Oxy is back.
    clock = outageEnds;
    await deliver();
    await work();

    expect(await exists(post.id)).toBe(false);
  });

  it('keeps the post of an account that left something local, and retries', async () => {
    outageEnds = WINDOW * 2;
    await seedFollow(scope, {
      localUserId: AUTHOR,
      remoteActorUri: `${scope.origin}/users/carol`,
      direction: 'inbound',
      status: 'accepted',
    });
    const post = await stamped();
    await deliver();

    await work();

    expect(await exists(post.id)).toBe(true);
    expect([...jobs.values()].map((job) => job.state)).toEqual(['failed']);
  });

  it('gives up the long wait when too many removals already wait', async () => {
    outageEnds = WINDOW * 2;
    const post = await actorless();
    await deliver();
    const crowd = () => {
      for (let index = 0; index < INBOX_REMOVAL_MAX_DELAYED; index += 1) {
        mocks.waiting.set(`other-${index}`, Date.now() + HOUR);
      }
    };
    const handle = {
      id: 'inbox-crowded',
      data: [...jobs.values()][0].data,
      updateData: vi.fn(),
      moveToDelayed: vi.fn(),
    };
    crowd();

    await expect(processInboxJob(handle as unknown as Job<InboxJobData>, 'token')).rejects.toThrow(
      /who owns/,
    );

    expect(handle.moveToDelayed).not.toHaveBeenCalled();
    expect(await exists(post.id)).toBe(true);
    // A place that is already this job's, or one that is past due, is not refused.
    mocks.waiting.set('other-0', Date.now() - 1);
    await expect(
      processInboxJob(handle as unknown as Job<InboxJobData>, 'token'),
    ).rejects.toBeInstanceOf(DelayedError);
    expect(mocks.waiting.size).toBe(INBOX_REMOVAL_MAX_DELAYED);
  });

  it('keeps the ordinary budget for a job too large to hold for days', async () => {
    const data = {
      verifiedActorUri: AUTHOR_URI,
      activity: { type: 'Delete', object: 'x'.repeat(INBOX_REMOVAL_MAX_DATA_BYTES) },
    };
    await actorless();
    const handle = {
      id: 'inbox-large',
      data: { ...data, activity: { ...data.activity, object: NOTE, pad: data.activity.object } },
      updateData: vi.fn(),
      moveToDelayed: vi.fn(),
    };
    outageEnds = WINDOW;

    await expect(processInboxJob(handle as unknown as Job<InboxJobData>, 'token')).rejects.toThrow(
      /who owns/,
    );

    expect(handle.moveToDelayed).not.toHaveBeenCalled();
  });

  it('keeps what it stores of a failure short', async () => {
    mocks.lookupMany.mockResolvedValue({ found: [], missing: [], failed: [] });
    const failure = new Error('q'.repeat(50_000));
    const spy = vi.spyOn(inboxProcessingService, 'processInboxActivity').mockRejectedValue(failure);
    const handle = {
      id: 'inbox-long',
      data: { activity: deleteActivity, verifiedActorUri: AUTHOR_URI },
    };

    await expect(processInboxJob(handle as unknown as Job<InboxJobData>, 'token')).rejects.toBe(
      failure,
    );

    expect(failure.message.length).toBeLessThanOrEqual(300);
    expect(failure.stack?.length ?? 0).toBeLessThanOrEqual(1_000);
    spy.mockRestore();
  });

  it('does not wait for an Oxy read that never returns', async () => {
    const lookup = vi.fn(() => new Promise<never>(() => undefined));

    await expect(
      isAccountHere(AUTHOR, { stampedBySigner: true, lookup, timeoutMs: 20 }),
    ).resolves.toBe(false);
    await expect(
      isAccountHere(AUTHOR, { stampedBySigner: false, lookup, timeoutMs: 20 }),
    ).rejects.toThrow(/who owns/);
  });
});

describe('how long a failed removal waits', () => {
  const coded = (code: string) => Object.assign(new Error('failed'), { code });

  it('waits about three days for an owner Oxy could not name', () => {
    expect(WINDOW).toBeGreaterThan(48 * HOUR);
    expect(removalRetry(new PostOwnershipUnknownError(), 0)?.cause).toBe('ownership');
    expect(
      removalRetry(new PostOwnershipUnknownError(), INBOX_REMOVAL_BACKOFF_INTERVALS_MS.length),
    ).toBeNull();
  });

  it('waits a few hours for a connection or a timeout', () => {
    expect(sum(INBOX_REMOVAL_TRANSIENT_INTERVALS_MS)).toBeLessThan(5 * HOUR);
    for (const error of [
      coded('ECONNREFUSED'),
      coded('CONNECTION_CLOSED'),
      coded('57014'),
      coded('08006'),
      new Error('wrapped', { cause: coded('ETIMEDOUT') }),
      Object.assign(new Error('slow'), { name: 'TimeoutError' }),
    ]) {
      expect(removalRetry(error, 0)?.cause).toBe('transient');
    }
    expect(
      removalRetry(coded('ECONNRESET'), INBOX_REMOVAL_TRANSIENT_INTERVALS_MS.length),
    ).toBeNull();
  });

  it('gives anything else no extra wait, whatever its message says', () => {
    for (const error of [
      new Error('ETIMEDOUT connection closed timeout'),
      coded('22021'),
      coded('23505'),
      new TypeError('x is not a function'),
      'a string',
    ]) {
      expect(removalRetry(error, 0)).toBeNull();
    }
  });
});

describe('a Delete nothing stored here could match', () => {
  for (const [index, object] of [`${NOTE}\u0000`, `${NOTE}/${'x'.repeat(3_000)}`].entries()) {
    it(`is dropped without failing when its id cannot be stored (${index + 1})`, async () => {
      const activity = { ...deleteActivity, object };

      await expect(
        inboxProcessingService.processInboxActivity(activity, AUTHOR_URI),
      ).resolves.toBeUndefined();
      expect(compactRemovalJob({ activity, verifiedActorUri: AUTHOR_URI })).toBeNull();
    });
  }
});

describe('the inbox without a queue', () => {
  const job: InboxJobData = { activity: deleteActivity, verifiedActorUri: AUTHOR_URI };
  const apply = (data: InboxJobData) =>
    inboxProcessingService.processInboxActivity(data.activity, data.verifiedActorUri);

  beforeEach(() => {
    mocks.queue.current = null;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  /** Fire the pending retry and let its database work finish. */
  async function nextRetry(delay: number, applied: ReturnType<typeof vi.fn>): Promise<void> {
    const before = applied.mock.results.length;
    await vi.advanceTimersByTimeAsync(delay);
    expect(applied.mock.results.length).toBe(before + 1);
    await Promise.resolve(applied.mock.results[before].value).catch(() => undefined);
  }

  it('retries a failed Delete on the same schedule until it applies', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const post = await actorless();
    outageEnds = 1;
    const applied = vi.fn(apply);

    await processInboxInline(job, applied);
    expect(await exists(post.id)).toBe(true);
    clock = 1;
    await nextRetry(INBOX_REMOVAL_BACKOFF_INTERVALS_MS[0], applied);

    await vi.waitFor(async () => expect(await exists(post.id)).toBe(false));
  });

  const unreachable = () => Object.assign(new Error('not yet'), { code: 'ECONNREFUSED' });

  it('does not wait on a queue that never answers', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const applied = vi.fn(async () => {
      throw unreachable();
    });
    await processInboxInline(job, applied);
    // A disconnected connection holds every command.
    mocks.queue.current = { getJob: () => new Promise(() => undefined) };

    await vi.advanceTimersByTimeAsync(INBOX_REMOVAL_TRANSIENT_INTERVALS_MS[0]);
    await vi.advanceTimersByTimeAsync(2_000);

    expect(applied).toHaveBeenCalledTimes(2);
  });

  it('hands the retry to the queue when it has come back', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const applied = vi.fn(async () => {
      throw unreachable();
    });

    await processInboxInline(job, applied);
    mocks.queue.current = fakeQueue;
    await vi.advanceTimersByTimeAsync(INBOX_REMOVAL_TRANSIENT_INTERVALS_MS[0]);

    expect(jobs.size).toBe(1);
    expect(applied).toHaveBeenCalledTimes(1);
  });

  it('reports any other failure to its caller, and gives up past the schedule', async () => {
    const failing = async () => {
      throw new Error('boom');
    };

    await expect(
      processInboxInline({ ...job, activity: { type: 'Create' } }, failing),
    ).rejects.toThrow('boom');
    // A failure worth no extra wait, and one past its schedule.
    await expect(processInboxInline(job, failing)).rejects.toThrow('boom');
    await expect(
      processInboxInline(
        job,
        async () => {
          throw new PostOwnershipUnknownError();
        },
        INBOX_REMOVAL_BACKOFF_INTERVALS_MS.length,
      ),
    ).rejects.toThrow(/who owns/);
    expect(MAX_PENDING_INLINE_REMOVALS).toBeGreaterThan(0);
  });
});
