import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';

/**
 * A remote `Delete` while Oxy is down, through the real producer, retry schedule
 * and inbox handlers against real rows. The origin was answered 202 and will not
 * send it again, so an outage must not lose it.
 *
 * The queue is the one stand-in. It keeps the two BullMQ behaviours that matter:
 * an add for an id it already holds is ignored, whatever state that job is in,
 * and a job that used up its attempts stays, as `failed`.
 */

interface StoredJob {
  data: Record<string, unknown>;
  opts: { jobId: string; attempts: number };
  state: 'waiting' | 'completed' | 'failed';
}

const mocks = vi.hoisted(() => ({
  lookupMany: vi.fn(),
  jobs: new Map<string, unknown>(),
  queue: { current: null as unknown },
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

import { inboxProcessingService } from '../../../connectors/activitypub/inbox.service';
import { closePostgres, connectPostgres, getDb } from '../../../db/postgres';
import { posts } from '../../../db/schema/posts';
import { INBOX_REMOVAL_BACKOFF_INTERVALS_MS } from '../../../queue/constants';
import { MAX_PENDING_INLINE_REMOVALS, processInboxInline } from '../../../queue/inboxInline';
import { enqueueInboxActivity } from '../../../queue/producers';
import type { InboxJobData } from '../../../queue/types';
import { inboxRemovalBackoff } from '../../../queue/workers';
import { isAccountHere } from '../../../services/federation/remoteAccountClassifier';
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
const WINDOW = INBOX_REMOVAL_BACKOFF_INTERVALS_MS.reduce((sum, delay) => sum + delay, 0);

const jobs = mocks.jobs as Map<string, StoredJob>;
const fakeQueue = {
  async add(_name: string, data: StoredJob['data'], opts: StoredJob['opts']) {
    if (!jobs.has(opts.jobId)) jobs.set(opts.jobId, { data, opts, state: 'waiting' });
  },
  async getJobState(id: string) {
    return jobs.get(id)?.state ?? 'unknown';
  },
  async remove(id: string) {
    jobs.delete(id);
  },
};

/** Simulated time since the `Delete` arrived; Oxy is down before `outageEnds`. */
let clock = 0;
let outageEnds = 0;

/** Run every waiting job as the worker would: attempt, wait the delay, attempt. */
async function work(): Promise<number> {
  let attempts = 0;
  for (const job of jobs.values()) {
    if (job.state !== 'waiting') continue;
    for (let made = 1; made <= job.opts.attempts; made += 1) {
      attempts = made;
      const data = job.data as unknown as InboxJobData;
      try {
        await inboxProcessingService.processInboxActivity(data.activity, data.verifiedActorUri);
        job.state = 'completed';
        break;
      } catch {
        if (made === job.opts.attempts) job.state = 'failed';
        else clock += inboxRemovalBackoff(made);
      }
    }
  }
  return attempts;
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
    const attempts = await work();

    expect(attempts).toBe(1);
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

    const attempts = await work();

    // Every attempt spent, nothing removed on a guess, and the job says so.
    expect(attempts).toBe(INBOX_REMOVAL_BACKOFF_INTERVALS_MS.length + 1);
    expect(clock).toBe(WINDOW);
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

  it('hands the retry to the queue when it has come back', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const applied = vi.fn(async () => {
      throw new Error('not yet');
    });

    await processInboxInline(job, applied);
    mocks.queue.current = fakeQueue;
    await vi.advanceTimersByTimeAsync(INBOX_REMOVAL_BACKOFF_INTERVALS_MS[0]);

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
    await expect(
      processInboxInline(job, failing, INBOX_REMOVAL_BACKOFF_INTERVALS_MS.length),
    ).rejects.toThrow('boom');
    expect(MAX_PENDING_INLINE_REMOVALS).toBeGreaterThan(0);
  });
});
