import express from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { closePostgres, connectPostgres } from '../../../db/postgres';
import {
  clearFederationScope,
  federationScope,
  readFollows,
  seedActor,
} from '../../helpers/federationFixtures';

/**
 * A Bluesky follow made while the account could not be resolved records a row
 * nothing syncs (under the handle or the DID as typed). Repeating the follow once
 * resolution works must subscribe for real and leave no such row behind. The
 * route, `ensureTransportFollow`, the atproto connector and the rows are real; the
 * profile read and the post import are not.
 */

const scope = federationScope('atproto-follow-repair');
const USER = scope.localUserId;
const DID = 'did:plc:followrepair000000000000';
const HANDLE = 'repair.atproto-follow-repair.test';

const mocks = vi.hoisted(() => ({
  fetchProfile: vi.fn(),
  importAuthorFeed: vi.fn(),
  lookupOxyIdentities: vi.fn(),
}));

vi.mock('@oxy.so/core/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@oxy.so/core/server')>()),
  getRequiredOxyUserId: () => 'oxy-local-atproto-follow-repair',
}));
vi.mock('../../../connectors/atproto/profile.mapper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../connectors/atproto/profile.mapper')>()),
  fetchAndUpsertAtprotoProfile: mocks.fetchProfile,
}));
vi.mock('../../../connectors/atproto/post.mapper', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../connectors/atproto/post.mapper')>()),
  importAuthorFeed: mocks.importAuthorFeed,
}));
vi.mock('../../../connectors/index', async () => {
  const { atprotoConnector } = await import('../../../connectors/atproto/AtprotoConnector');
  return {
    connectorRegistry: {
      list: () => [atprotoConnector],
      connectorFor: () => atprotoConnector,
      resolve: vi.fn(async () => null),
    },
  };
});
vi.mock('../../../connectors/activitypub/constants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../connectors/activitypub/constants')>()),
  FEDERATION_ENABLED: true,
}));
vi.mock('../../../connectors/activitypub/ActivityPubConnector', () => ({
  activityPubConnector: {},
  isPermanentlyUnavailableOutboxReason: vi.fn(() => false),
}));
vi.mock('../../../connectors/oxyIdentity', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../connectors/oxyIdentity')>()),
  lookupOxyIdentities: mocks.lookupOxyIdentities,
}));
vi.mock('../../../middleware/rateLimiter', () => ({
  apiRateLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../../../services/posts/PostHydrationService', () => ({
  postHydrationService: { hydratePosts: vi.fn(async () => []) },
}));
vi.mock('../../../utils/oxyHelpers', () => ({
  createScopedOxyClient: vi.fn(),
  getServiceOxyClient: () => ({ users: { get: vi.fn(async () => ({ username: 'nate' })) } }),
}));
vi.mock('../../../services/federation/fediverseSharing', () => ({
  isFediverseSharingEnabled: vi.fn(async () => true),
}));

import connectorsRoutes from '../../../connectors/connectors.routes';
import { atprotoConnector } from '../../../connectors/atproto/AtprotoConnector';
import { ensureTransportFollow } from '../../../connectors/transportFollows';

const app = express();
app.use(express.json());
app.use('/federation', connectorsRoutes);

const follow = (actorUri: string) => request(app).post('/federation/follow').send({ actorUri });
const unfollow = (actorUri: string) => request(app).post('/federation/unfollow').send({ actorUri });
const rowUris = async () => (await readFollows(scope)).map((row) => row.remoteActorUri).sort();

/** The account cannot be read: no profile, nothing stored. */
function resolutionFails(): void {
  mocks.fetchProfile.mockResolvedValue(null);
}

/** The account resolves: its actor is stored under its DID, as the profile read stores it. */
function resolutionWorks(): void {
  let stored = false;
  mocks.fetchProfile.mockImplementation(async () => {
    if (!stored) {
      stored = true;
      await seedActor(scope, {
        uri: DID,
        protocol: 'atproto',
        username: 'repair',
        acct: HANDLE,
        oxyUserId: scope.user('remote'),
        inboxUrl: null,
        outboxUrl: null,
      });
    }
    return {
      network: 'atproto',
      externalId: DID,
      handle: HANDLE,
      oxyUserId: scope.user('remote'),
    };
  });
}

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

beforeEach(async () => {
  await clearFederationScope(scope, [DID]);
  vi.clearAllMocks();
  mocks.importAuthorFeed.mockResolvedValue({ posts: [] });
  mocks.lookupOxyIdentities.mockResolvedValue([]);
});

afterEach(async () => {
  await clearFederationScope(scope, [DID]);
});

describe('repeating a Bluesky follow that was recorded without its actor', () => {
  it.each([
    ['the handle again', HANDLE, HANDLE],
    ['the DID, after the handle', HANDLE, DID],
    ['an AT-URI again', `at://${HANDLE}`, `at://${HANDLE}`],
    ['the DID again', DID, DID],
  ])('subscribes for real when repeated by %s', async (_label, first, repeat) => {
    resolutionFails();
    await follow(first).expect(200);
    expect(await rowUris()).toEqual([first]);
    expect(mocks.importAuthorFeed).not.toHaveBeenCalled();

    resolutionWorks();
    const res = await follow(repeat).expect(200);

    expect(res.body).toEqual({ success: true, pending: false, actorUri: DID });
    expect(await rowUris()).toEqual([DID]);
    expect(mocks.importAuthorFeed).toHaveBeenCalledTimes(1);

    // Now it stands: no further read, row write or backfill.
    mocks.fetchProfile.mockClear();
    await follow(repeat).expect(200);
    expect(mocks.fetchProfile).not.toHaveBeenCalled();
    expect(mocks.importAuthorFeed).toHaveBeenCalledTimes(1);
  });

  it('leaves nothing behind on unfollow and follow', async () => {
    resolutionFails();
    await follow(HANDLE).expect(200);

    resolutionWorks();
    await unfollow(HANDLE).expect(200);
    expect(await rowUris()).toEqual([]);

    await follow(HANDLE).expect(200);
    expect(await rowUris()).toEqual([DID]);
    expect(mocks.importAuthorFeed).toHaveBeenCalledTimes(1);
  });

  it('rejects a durable follow until the actor is read, so a retry sends it', async () => {
    const follower = { oxyUserId: USER, username: 'nate' };
    const options = { connector: atprotoConnector, durable: true };

    resolutionFails();
    await expect(ensureTransportFollow(follower, DID, options)).rejects.toThrow(
      'without its actor',
    );
    await expect(ensureTransportFollow(follower, DID, options)).rejects.toThrow(
      'without its actor',
    );

    resolutionWorks();
    await expect(ensureTransportFollow(follower, DID, options)).resolves.toEqual({
      sent: true,
      actorUri: DID,
    });
    expect(await rowUris()).toEqual([DID]);
  });
});
