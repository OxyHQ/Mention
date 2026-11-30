import express from 'express';
import request from 'supertest';
import { and, eq, inArray, like } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { config } from '../../../config';
import { closePostgres, connectPostgres, getDb } from '../../../db/postgres';
import { accountErasures, oxyAccountEventCursors } from '../../../db/schema/accountErasures';
import { federatedFollows } from '../../../db/schema/federation';
import { upsertOutboundPending } from '../../../db/federation/followRepository';
import {
  clearFederationScope,
  federationScope,
  readFollows,
  seedActor,
  seedFollow,
} from '../../helpers/federationFixtures';
import { cursorAt, FakeFollowFeed } from '../../helpers/fakeFollowFeed';

/**
 * The follow sync (Oxy ADR 0069): Mention's transport follows converge to what
 * Oxy answers for a pair now. The job, the convergence, the connector, the
 * delivery engine and policy, the cursors and the rows are real; Oxy, the two
 * delivery queues, the inbox safety check and remote actor fetches are not.
 */

const scope = federationScope('follow-sync');
const USER = scope.localUserId;
const HOUR_MS = 60 * 60 * 1000;
/** Older than the feed's settle window. */
const SETTLED_MS = 5 * 60 * 1000;
const FOLLOW_ACTIVITY = 'https://mention.earth/ap/users/nate/follows/1';

const mocks = vi.hoisted(() => ({
  enqueueDelivery: vi.fn(),
  insertDelivery: vi.fn(),
  enqueueFollowSyncRetry: vi.fn(),
  oxy: { current: undefined as unknown },
}));

vi.mock('@oxy.so/core/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@oxy.so/core/server')>()),
  assertSafePublicUrl: vi.fn(async () => ({ ok: true })),
  getRequiredOxyUserId: () => 'oxy-local-follow-sync',
}));
vi.mock('../../../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => mocks.oxy.current,
  createScopedOxyClient: vi.fn(),
  // A person's own session, as the real one answers.
  callerOxyUser: (req: { accessToken?: string; mcp?: unknown }) =>
    req.accessToken && !req.mcp ? {} : undefined,
}));
vi.mock('../../../queue/producers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../queue/producers')>()),
  enqueueDelivery: mocks.enqueueDelivery,
  enqueueFollowSyncRetry: mocks.enqueueFollowSyncRetry,
}));
vi.mock('../../../db/federation/deliveryQueueRepository', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../db/federation/deliveryQueueRepository')>()),
  insertDelivery: mocks.insertDelivery,
}));
vi.mock('../../../connectors/activitypub/constants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../connectors/activitypub/constants')>()),
  FEDERATION_ENABLED: true,
  isBlockedDomain: (domain: string) => domain === 'blocked.follow-sync.test',
}));
vi.mock('../../../middleware/rateLimiter', () => ({
  apiRateLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../../../services/posts/PostHydrationService', () => ({
  postHydrationService: { hydratePosts: vi.fn(async () => []) },
}));

import { actorService } from '../../../connectors/activitypub/actor.service';
import connectorsRoutes from '../../../connectors/connectors.routes';
import { followCursorTime } from '../../../services/federation/followSync/feed';
import { logger } from '../../../utils/logger';
import {
  convergeFollowPair,
  FOLLOW_CONVERGE_MAX_REPEATS,
} from '../../../services/federation/followSync/converge';
import {
  FOLLOW_CHANGES_FEED,
  FOLLOW_CHANGES_SHADOW_FEED,
  FOLLOW_CHANGES_WATERMARK,
  FOLLOW_SYNC_MAX_REMOVALS_PER_TICK,
  FollowSyncJob,
} from '../../../services/federation/followSync/FollowSyncJob';

const oxy = new FakeFollowFeed();
mocks.oxy.current = oxy.client;

const TARGET = scope.user('target');
const pair = { followerId: USER, targetId: TARGET };
const uriOf = (name: string) => `${scope.origin}/users/${name}`;

/** Every activity handed to the delivery queue. */
const queued = () =>
  mocks.enqueueDelivery.mock.calls.map(
    ([job]) => job.activityJson as { id: string; type: string; object: unknown },
  );
const queuedTypes = () => queued().map((activity) => activity.type);
const followedObjects = () =>
  queued()
    .filter((activity) => activity.type === 'Follow')
    .map((activity) => activity.object);

async function remoteActor(name: string, options: Parameters<typeof seedActor>[1] = {}) {
  return seedActor(scope, { username: name, oxyUserId: TARGET, ...options });
}

async function outbound(
  remoteActorUri: string,
  options: Partial<Parameters<typeof seedFollow>[1]> = {},
): Promise<string> {
  return seedFollow(scope, {
    remoteActorUri,
    direction: 'outbound',
    status: 'accepted',
    activityId: FOLLOW_ACTIVITY,
    ...options,
  });
}

