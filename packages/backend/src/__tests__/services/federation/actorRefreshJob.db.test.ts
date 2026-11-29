/**
 * The stale-profile refresh against real actor rows: an account that cannot be
 * read stops taking a place in every batch, waits longer after each failure, and
 * a Bluesky account is refreshed through its own protocol.
 *
 * The follow lists are narrowed to this suite's accounts, which take the batch
 * ahead of any other file's rows (followed first, longest-waiting first).
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MtnConfig } from '@mention/shared-types';

const mocks = vi.hoisted(() => ({
  fetchRemoteActor: vi.fn(),
  fetchProfile: vi.fn(),
  redis: { current: undefined as unknown },
  atproto: { enabled: true },
}));

vi.mock('../../../utils/redis', () => ({
  getRedisClient: () => mocks.redis.current,
  closeRedisConnection: vi.fn(),
  reportRedisConnectionFailure: vi.fn(),
}));

vi.mock('../../../connectors/activitypub/ActivityPubConnector', () => ({
  activityPubConnector: { fetchRemoteActor: mocks.fetchRemoteActor },
  isPermanentlyUnavailableOutboxReason: () => false,
}));

vi.mock('../../../connectors/atproto/AtprotoConnector', () => ({
  atprotoConnector: {
    get enabled() {
      return mocks.atproto.enabled;
    },
    fetchProfile: mocks.fetchProfile,
  },
}));

vi.mock('../../../db/federation/followRepository', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../db/federation/followRepository')>();
  return {
    ...actual,
    distinctRemoteActorUris: async (filter: Parameters<typeof actual.distinctRemoteActorUris>[0]) =>
      (await actual.distinctRemoteActorUris(filter)).filter((uri) => uri.includes('actorrefresh')),
  };
});

import { closePostgres, connectPostgres } from '../../../db/postgres';
import {
  actorsAwaitingRetry,
  recordActorRefreshAttempt,
} from '../../../services/federation/actorRefreshBackoff';
import { federationJobScheduler } from '../../../services/federation/FederationJobScheduler';
import { createMemoryRedis } from '../../helpers/memoryRedis';
import {
  clearFederationScope,
  federationScope,
  seedActor,
  seedFollow,
} from '../../helpers/federationFixtures';

const scope = federationScope('actorrefresh');
const BLUESKY = 'did:plc:actorrefreshbluesky00000';
const redis = createMemoryRedis();
const BATCH = 50;

async function followedActor(
  username: string,
  lastFetchedAt: string,
  options: Parameters<typeof seedActor>[1] = {},
): Promise<string> {
  const actor = await seedActor(scope, {
    username,
    oxyUserId: scope.user(username),
    lastFetchedAt: new Date(lastFetchedAt),
    ...options,
  });
  await seedFollow(scope, { remoteActorUri: actor.uri, direction: 'outbound' });
  return actor.uri;
}

/** The URIs of this suite's accounts a run asked the ActivityPub connector for. */
function attempted(): string[] {
  return mocks.fetchRemoteActor.mock.calls
    .map(([uri]) => String(uri))
    .filter((uri) => uri.startsWith(scope.origin));
}

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(async () => {
  vi.clearAllMocks();
  redis.clear();
  mocks.redis.current = redis;
  mocks.atproto.enabled = true;
  await clearFederationScope(scope, [BLUESKY]);
  mocks.fetchRemoteActor.mockImplementation(async (uri: string) =>
    uri.includes('/users/alive') ? { uri } : null,
  );
  mocks.fetchProfile.mockResolvedValue({ oxyUserId: 'oxy-bluesky' });
});

afterAll(async () => {
  await clearFederationScope(scope, [BLUESKY]);
  await closePostgres();
});

describe('refreshStaleActors', () => {
  it('does not let accounts that cannot be read fill every batch', async () => {
    // A whole batch of dead accounts, all waiting longer than the live one.
    for (let i = 0; i < BATCH; i++) await followedActor(`dead${i}`, '1990-01-01T00:00:00Z');
    const alive = await followedActor('alive', '1991-01-01T00:00:00Z');

    await federationJobScheduler.refreshStaleActors();
    expect(attempted()).toHaveLength(BATCH);
    expect(attempted()).not.toContain(alive);

    mocks.fetchRemoteActor.mockClear();
    await federationJobScheduler.refreshStaleActors();
    expect(attempted()).toEqual([alive]);
  });

  it('reads a Bluesky account through the Bluesky connector', async () => {
    await followedActor('bluesky', '1990-01-01T00:00:00Z', {
      protocol: 'atproto',
      uri: BLUESKY,
      acct: 'actorrefresh.bsky.social',
      inboxUrl: null,
      outboxUrl: null,
    });

    await federationJobScheduler.refreshStaleActors();

    expect(mocks.fetchProfile).toHaveBeenCalledWith(BLUESKY);
    expect(mocks.fetchRemoteActor.mock.calls.map(([uri]) => uri)).not.toContain(BLUESKY);
  });

  it('neither reads nor gives a place to Bluesky accounts while the connector is off', async () => {
    mocks.atproto.enabled = false;
    await followedActor('bluesky', '1990-01-01T00:00:00Z', {
      protocol: 'atproto',
      uri: BLUESKY,
      acct: 'actorrefresh.bsky.social',
      inboxUrl: null,
      outboxUrl: null,
    });

    await federationJobScheduler.refreshStaleActors();

    expect(mocks.fetchProfile).not.toHaveBeenCalled();
    expect(mocks.fetchRemoteActor.mock.calls.map(([uri]) => uri)).not.toContain(BLUESKY);
    expect(await actorsAwaitingRetry()).not.toContain(BLUESKY);
  });

  it('counts a document stored under another URI as a failed attempt', async () => {
    const moved = await followedActor('alive-elsewhere', '1990-01-01T00:00:00Z');
    mocks.fetchRemoteActor.mockImplementation(async () => ({ uri: `${moved}-canonical` }));

    await federationJobScheduler.refreshStaleActors();

    expect(await actorsAwaitingRetry()).toContain(moved);
  });
});

describe('actor refresh backoff', () => {
  const uri = 'https://actorrefresh.test/users/gone';
  const { failureBackoffBaseMs: base, failureBackoffMaxMs: max } =
    MtnConfig.federation.actorRefresh;

  it('doubles the wait per failure in a row, up to the ceiling, and forgets on success', async () => {
    const start = Date.now();
    await recordActorRefreshAttempt(uri, false, start);
    expect(await actorsAwaitingRetry(start + base - 1)).toEqual([uri]);
    expect(await actorsAwaitingRetry(start + base + 1)).toEqual([]);

    await recordActorRefreshAttempt(uri, false, start);
    expect(await actorsAwaitingRetry(start + 2 * base - 1)).toEqual([uri]);

    for (let i = 0; i < 20; i++) await recordActorRefreshAttempt(uri, false, start);
    expect(await actorsAwaitingRetry(start + max - 1)).toEqual([uri]);
    expect(await actorsAwaitingRetry(start + max + 1)).toEqual([]);

    await recordActorRefreshAttempt(uri, false, start);
    await recordActorRefreshAttempt(uri, true, start);
    expect(await actorsAwaitingRetry(start)).toEqual([]);
    await recordActorRefreshAttempt(uri, false, start);
    expect(await actorsAwaitingRetry(start + base + 1)).toEqual([]);
  });

  it('leaves everyone eligible without Redis', async () => {
    mocks.redis.current = { isReady: false };
    await recordActorRefreshAttempt(uri, false);
    expect(await actorsAwaitingRetry()).toEqual([]);
  });
});
