/**
 * The followed outbox sync and the poll backoff: an account waits longer only
 * while the inbox demonstrably delivers it, and every doubt puts it back on every
 * 15-minute tick. The outbox read itself is mocked at the connector; the follow
 * and actor rows are real.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MtnConfig } from '@mention/shared-types';

const mocks = vi.hoisted(() => ({
  syncOutboxPostsDetailed: vi.fn(),
  redis: { current: undefined as unknown },
}));

vi.mock('../../../utils/redis', () => ({
  getRedisClient: () => mocks.redis.current,
  closeRedisConnection: vi.fn(),
  reportRedisConnectionFailure: vi.fn(),
}));

vi.mock('../../../connectors/activitypub/ActivityPubConnector', () => ({
  activityPubConnector: { syncOutboxPostsDetailed: mocks.syncOutboxPostsDetailed },
  isPermanentlyUnavailableOutboxReason: () => false,
}));

vi.mock('../../../connectors/atproto/AtprotoConnector', () => ({
  atprotoConnector: { enabled: true, syncFollowedAccounts: vi.fn(async () => 0) },
}));

vi.mock('../../../db/federation/followRepository', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../db/federation/followRepository')>();
  return {
    ...actual,
    distinctRemoteActorUris: async (filter: Parameters<typeof actual.distinctRemoteActorUris>[0]) =>
      (await actual.distinctRemoteActorUris(filter)).filter((uri) => uri.includes('pollbackoff')),
  };
});

import { config } from '../../../config';
import { recordInboxDelivery } from '../../../connectors/activitypub/followedPollSchedule';
import { closePostgres, connectPostgres } from '../../../db/postgres';
import { logger } from '../../../utils/logger';
import { federationJobScheduler } from '../../../services/federation/FederationJobScheduler';
import { createMemoryRedis } from '../../helpers/memoryRedis';
import {
  clearFederationScope,
  federationScope,
  seedActor,
  seedFollow,
} from '../../helpers/federationFixtures';

const scope = federationScope('pollbackoff');
const redis = createMemoryRedis();
const TICK = 15 * 60 * 1000;
const HOUR = 60 * 60 * 1000;
// Hundreds of scheduler ticks against Postgres: well past the 5 s default on a
// loaded runner.
const TICKS_TIMEOUT_MS = 30_000;
const settings = MtnConfig.federation.followedPollBackoff.activityPub;
const configured = config.federation.followedPollBackoff;
let actorUri: string;
let now: number;

const quietRead = { shouldStampCooldown: true, importedPublishedAt: [] as Date[] };

/** One tick of the job; whether it read the followed account. */
async function tick(): Promise<boolean> {
  vi.setSystemTime(now);
  mocks.syncOutboxPostsDetailed.mockClear();
  await federationJobScheduler.syncFollowedActorsPosts();
  now += TICK;
  return mocks.syncOutboxPostsDetailed.mock.calls.length > 0;
}

/** `count` ticks, the inbox delivering from the account before each. */
async function pushedTicks(count: number): Promise<number[]> {
  const read: number[] = [];
  for (let i = 0; i < count; i++) {
    vi.setSystemTime(now);
    await recordInboxDelivery('Create', actorUri);
    if (await tick()) read.push(i);
  }
  return read;
}

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(async () => {
  vi.clearAllMocks();
  vi.useFakeTimers({ toFake: ['Date'] });
  now = Date.parse('2026-06-01T00:00:00Z');
  redis.clear();
  mocks.redis.current = redis;
  config.federation.followedPollBackoff = 'enforce';
  mocks.syncOutboxPostsDetailed.mockResolvedValue(quietRead);
  await clearFederationScope(scope);
  actorUri = (await seedActor(scope, { oxyUserId: scope.user('remote') })).uri;
  await seedFollow(scope, { remoteActorUri: actorUri, direction: 'outbound' });
});

afterEach(() => {
  vi.useRealTimers();
  config.federation.followedPollBackoff = configured;
});

afterAll(async () => {
  await clearFederationScope(scope);
  await closePostgres();
});