const rows = async () =>
  (await readFollows(scope))
    .map(({ remoteActorUri, status, direction }) => ({ remoteActorUri, status, direction }))
    .sort((a, b) => a.remoteActorUri.localeCompare(b.remoteActorUri));

const cursor = async (feed: string): Promise<string | undefined> => {
  const [row] = await getDb()
    .select({ cursor: oxyAccountEventCursors.cursor })
    .from(oxyAccountEventCursors)
    .where(eq(oxyAccountEventCursors.id, feed));
  return row?.cursor;
};

const setCursor = async (feed: string, value: string): Promise<void> => {
  await getDb()
    .insert(oxyAccountEventCursors)
    .values({ id: feed, cursor: value })
    .onConflictDoUpdate({ target: oxyAccountEventCursors.id, set: { cursor: value } });
};

/** A cursor older than every change the tests write. */
const longAgo = () => cursorAt(Date.now() - 24 * HOUR_MS);

const enforcing = () => new FollowSyncJob(() => 'enforce');
const shadowing = () => new FollowSyncJob(() => 'shadow');

async function clearAll(): Promise<void> {
  await clearFederationScope(scope);
  await getDb().delete(accountErasures).where(like(accountErasures.oxyUserId, '%follow-sync%'));
  await getDb()
    .delete(oxyAccountEventCursors)
    .where(
      inArray(oxyAccountEventCursors.id, [
        FOLLOW_CHANGES_FEED,
        FOLLOW_CHANGES_SHADOW_FEED,
        FOLLOW_CHANGES_WATERMARK,
      ]),
    );
}

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

beforeEach(async () => {
  await clearAll();
  vi.clearAllMocks();
  oxy.reset();
  mocks.enqueueDelivery.mockResolvedValue(true);
  mocks.insertDelivery.mockResolvedValue(undefined);
  mocks.enqueueFollowSyncRetry.mockResolvedValue(true);
  vi.spyOn(actorService, 'fetchRemoteActor').mockResolvedValue(null);
  config.federation.followSync = 'off';
});

afterEach(async () => {
  await clearAll();
});

describe('an unfollow made in Oxy', () => {
  it('deletes the accepted row and queues one Undo, however often the feed answers it', async () => {
    const { uri, inboxUrl } = await remoteActor('remote');
    await outbound(uri);
    await setCursor(FOLLOW_CHANGES_FEED, longAgo());
    oxy.set(USER, TARGET, { following: false, actors: [uri] });
    oxy.change(USER, TARGET, { type: 'follow.removed' });
    const job = enforcing();

    await job.runOnce();

    expect(await rows()).toEqual([]);
    expect(mocks.enqueueDelivery).toHaveBeenCalledTimes(1);
    expect(mocks.enqueueDelivery).toHaveBeenCalledWith(
      expect.objectContaining({
        targetInbox: inboxUrl,
        senderOxyUserId: USER,
        activityJson: expect.objectContaining({
          type: 'Undo',
          object: expect.objectContaining({ id: FOLLOW_ACTIVITY, type: 'Follow', object: uri }),
        }),
      }),
    );

    // The last minute is read again, and a new leader remembers nothing.
    await job.runOnce();
    await enforcing().runOnce();
    expect(mocks.enqueueDelivery).toHaveBeenCalledTimes(1);
  });

  it('is applied from the state, not from what the change says', async () => {
    const { uri } = await remoteActor('remote');
    await outbound(uri);
    await setCursor(FOLLOW_CHANGES_FEED, longAgo());
    oxy.set(USER, TARGET, { following: true, actors: [uri] });
    oxy.change(USER, TARGET, { type: 'follow.removed' });

    await enforcing().runOnce();

    expect(mocks.enqueueDelivery).not.toHaveBeenCalled();
    expect(await rows()).toMatchObject([{ remoteActorUri: uri, status: 'accepted' }]);
  });
});

