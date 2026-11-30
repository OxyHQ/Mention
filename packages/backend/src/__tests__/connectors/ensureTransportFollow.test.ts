import express from 'express';
import request from 'supertest';
import { and, eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { federatedFollows } from '../../db/schema/federation';
import { upsertOutboundPending } from '../../db/federation/followRepository';
import {
  clearFederationScope,
  federationScope,
  readFollows,
  seedActor,
  seedFollow,
} from '../helpers/federationFixtures';

/**
 * Repeating a follow of an external account sends no second Follow
 * (`ensureTransportFollow`), from `POST /federation/follow` and for the
 * account's other transports. The rows are real; the connector records what it
 * was asked to send and writes the pending row the delivery engine writes.
 */

const scope = federationScope('ensure-transport-follow');
const USER = scope.localUserId;
const HOUR_MS = 60 * 60 * 1000;

const mocks = vi.hoisted(() => ({
  deliver: vi.fn(),
  deliverDurably: vi.fn(),
  backfillOnFollow: vi.fn(),
  lookupOxyIdentities: vi.fn(),
}));

vi.mock('@oxy.so/core/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@oxy.so/core/server')>()),
  getRequiredOxyUserId: () => 'oxy-local-ensure-transport-follow',
}));
vi.mock('../../connectors/index', () => ({
  connectorRegistry: {
    list: () => [],
    connectorFor: () => ({
      id: 'activitypub',
      deliver: mocks.deliver,
      deliverDurably: mocks.deliverDurably,
    }),
    resolve: vi.fn(async () => null),
  },
}));
vi.mock('../../connectors/activitypub/constants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../connectors/activitypub/constants')>()),
  FEDERATION_ENABLED: true,
}));
vi.mock('../../connectors/activitypub/ActivityPubConnector', () => ({
  activityPubConnector: {},
  isPermanentlyUnavailableOutboxReason: vi.fn(() => false),
}));
vi.mock('../../connectors/instagram/InstagramGraphConnector', () => ({
  instagramGraphConnector: {
    id: 'instagram-graph',
    enabled: false,
    backfillOnFollow: mocks.backfillOnFollow,
  },
  isInstagramGraphEnabled: () => false,
}));
vi.mock('../../connectors/oxyIdentity', () => ({
  lookupOxyIdentities: mocks.lookupOxyIdentities,
  resolveOxyIdentity: vi.fn(),
}));
vi.mock('../../middleware/rateLimiter', () => ({
  apiRateLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../../services/posts/PostHydrationService', () => ({
  postHydrationService: { hydratePosts: vi.fn(async () => []) },
}));
vi.mock('../../utils/oxyHelpers', () => ({
  createScopedOxyClient: vi.fn(),
  getServiceOxyClient: () => ({ users: { get: vi.fn(async () => ({ username: 'nate' })) } }),
}));
vi.mock('../../services/federation/fediverseSharing', () => ({
  isFediverseSharingEnabled: vi.fn(async () => true),
}));

import connectorsRoutes from '../../connectors/connectors.routes';
import { ensureTransportFollow, syncOtherTransports } from '../../connectors/transportFollows';

const app = express();
app.use(express.json());
app.use('/federation', connectorsRoutes);

const follower = { oxyUserId: USER, username: 'nate' };
const uriOf = (name: string) => `${scope.origin}/users/${name}`;

type FollowStatus = 'pending' | 'accepted' | 'rejected';

async function seedOutbound(
  actorUri: string,
  status: FollowStatus,
  ageMs = 0,
  network: 'activitypub' | 'instagram-graph' = 'activitypub',
): Promise<void> {
  const at = new Date(Date.now() - ageMs);
  await seedFollow(scope, {
    network,
    remoteActorUri: actorUri,
    direction: 'outbound',
    status,
    activityId: 'https://mention.earth/ap/users/nate/follows/1',
    createdAt: at,
    updatedAt: at,
  });
}

async function statusOf(actorUri: string): Promise<string | undefined> {
  const [row] = await getDb()
    .select({ status: federatedFollows.status })
    .from(federatedFollows)
    .where(
      and(eq(federatedFollows.localUserId, USER), eq(federatedFollows.remoteActorUri, actorUri)),
    );
  return row?.status;
}

const follow = (actorUri: string) => request(app).post('/federation/follow').send({ actorUri });

const sentTargets = () => mocks.deliver.mock.calls.map(([event]) => event.targetActorUri);

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

beforeEach(async () => {
  await clearFederationScope(scope);
  vi.clearAllMocks();
  const send = async (event: { localOxyUserId: string; targetActorUri: string }) => {
    await upsertOutboundPending(event.localOxyUserId, event.targetActorUri, undefined);
  };
  mocks.deliver.mockImplementation(send);
  mocks.deliverDurably.mockImplementation(send);
  mocks.lookupOxyIdentities.mockResolvedValue([]);
});

afterEach(async () => {
  await clearFederationScope(scope);
});