describe('followed outbox poll backoff', { timeout: TICKS_TIMEOUT_MS }, () => {
  it('is only measured by default', () => {
    expect(configured).toBe('shadow');
  });

  it('keeps reading every tick an account the inbox never delivered', async () => {
    for (let i = 0; i < 6; i++) expect(await tick()).toBe(true);
  });

  it('doubles the wait of a delivered account up to a day', async () => {
    const read = await pushedTicks(400);
    const gaps = read.slice(1).map((at, index) => (at - read[index]) * TICK);

    expect(gaps.slice(0, 7)).toEqual([
      TICK,
      2 * TICK,
      4 * TICK,
      8 * TICK,
      16 * TICK,
      32 * TICK,
      64 * TICK,
    ]);
    expect(Math.max(...gaps)).toBe(settings.maxPollIntervalMs);
  });

  it.each([
    ['no delivery from anyone', settings.inboxWindowMs],
    ['no delivery from its server', settings.domainWindowMs],
  ])('reads again once there is %s', async (_label, window) => {
    await pushedTicks(200);
    expect(await tick()).toBe(false);

    now += window;
    // Keep the wider signals alive when only the narrower one is meant to lapse.
    if (window === settings.domainWindowMs) {
      vi.setSystemTime(now);
      await recordInboxDelivery('Create', 'https://elsewhere.example/users/other');
    }
    expect(await tick()).toBe(true);
    // And on every tick until it delivers again.
    expect(await tick()).toBe(true);
  });

  it('reads one page on the short cadence, and pages back over the whole wait after one', async () => {
    const reads: Array<{ at: number; options: Record<string, unknown> }> = [];
    mocks.syncOutboxPostsDetailed.mockImplementation(async (_actor, options) => {
      reads.push({ at: Date.now(), options });
      return quietRead;
    });

    expect(await pushedTicks(8)).toEqual([0, 1, 3, 7]);

    const short = { limit: 20, importReason: 'followed_outbox' };
    expect(reads.slice(0, 2).map((read) => read.options)).toEqual([short, short]);
    for (const index of [2, 3]) {
      expect(reads[index].options).toEqual({
        limit: settings.catchUpLimit,
        importReason: 'followed_outbox',
        readBackTo: new Date(reads[index - 1].at - settings.missGraceMs),
      });
    }
  });

  it('goes back to every tick after a post push missed', async () => {
    await pushedTicks(40);
    let missedAt: number | undefined;
    mocks.syncOutboxPostsDetailed.mockImplementation(async () => {
      if (missedAt !== undefined) return quietRead;
      missedAt = Date.now();
      return { ...quietRead, importedPublishedAt: [new Date(Date.now() - HOUR)] };
    });
    while (missedAt === undefined) await pushedTicks(1);

    // No wait is left, and the account's own evidence is gone.
    for (let i = 0; i < 4; i++) expect(await tick()).toBe(true);
    expect(mocks.syncOutboxPostsDetailed.mock.calls[0][1]).toMatchObject({ limit: 20 });
  });

  it('does not count a post still on its way', async () => {
    await pushedTicks(40);
    mocks.syncOutboxPostsDetailed.mockImplementation(async () => ({
      ...quietRead,
      importedPublishedAt: [new Date(Date.now() - settings.missGraceMs / 2)],
    }));

    const read = await pushedTicks(100);

    expect(read.length).toBeLessThan(10);
  });

  it('does not lengthen a wait on a read that failed', async () => {
    mocks.syncOutboxPostsDetailed.mockResolvedValue({ shouldStampCooldown: false });

    expect(await pushedTicks(6)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('keeps the boundary of a catch-up that failed part way, even one that found a miss', async () => {
    await pushedTicks(40);
    const reads: Array<Record<string, unknown>> = [];
    let failures = 2;
    mocks.syncOutboxPostsDetailed.mockImplementation(async (_actor, options) => {
      reads.push(options);
      if (failures === 0) return quietRead;
      failures--;
      // Some pages were stored, a post push missed among them, then one failed.
      return { shouldStampCooldown: false, importedPublishedAt: [new Date(Date.now() - HOUR)] };
    });
    while (reads.length === 0) await pushedTicks(1);
    const boundary = reads[0].readBackTo;
    expect(boundary).toBeInstanceOf(Date);

    // Read on every tick, from the same boundary, until one read completes.
    expect(await tick()).toBe(true);
    expect(await tick()).toBe(true);
    expect(reads.slice(1, 3).map((options) => options.readBackTo)).toEqual([boundary, boundary]);

    expect(await tick()).toBe(true);
    expect(reads[3]).toMatchObject({ limit: 20 });
  });

  it('gives up a boundary nothing has completed against for two days', async () => {
    await pushedTicks(40);
    mocks.syncOutboxPostsDetailed.mockResolvedValue({ shouldStampCooldown: false });
    while (!(await tick()));
    now += 2 * settings.maxPollIntervalMs;
    await tick();
    await tick();

    expect(mocks.syncOutboxPostsDetailed.mock.calls[0][1]).toMatchObject({ limit: 20 });
  });

  it.each([
    ['shadow', 1],
    ['enforce', 0],
  ] as const)('counts a young post the read got first in %s: %i', async (mode, expected) => {
    config.federation.followedPollBackoff = mode;
    // Shadow reads every tick but moves the schedule only on due ones.
    await pushedTicks(8);
    const missed = vi.fn(() => undefined);
    mocks.syncOutboxPostsDetailed.mockImplementation(async () => {
      missed();
      return {
        ...quietRead,
        importedPublishedAt: [new Date(Date.now() - settings.missGraceMs / 2)],
      };
    });
    const info = vi.spyOn(logger, 'info');
    while (missed.mock.calls.length === 0) await pushedTicks(1);

    expect(info).toHaveBeenCalledWith(
      '[FedSync] followed poll backoff',
      expect.objectContaining({ missed: expected }),
    );
    info.mockRestore();
  });

  it('reads every tick when Redis is unavailable', async () => {
    await pushedTicks(40);
    mocks.redis.current = { isReady: false };

    for (let i = 0; i < 4; i++) expect(await tick()).toBe(true);
  });

  it.each(['shadow', 'off'] as const)('reads every tick in %s', async (mode) => {
    config.federation.followedPollBackoff = mode;

    expect(await pushedTicks(6)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('counts only the activities that carry a post', async () => {
    vi.setSystemTime(now);
    await recordInboxDelivery('Like', actorUri);
    await recordInboxDelivery(['Delete'], actorUri);
    expect(await redis.get(`federation:push:actor:${actorUri}`)).toBeNull();

    await recordInboxDelivery(['Announce'], actorUri);
    expect(await redis.get(`federation:push:actor:${actorUri}`)).toBe('1');
  });
});