describe('a pair Oxy says is followed', () => {
  it('sends one Follow and records it pending', async () => {
    const { uri } = await remoteActor('remote');
    oxy.set(USER, TARGET, { following: true, actors: [uri] });

    await convergeFollowPair(pair);
    await convergeFollowPair(pair);

    expect(queuedTypes()).toEqual(['Follow']);
    expect(await rows()).toMatchObject([{ remoteActorUri: uri, status: 'pending' }]);
  });

  it.each([
    ['an accepted row', 'accepted', 25 * HOUR_MS, []],
    ['a fresh pending row', 'pending', HOUR_MS, []],
    ['a pending row older than a day', 'pending', 25 * HOUR_MS, ['Follow']],
    ['a rejected row', 'rejected', HOUR_MS, ['Follow']],
  ] as const)('with %s sends %s', async (_label, status, age, sent) => {
    const { uri } = await remoteActor('remote');
    const at = new Date(Date.now() - age);
    await outbound(uri, { status, createdAt: at, updatedAt: at });
    oxy.set(USER, TARGET, { following: true, actors: [uri] });

    await convergeFollowPair(pair);

    expect(queuedTypes()).toEqual(sent);
  });

  it('follows every transport of the primary account, and no other account of the group', async () => {
    const primary = await remoteActor('primary');
    const mirror = await remoteActor('mirror');
    const elsewhere = await remoteActor('elsewhere');
    oxy.set(USER, TARGET, {
      following: true,
      primaryActorUri: primary.uri,
      actors: [
        { actorUri: mirror.uri, canonicalAcct: 'a@x.test', protocol: 'activitypub' },
        { actorUri: primary.uri, canonicalAcct: 'a@x.test', protocol: 'activitypub' },
        { actorUri: elsewhere.uri, canonicalAcct: 'a@other.test', protocol: 'activitypub' },
      ],
    });

    await convergeFollowPair(pair);

    expect(followedObjects().sort()).toEqual([mirror.uri, primary.uri].sort());
  });

  it('sends the transport that is missing beside one that stands', async () => {
    const primary = await remoteActor('primary');
    const mirror = await remoteActor('mirror');
    await outbound(primary.uri);
    oxy.set(USER, TARGET, { following: true, actors: [primary.uri, mirror.uri] });

    await convergeFollowPair(pair);

    expect(followedObjects()).toEqual([mirror.uri]);
  });

  it.each([
    ['blocked', { blocked: true }, undefined],
    ['a follower Oxy has archived', { followerStatus: 'archived' }, undefined],
    ['a follower Oxy does not hold', { followerStatus: 'missing' }, undefined],
    ['no follower status', { followerStatus: null }, undefined],
    ['a federated follower', { federated: true }, undefined],
    ['a target that is gone', { targetStatus: 'archived' }, undefined],
    ['a moved target', { kind: 'moved' }, undefined],
    ['a local target', { kind: 'local' }, undefined],
    ['no actor to follow', { primaryActorUri: null }, undefined],
    ['sharing turned off', {}, { fediverseSharing: false }],
    ['federation refused by policy', {}, { mayFederate: false }],
  ] as const)('sends nothing with %s', async (_label, state, account) => {
    const { uri } = await remoteActor('remote');
    if (account) oxy.accounts.set(USER, account);
    oxy.set(USER, TARGET, { following: true, actors: [uri], ...state });

    await convergeFollowPair(pair);

    expect(mocks.enqueueDelivery).not.toHaveBeenCalled();
    expect(await rows()).toEqual([]);
  });

  it('sends nothing for an account whose erasure is recorded', async () => {
    const { uri } = await remoteActor('remote');
    await getDb().insert(accountErasures).values({
      oxyUserId: USER,
      eventId: 'operator:follow-sync',
      source: 'operator',
      reason: 'test',
    });
    oxy.set(USER, TARGET, { following: true, actors: [uri] });

    await convergeFollowPair(pair);

    expect(mocks.enqueueDelivery).not.toHaveBeenCalled();
  });

  it('sends nothing to a blocked domain', async () => {
    const uri = 'https://blocked.follow-sync.test/users/remote';
    oxy.set(USER, TARGET, { following: true, actors: [uri] });

    await convergeFollowPair(pair);

    expect(mocks.enqueueDelivery).not.toHaveBeenCalled();
    expect(await rows()).toEqual([]);
  });

  it('sends nothing for a protocol no enabled connector owns', async () => {
    oxy.set(USER, TARGET, { following: true, actors: ['instagram-graph:123456'] });

    await convergeFollowPair(pair);

    expect(mocks.enqueueDelivery).not.toHaveBeenCalled();
    expect(await rows()).toEqual([]);
  });

  it('fails the pair with no row when no queue takes the Follow, and a retry sends it', async () => {
    const { uri } = await remoteActor('remote');
    oxy.set(USER, TARGET, { following: true, actors: [uri] });
    mocks.enqueueDelivery.mockResolvedValueOnce(false);
    mocks.insertDelivery.mockRejectedValueOnce(new Error('table unavailable'));

    await expect(convergeFollowPair(pair)).rejects.toThrow('table unavailable');
    expect(await rows()).toEqual([]);

    await convergeFollowPair(pair);
    expect(await rows()).toMatchObject([{ remoteActorUri: uri, status: 'pending' }]);
  });

  it('fails the pair when Oxy cannot answer for the follower', async () => {
    const { uri } = await remoteActor('remote');
    oxy.set(USER, TARGET, { following: true, actors: [uri] });
    oxy.failing = (path) => (path.startsWith('GET /users/') ? new Error('Oxy is down') : undefined);

    await expect(convergeFollowPair(pair)).rejects.toThrow('Oxy is down');
    expect(mocks.enqueueDelivery).not.toHaveBeenCalled();
  });
});