describe('POST /federation/follow — repeating a follow', () => {
  it('leaves an accepted follow accepted: nothing sent, nothing backfilled', async () => {
    const { uri } = await seedActor(scope, { manuallyApprovesFollowers: true });
    await seedOutbound(uri, 'accepted', 48 * HOUR_MS);

    const res = await follow(uri).expect(200);

    expect(res.body).toEqual({ success: true, pending: false, actorUri: uri });
    expect(mocks.deliver).not.toHaveBeenCalled();
    expect(mocks.backfillOnFollow).not.toHaveBeenCalled();
    expect(await statusOf(uri)).toBe('accepted');
  });

  it('sends one Follow for two calls, and answers both the same', async () => {
    const { uri } = await seedActor(scope, { manuallyApprovesFollowers: true });
    const expected = { success: true, pending: true, actorUri: uri };

    expect((await follow(uri).expect(200)).body).toEqual(expected);
    expect((await follow(uri).expect(200)).body).toEqual(expected);

    expect(sentTargets()).toEqual([uri]);
    expect(mocks.backfillOnFollow).toHaveBeenCalledTimes(1);
  });

  it('sends again after a rejection', async () => {
    const { uri } = await seedActor(scope);
    await seedOutbound(uri, 'rejected');

    await follow(uri).expect(200);

    expect(sentTargets()).toEqual([uri]);
    expect(await statusOf(uri)).toBe('pending');
  });

  it.each([
    [23, 0],
    [25, 1],
  ])('sends a Follow pending for %i h again %i time(s)', async (hours, sent) => {
    const { uri } = await seedActor(scope);
    await seedOutbound(uri, 'pending', hours * HOUR_MS);

    await follow(uri).expect(200);
    // The resent row is fresh again, so a further repeat sends nothing.
    await follow(uri).expect(200);

    expect(mocks.deliver).toHaveBeenCalledTimes(sent);
  });

  it('sends a pending Follow again at once when its actor was never stored', async () => {
    const uri = uriOf('never-fetched');
    await seedOutbound(uri, 'pending');

    await follow(uri).expect(200);

    expect(sentTargets()).toEqual([uri]);
  });

  it('leaves an accepted ActivityPub follow alone even with no stored actor', async () => {
    const uri = uriOf('purged');
    await seedOutbound(uri, 'accepted');

    await follow(uri).expect(200);

    expect(mocks.deliver).not.toHaveBeenCalled();
  });

  it('recognises a follow repeated by handle, and answers the stored URI', async () => {
    const { uri } = await seedActor(scope, { username: 'bob' });
    await seedOutbound(uri, 'accepted');

    const res = await follow(`@Bob@${scope.domain}`).expect(200);

    expect(res.body).toEqual({ success: true, pending: false, actorUri: uri });
    expect(mocks.deliver).not.toHaveBeenCalled();
    expect(await readFollows(scope)).toHaveLength(1);
  });

  it('follows only the other transports that do not stand', async () => {
    const named = uriOf('named');
    const accepted = uriOf('accepted');
    const missing = uriOf('missing');
    const stale = uriOf('stale');
    await seedActor(scope, { username: 'stale', uri: stale });
    await seedOutbound(named, 'accepted');
    await seedOutbound(accepted, 'accepted');
    await seedOutbound(stale, 'pending', 25 * HOUR_MS);
    mocks.lookupOxyIdentities.mockResolvedValue([
      {
        externalIdentities: [named, accepted, stale, missing].map((actorUri) => ({
          actorUri,
          canonicalAcct: `person@${scope.domain}`,
        })),
      },
    ]);

    await follow(named).expect(200);

    // `missing` is last, so seeing it sent means the others were already passed.
    await vi.waitFor(() => expect(mocks.backfillOnFollow).toHaveBeenCalledWith(missing));
    expect(sentTargets()).toEqual([stale, missing]);
    expect(mocks.backfillOnFollow.mock.calls).toEqual([[stale], [missing]]);
    expect(await statusOf(accepted)).toBe('accepted');
  });
});

describe('ensureTransportFollow without an explicit trigger', () => {
  it.each([
    ['stale', 25 * HOUR_MS],
    ['never delivered', 0],
  ])('leaves a %s pending Follow alone', async (_label, age) => {
    const uri = uriOf('quiet');
    await seedOutbound(uri, 'pending', age);

    await expect(ensureTransportFollow(follower, uri)).resolves.toEqual({
      sent: false,
      actorUri: uri,
      status: 'pending',
    });
    expect(mocks.deliver).not.toHaveBeenCalled();
  });

  it('sends durably when asked to', async () => {
    const uri = uriOf('durable');

    await expect(ensureTransportFollow(follower, uri, { durable: true })).resolves.toEqual({
      sent: true,
      actorUri: uri,
    });
    expect(mocks.deliverDurably).toHaveBeenCalledTimes(1);
    expect(mocks.deliver).not.toHaveBeenCalled();
  });

  it.each([
    ['no stored actor', null],
    ['an actor with no Oxy account', ''],
    ['a stored actor', 'oxy-instagram-person'],
  ])('treats an Instagram subscription with %s accordingly', async (_label, oxyUserId) => {
    const uri = `instagram-graph:${scope.localUserId}`;
    await seedOutbound(uri, 'accepted', 0, 'instagram-graph');
    if (oxyUserId !== null) {
      await seedActor(scope, {
        uri,
        protocol: 'instagram-graph',
        oxyUserId: oxyUserId || null,
      });
    }

    const result = await ensureTransportFollow(follower, uri);

    expect(result.sent).toBe(!oxyUserId);
    expect(mocks.deliver).toHaveBeenCalledTimes(oxyUserId ? 0 : 1);
  });

  it('counts only the transports it sent', async () => {
    const named = uriOf('named');
    const accepted = uriOf('accepted');
    await seedOutbound(accepted, 'accepted');
    mocks.lookupOxyIdentities.mockResolvedValue([
      {
        externalIdentities: [named, accepted].map((actorUri) => ({
          actorUri,
          canonicalAcct: `person@${scope.domain}`,
        })),
      },
    ]);

    await expect(syncOtherTransports(follower, named, 'follow')).resolves.toBe(0);
    expect(mocks.deliver).not.toHaveBeenCalled();
  });
});