describe('a pair Oxy says is not followed', () => {
  it.each(['remote', 'moved', 'local'] as const)(
    'undoes what is held for a %s target, by actor and by linked account',
    async (kind) => {
      const listed = await remoteActor('listed', { oxyUserId: null });
      const linked = await remoteActor('linked');
      const other = await remoteActor('other', { oxyUserId: scope.user('someone-else') });
      await outbound(listed.uri);
      await outbound(linked.uri, { status: 'rejected' });
      await outbound(other.uri);
      await seedFollow(scope, { remoteActorUri: listed.uri, direction: 'inbound' });
      await outbound(linked.uri, { localUserId: scope.user('another-follower') });
      oxy.set(USER, TARGET, { kind, actors: [listed.uri] });

      await convergeFollowPair(pair);

      expect(queuedTypes()).toEqual(['Undo', 'Undo']);
      expect(
        (await readFollows(scope))
          .map((row) => `${row.localUserId} ${row.direction} ${row.remoteActorUri}`)
          .sort(),
      ).toEqual(
        [
          `${USER} inbound ${listed.uri}`,
          `${USER} outbound ${other.uri}`,
          `${scope.user('another-follower')} outbound ${linked.uri}`,
        ].sort(),
      );
    },
  );

  it('gives every Undo its own activity id', async () => {
    const first = await remoteActor('first');
    const second = await remoteActor('second');
    await outbound(first.uri);
    await outbound(second.uri);
    oxy.set(USER, TARGET, { actors: [first.uri, second.uri] });

    await convergeFollowPair(pair);
    await outbound(first.uri);
    await convergeFollowPair(pair);

    expect(new Set(queued().map((activity) => activity.id)).size).toBe(3);
  });

  it('undoes what is held for a deleted target, matched on the stored account', async () => {
    const { uri } = await remoteActor('deleted');
    await outbound(uri);
    // Oxy names no actor, and answers nothing else about the pair.
    oxy.set(USER, TARGET, { kind: 'deleted', followerStatus: null, targetStatus: null });

    await convergeFollowPair(pair);

    expect(queuedTypes()).toEqual(['Undo']);
    expect(await rows()).toEqual([]);
  });

  it('does nothing for a federated follower', async () => {
    const { uri } = await remoteActor('remote');
    await outbound(uri);
    oxy.set(USER, TARGET, { federated: true, actors: [uri] });

    await convergeFollowPair(pair);

    expect(mocks.enqueueDelivery).not.toHaveBeenCalled();
    expect(await rows()).toHaveLength(1);
  });

  it('removes the row and sends nothing with sharing off', async () => {
    const { uri } = await remoteActor('remote');
    await outbound(uri);
    oxy.accounts.set(USER, { fediverseSharing: false });
    oxy.set(USER, TARGET, { actors: [uri] });

    await convergeFollowPair(pair);

    expect(mocks.enqueueDelivery).not.toHaveBeenCalled();
    expect(await rows()).toEqual([]);
  });

  it.each(['atproto', 'instagram-graph'] as const)(
    'removes a %s subscription, which was never sent',
    async (network) => {
      const uri = `${scope.origin}/${network}`;
      await outbound(uri, { network, activityId: null });
      oxy.set(USER, TARGET, { actors: [uri] });

      await convergeFollowPair(pair);

      expect(mocks.enqueueDelivery).not.toHaveBeenCalled();
      expect(await rows()).toEqual([]);
    },
  );

  it.each([
    ['no Follow id', async () => (await remoteActor('remote')).uri, null],
    [
      'an actor with no inbox that cannot be fetched',
      async () => (await remoteActor('remote', { inboxUrl: null })).uri,
      FOLLOW_ACTIVITY,
    ],
    ['an actor that is not stored', async () => uriOf('unknown'), FOLLOW_ACTIVITY],
    [
      'a blocked domain',
      async () => 'https://blocked.follow-sync.test/users/gone',
      FOLLOW_ACTIVITY,
    ],
  ])('removes a row with %s instead of retrying it', async (_label, actor, activityId) => {
    const uri = await actor();
    await outbound(uri, { activityId });
    oxy.set(USER, TARGET, { actors: [uri] });

    await convergeFollowPair(pair);

    expect(mocks.enqueueDelivery).not.toHaveBeenCalled();
    expect(
      await getDb().select().from(federatedFollows).where(eq(federatedFollows.localUserId, USER)),
    ).toEqual([]);
  });

  it('fetches an actor that is not stored, and sends the Undo to what it finds', async () => {
    const uri = uriOf('fetched');
    await outbound(uri);
    vi.mocked(actorService.fetchRemoteActor).mockImplementation(() =>
      seedActor(scope, { username: 'fetched', uri }),
    );
    oxy.set(USER, TARGET, { actors: [uri] });

    await convergeFollowPair(pair);

    expect(queuedTypes()).toEqual(['Undo']);
    expect(await rows()).toEqual([]);
  });

  it('keeps the row and fails the pair when no queue takes the Undo', async () => {
    const { uri } = await remoteActor('remote');
    await outbound(uri);
    oxy.set(USER, TARGET, { actors: [uri] });
    mocks.enqueueDelivery.mockResolvedValueOnce(false);
    mocks.insertDelivery.mockRejectedValueOnce(new Error('table unavailable'));

    await expect(convergeFollowPair(pair)).rejects.toThrow('table unavailable');
    expect(await rows()).toHaveLength(1);
  });

  it.each([
    [
      'an erased follower, whose erasure removes them',
      () =>
        getDb().insert(accountErasures).values({
          oxyUserId: USER,
          eventId: 'operator:follow-sync',
          source: 'operator',
          reason: 'test',
        }),
    ],
    [
      'a follower Oxy no longer answers, who cannot sign an Undo',
      async () => {
        oxy.failing = (path) =>
          path.startsWith('GET /users/')
            ? Object.assign(new Error('Not found'), { status: 404 })
            : undefined;
      },
    ],
  ])('leaves the rows of %s', async (_label, arrange) => {
    const { uri } = await remoteActor('remote');
    await outbound(uri);
    await arrange();
    oxy.set(USER, TARGET, { actors: [uri] });

    await convergeFollowPair(pair);

    expect(mocks.enqueueDelivery).not.toHaveBeenCalled();
    expect(await rows()).toHaveLength(1);
  });
});

describe('a pair that changes while it is applied', () => {
  it('follows again when a follow made during the Undo was removed with it', async () => {
    const { uri } = await remoteActor('remote');
    await outbound(uri);
    oxy.set(USER, TARGET, { actors: [uri] });
    mocks.enqueueDelivery.mockImplementationOnce(async () => {
      // Followed again before the Undo's row goes: Oxy and the row say so.
      await upsertOutboundPending(USER, uri, FOLLOW_ACTIVITY);
      oxy.set(USER, TARGET, { following: true, actors: [uri] });
      return true;
    });

    await convergeFollowPair(pair);

    expect(queuedTypes()).toEqual(['Undo', 'Follow']);
    expect(await rows()).toMatchObject([{ remoteActorUri: uri, status: 'pending' }]);
  });

  it(`gives up after ${FOLLOW_CONVERGE_MAX_REPEATS} repeats of a state that keeps changing`, async () => {
    const { uri } = await remoteActor('remote');
    await outbound(uri);
    oxy.set(USER, TARGET, { actors: [uri] });
    oxy.beforeStates = (reads) => {
      oxy.set(USER, TARGET, { following: reads % 2 === 1, actors: [uri] });
    };

    await expect(convergeFollowPair(pair)).rejects.toThrow('kept changing');
    expect(oxy.stateReads).toBe(FOLLOW_CONVERGE_MAX_REPEATS + 2);
    expect(queuedTypes()).toEqual(['Undo', 'Follow', 'Undo', 'Follow']);
  });

  it('sends one Undo for a row two pairs of a tick both match', async () => {
    const other = scope.user('other-target');
    const { uri } = await remoteActor('remote');
    await outbound(uri);
    await setCursor(FOLLOW_CHANGES_FEED, longAgo());
    oxy.set(USER, TARGET, { actors: [uri], userIds: [TARGET, other] });
    oxy.set(USER, other, { actors: [uri], userIds: [TARGET, other] });
    oxy.change(USER, TARGET);
    oxy.change(USER, other);

    const summary = await enforcing().runOnce();

    expect(queuedTypes()).toEqual(['Undo']);
    expect(summary).toMatchObject({ pairs: 2, removals: 1, undos: 1 });
  });
});

describe('the job switched off', () => {
  it('reads nothing and moves no cursor', async () => {
    await setCursor(FOLLOW_CHANGES_FEED, 'held');
    const job = new FollowSyncJob(() => 'off');

    job.start();
    await expect(job.runOnce()).resolves.toBeNull();
    job.stop();

    expect(oxy.requests).toEqual([]);
    expect(await cursor(FOLLOW_CHANGES_FEED)).toBe('held');
  });
});

describe('shadow mode', () => {
  it('starts at the head of the feed', async () => {
    oxy.change(USER, TARGET, { ageMs: SETTLED_MS });
    const before = cursorAt(Date.now() - 61_000);

    await shadowing().runOnce();

    expect(oxy.requests).toEqual(['GET /federation/follow-changes?after=head&limit=200']);
    expect(String(await cursor(FOLLOW_CHANGES_SHADOW_FEED)) > before).toBe(true);
  });

  it('decides each settled change once, writes no follow and sends nothing', async () => {
    const followed = await remoteActor('followed');
    const gone = scope.user('gone-target');
    const unfollowed = await remoteActor('unfollowed', { oxyUserId: gone });
    await outbound(unfollowed.uri);
    await setCursor(FOLLOW_CHANGES_SHADOW_FEED, longAgo());
    await setCursor(FOLLOW_CHANGES_FEED, 'held');
    oxy.set(USER, TARGET, { following: true, actors: [followed.uri] });
    oxy.set(USER, gone, { actors: [unfollowed.uri] });
    oxy.set(USER, scope.user('blocked-target'), { following: true, blocked: true });
    oxy.change(USER, TARGET, { type: 'follow.created', ageMs: SETTLED_MS });
    oxy.change(USER, gone, { ageMs: SETTLED_MS });
    oxy.change(USER, scope.user('blocked-target'), { ageMs: SETTLED_MS, cause: 'migration' });
    // Not settled yet: decided by a later tick.
    oxy.change(USER, scope.user('recent-target'));
    const job = shadowing();

    const summary = await job.runOnce();

    expect(summary).toMatchObject({
      mode: 'shadow',
      changes: 3,
      pairs: 3,
      decisions: { would_follow: 1, would_unfollow: 1, 'skip:blocked': 1 },
      causes: { user_action: 2, migration: 1 },
      follows: 1,
      removals: 1,
      undos: 1,
      feedErrors: 0,
      pairErrors: 0,
    });
    expect(summary?.maxLagMs).toBeGreaterThanOrEqual(SETTLED_MS);
    expect(logger.info).toHaveBeenCalledWith('[FollowSync] tick', summary);
    // The counts are what the line is for: the real logger must not redact them.
    const { sanitizeLogValue } =
      await vi.importActual<typeof import('../../../utils/logger')>('../../../utils/logger');
    expect(sanitizeLogValue(summary)).toEqual(summary);
    expect(mocks.enqueueDelivery).not.toHaveBeenCalled();
    expect(actorService.fetchRemoteActor).not.toHaveBeenCalled();
    expect(await rows()).toMatchObject([{ remoteActorUri: unfollowed.uri, status: 'accepted' }]);
    expect(await cursor(FOLLOW_CHANGES_FEED)).toBe('held');

    await expect(job.runOnce()).resolves.toMatchObject({ changes: 0 });
    // One line each tick, an idle one included.
    expect(
      vi.mocked(logger.info).mock.calls.filter(([message]) => message === '[FollowSync] tick'),
    ).toHaveLength(2);
  });

  it('counts a feed that cannot be read and holds its cursor', async () => {
    const stored = longAgo();
    await setCursor(FOLLOW_CHANGES_SHADOW_FEED, stored);
    oxy.failing = () => new Error('Oxy is down');

    await expect(shadowing().runOnce()).resolves.toMatchObject({ feedErrors: 1 });

    expect(await cursor(FOLLOW_CHANGES_SHADOW_FEED)).toBe(stored);
  });
});

describe('the enforce cursor', () => {
  it('starts at the shadow cursor and records it as the watermark', async () => {
    const { uri } = await remoteActor('remote');
    oxy.change(USER, TARGET, { ageMs: 2 * HOUR_MS });
    const shadow = cursorAt(Date.now() - HOUR_MS);
    await setCursor(FOLLOW_CHANGES_SHADOW_FEED, shadow);
    oxy.set(USER, TARGET, { following: true, actors: [uri] });
    // Older than W: counted by the report, never applied.
    oxy.change(USER, scope.user('before-w'), { ageMs: 2 * HOUR_MS });
    oxy.change(USER, TARGET, { ageMs: SETTLED_MS });

    const summary = await enforcing().runOnce();

    expect(summary).toMatchObject({ pairs: 1 });
    expect(await cursor(FOLLOW_CHANGES_WATERMARK)).toBe(shadow);
    expect(await cursor(FOLLOW_CHANGES_SHADOW_FEED)).toBe(shadow);
    expect(String(await cursor(FOLLOW_CHANGES_FEED)) > shadow).toBe(true);
    const logged = {
      watermarkAt: followCursorTime(shadow).toISOString(),
      from: 'shadow',
    };
    expect(logger.info).toHaveBeenCalledWith('[FollowSync] enforce starts at watermark W', logged);
    const { sanitizeLogValue } =
      await vi.importActual<typeof import('../../../utils/logger')>('../../../utils/logger');
    expect(sanitizeLogValue(logged)).toEqual(logged);
  });

  it('starts at the head with no shadow cursor, and keeps its watermark afterwards', async () => {
    oxy.change(USER, TARGET, { ageMs: SETTLED_MS });
    const job = enforcing();

    await job.runOnce();
    const watermark = await cursor(FOLLOW_CHANGES_WATERMARK);
    await job.runOnce();

    expect(oxy.requests[0]).toBe('GET /federation/follow-changes?after=head&limit=200');
    expect(oxy.stateReads).toBe(0);
    expect(watermark).toBeDefined();
    expect(await cursor(FOLLOW_CHANGES_WATERMARK)).toBe(watermark);
  });

  it('pages while there is more, over empty pages too', async () => {
    const { uri } = await remoteActor('remote');
    oxy.pageSize = 1;
    await setCursor(FOLLOW_CHANGES_FEED, longAgo());
    oxy.set(USER, TARGET, { following: true, actors: [uri] });
    oxy.change(USER, 'filtered-1', { ageMs: 3 * SETTLED_MS, filtered: true });
    oxy.change(USER, 'filtered-2', { ageMs: 2 * SETTLED_MS, filtered: true });
    const last = oxy.change(USER, TARGET, { ageMs: SETTLED_MS });

    await enforcing().runOnce();

    expect(queuedTypes()).toEqual(['Follow']);
    expect(await cursor(FOLLOW_CHANGES_FEED)).toBe(last);
  });

  it('stays behind the last minute, which it reads again without handling it again', async () => {
    const { uri } = await remoteActor('remote');
    await setCursor(FOLLOW_CHANGES_FEED, longAgo());
    oxy.set(USER, TARGET, { following: true, actors: [uri] });
    const recent = oxy.change(USER, TARGET);
    const job = enforcing();

    await job.runOnce();
    const stored = String(await cursor(FOLLOW_CHANGES_FEED));
    const second = await job.runOnce();

    expect(stored < recent).toBe(true);
    expect(second).toMatchObject({ changes: 0 });
    expect(oxy.stateReads).toBe(2);
    expect(queuedTypes()).toEqual(['Follow']);
  });

  it('never moves back', async () => {
    const ahead = cursorAt(Date.now() + HOUR_MS);
    await setCursor(FOLLOW_CHANGES_FEED, ahead);

    await enforcing().runOnce();

    expect(await cursor(FOLLOW_CHANGES_FEED)).toBe(ahead);
  });

  it('moves past a pair that is queued for retry', async () => {
    const { uri } = await remoteActor('remote');
    const stored = longAgo();
    await setCursor(FOLLOW_CHANGES_FEED, stored);
    oxy.set(USER, TARGET, { following: true, actors: [uri] });
    const change = oxy.change(USER, TARGET, { ageMs: SETTLED_MS });
    mocks.enqueueDelivery.mockResolvedValue(false);
    mocks.insertDelivery.mockRejectedValue(new Error('table unavailable'));

    const summary = await enforcing().runOnce();

    expect(summary).toMatchObject({ pairErrors: 1, held: 0 });
    expect(mocks.enqueueFollowSyncRetry).toHaveBeenCalledWith(pair);
    expect(await cursor(FOLLOW_CHANGES_FEED)).toBe(change);
  });

  it('waits for a pair no retry holds, and catches up from the state', async () => {
    const { uri } = await remoteActor('remote');
    const stored = longAgo();
    await setCursor(FOLLOW_CHANGES_FEED, stored);
    oxy.set(USER, TARGET, { following: true, actors: [uri] });
    const change = oxy.change(USER, TARGET, { ageMs: SETTLED_MS });
    mocks.enqueueDelivery.mockResolvedValueOnce(false);
    mocks.insertDelivery.mockRejectedValueOnce(new Error('table unavailable'));
    mocks.enqueueFollowSyncRetry.mockRejectedValueOnce(new Error('Redis is down'));
    const job = enforcing();

    await expect(job.runOnce()).resolves.toMatchObject({ held: 1 });
    expect(await cursor(FOLLOW_CHANGES_FEED)).toBe(stored);

    await job.runOnce();
    expect(await cursor(FOLLOW_CHANGES_FEED)).toBe(change);
    expect(await rows()).toMatchObject([{ remoteActorUri: uri, status: 'pending' }]);
  });

  it('holds when the states cannot be read', async () => {
    const stored = longAgo();
    await setCursor(FOLLOW_CHANGES_FEED, stored);
    oxy.change(USER, TARGET, { ageMs: SETTLED_MS });
    oxy.failing = (path) =>
      path === 'POST /federation/follow-states' ? new Error('too many requests') : undefined;

    await expect(enforcing().runOnce()).resolves.toMatchObject({ feedErrors: 1 });

    expect(await cursor(FOLLOW_CHANGES_FEED)).toBe(stored);
    expect(mocks.enqueueFollowSyncRetry).not.toHaveBeenCalled();
  });

  it('asks Oxy afresh every time', async () => {
    await setCursor(FOLLOW_CHANGES_FEED, longAgo());
    oxy.change(USER, TARGET, { ageMs: SETTLED_MS });

    await enforcing().runOnce();

    for (const options of oxy.requestOptions) {
      expect(options).toMatchObject({ cache: false, deduplicate: false, retry: false });
    }
  });
});

describe('the circuit breaker', () => {
  async function seedRemovals(count: number): Promise<void> {
    const targets = Array.from({ length: count }, (_, index) => ({
      targetId: scope.user(`mass-${index}`),
      uri: uriOf(`mass-${index}`),
    }));
    await getDb()
      .insert(federatedFollows)
      .values(
        targets.map(({ uri }) => ({
          localUserId: USER,
          remoteActorUri: uri,
          direction: 'outbound' as const,
          status: 'accepted' as const,
          network: 'atproto' as const,
        })),
      );
    for (const { targetId, uri } of targets) {
      oxy.set(USER, targetId, { actors: [uri] });
      oxy.change(USER, targetId, { ageMs: SETTLED_MS });
    }
  }

  it(`applies nothing and holds the cursor over ${FOLLOW_SYNC_MAX_REMOVALS_PER_TICK} removals`, async () => {
    const stored = longAgo();
    await setCursor(FOLLOW_CHANGES_FEED, stored);
    await seedRemovals(FOLLOW_SYNC_MAX_REMOVALS_PER_TICK + 1);
    const job = enforcing();

    const summary = await job.runOnce();

    expect(summary).toMatchObject({
      breakerTripped: true,
      removals: FOLLOW_SYNC_MAX_REMOVALS_PER_TICK + 1,
    });
    expect(await readFollows(scope)).toHaveLength(FOLLOW_SYNC_MAX_REMOVALS_PER_TICK + 1);
    expect(await cursor(FOLLOW_CHANGES_FEED)).toBe(stored);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('circuit breaker'),
      expect.objectContaining({ limit: FOLLOW_SYNC_MAX_REMOVALS_PER_TICK }),
    );
    expect(mocks.enqueueFollowSyncRetry).not.toHaveBeenCalled();
    // And it does not read the feed again at once.
    await expect(job.runOnce()).resolves.toBeNull();
  }, 30_000);

  it('applies exactly the limit', async () => {
    await setCursor(FOLLOW_CHANGES_FEED, longAgo());
    await seedRemovals(FOLLOW_SYNC_MAX_REMOVALS_PER_TICK);

    await expect(enforcing().runOnce()).resolves.toMatchObject({ breakerTripped: false });

    expect(await readFollows(scope)).toEqual([]);
  }, 60_000);
});

describe('POST /federation/unfollow beside the follow sync', () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    Object.assign(req, { accessToken: 'session' });
    if (req.headers['x-test-mcp']) Object.assign(req, { mcp: {} });
    next();
  });
  app.use('/federation', connectorsRoutes);

  const unfollow = (actorUri: string, headers: Record<string, string> = {}) =>
    request(app).post('/federation/unfollow').set(headers).send({ actorUri });

  async function followedActor() {
    const { uri } = await remoteActor('remote');
    await outbound(uri);
    return uri;
  }

  const held = async () =>
    getDb()
      .select()
      .from(federatedFollows)
      .where(and(eq(federatedFollows.localUserId, USER)));

  it('sends nothing while the Oxy follow stands', async () => {
    config.federation.followSync = 'enforce';
    const uri = await followedActor();
    oxy.set(USER, TARGET, { following: true, actors: [uri] });

    const response = await unfollow(uri);

    expect(response.body).toEqual({ success: true, actorUri: uri });
    expect(await held()).toHaveLength(1);
    expect(mocks.enqueueDelivery).not.toHaveBeenCalled();
  });

  it.each([
    ['the Oxy follow is gone', 'enforce', { following: false }, {}],
    ['the sync only observes', 'shadow', { following: true }, {}],
    ['the sync is off', 'off', { following: true }, {}],
    ['the caller is a connector', 'enforce', { following: true }, { 'x-test-mcp': '1' }],
  ] as const)('unfollows as before when %s', async (_label, mode, state, headers) => {
    config.federation.followSync = mode;
    const uri = await followedActor();
    oxy.set(USER, TARGET, { ...state, actors: [uri] });

    await unfollow(uri, headers).expect(200);

    expect(await held()).toEqual([]);
  });

  it('unfollows as before when the state cannot be read', async () => {
    config.federation.followSync = 'enforce';
    const uri = await followedActor();
    oxy.failing = (path) =>
      path === 'POST /federation/follow-states' ? new Error('Oxy is down') : undefined;

    await unfollow(uri).expect(200);

    expect(await held()).toEqual([]);
  });

  it('unfollows an actor linked to no Oxy account without asking', async () => {
    config.federation.followSync = 'enforce';
    const { uri } = await remoteActor('unlinked', { oxyUserId: null });
    await outbound(uri);

    await unfollow(uri).expect(200);

    expect(await held()).toEqual([]);
    expect(oxy.requests).not.toContain('POST /federation/follow-states');
  });
});
