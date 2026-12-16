import { adultSafetyFixture } from '../../helpers/adultSafety';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Outbound actor-update federation (PART 3): a Mention-owned profile change (the
 * `profileHeaderImage` banner) rebroadcasts the FULL actor document as an
 * `Update(Person)` to remote followers so Mastodon refreshes the cached profile.
 *
 * These pin:
 *   - `federateActorUpdate` emitting an `Update` whose `object` is the SAME
 *     `Person` document the GET actor route serves (built by the shared
 *     `buildLocalActorObject`), carrying the current banner as AP `image`, `to`
 *     the public collection, `cc` the followers, delivered to follower inboxes;
 *   - the sharing gate short-circuit;
 *   - a no-op when the user can't be resolved.
 *
 * The delivery/queue layer, the models, and the Oxy client are mocked so the real
 * `FollowService` runs in isolation; assertions read the captured
 * `enqueueDelivery` calls.
 */

const {
  enqueueDelivery,
  isFediverseSharingEnabled,
  getUserById,
  resolveOxyUser,
  getPublicKey,
  insertMany,
} = vi.hoisted(() => ({
  enqueueDelivery: vi.fn(),
  isFediverseSharingEnabled: vi.fn(),
  getUserById: vi.fn(),
  resolveOxyUser: vi.fn(),
  getPublicKey: vi.fn(),
  insertMany: vi.fn(),
}));

vi.mock('../../../connectors/activitypub/constants', async () => {
  const actual = await vi.importActual<typeof import('../../../connectors/activitypub/constants')>(
    '../../../connectors/activitypub/constants',
  );
  return { ...actual, FEDERATION_ENABLED: true, resolveOxyUser };
});
vi.mock('../../../connectors/activitypub/actor.service', () => ({ actorService: {} }));
vi.mock('../../../connectors/activitypub/crypto', () => ({ getPublicKey, signRequest: vi.fn() }));
vi.mock('../../../queue/producers', () => ({ enqueueDelivery, enqueueInboxActivity: vi.fn() }));
vi.mock('@oxy.so/core/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@oxy.so/core/server')>()),
  safeFetch: vi.fn(),
  assertSafePublicUrl: vi.fn().mockResolvedValue({ ok: true }),
}));
vi.mock('../../../utils/mediaResolver', () => ({
  resolveMediaRef: (ref: string) => ({ url: `https://cloud.oxy.so/${ref}` }),
  resolveAvatarUrl: (ref: string) => `https://cloud.oxy.so/${ref}`,
}));
vi.mock('../../../services/federation/fediverseSharing', () => ({ isFediverseSharingEnabled }));
vi.mock('../../../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({ safety: adultSafetyFixture(), getUserById }),
}));

import { eq } from 'drizzle-orm';
import { closePostgres, connectPostgres, getDb } from '../../../db/postgres';
import { userSettings } from '../../../db/schema/userProfile';
import {
  clearFederationScope,
  federationScope,
  seedFollowerWithInbox,
} from '../../helpers/federationFixtures';
import { deliveryService } from '../../../connectors/activitypub/delivery.service';

const ALICE_ACTOR = 'https://mention.earth/ap/users/alice';
const ALICE_FOLLOWERS = `${ALICE_ACTOR}/followers`;
const AP_PUBLIC = 'https://www.w3.org/ns/activitystreams#Public';

/** The distinct target inboxes `enqueueDelivery` was asked to deliver to. */
function deliveredInboxes(): string[] {
  return enqueueDelivery.mock.calls.map((c) => (c[0] as { targetInbox: string }).targetInbox);
}

/** The activity enqueued. */
function deliveredActivity(): Record<string, unknown> {
  return (enqueueDelivery.mock.calls[0]?.[0] as { activityJson: Record<string, unknown> })
    .activityJson;
}

const scope = federationScope('actor-update-federation');

const USER_OWNER = scope.user('owner');

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(async () => {
  vi.clearAllMocks();
  await clearFederationScope(scope);
  enqueueDelivery.mockResolvedValue(true);
  isFediverseSharingEnabled.mockResolvedValue(true);
  getUserById.mockResolvedValue({ id: USER_OWNER, username: 'alice' });
  resolveOxyUser.mockResolvedValue({
    _id: USER_OWNER,
    name: { displayName: 'Alice' },
    bio: 'hello world',
    avatar: null,
    createdAt: '2020-01-01T00:00:00.000Z',
  });
  getPublicKey.mockResolvedValue({ keyId: `${ALICE_ACTOR}#main-key`, publicKeyPem: 'PEM' });
  // A REAL `user_settings` row. The banner used to come from a legacy-ODM model
  // nothing writes since settings moved to Postgres, so the broadcast carried no
  // `image` in production while this test asserted one.
  await getDb()
    .insert(userSettings)
    .values({ oxyUserId: USER_OWNER, profileHeaderImage: 'banner-file-id' })
    .onConflictDoUpdate({
      target: userSettings.oxyUserId,
      set: { profileHeaderImage: 'banner-file-id' },
    });
});

describe('federateActorUpdate — Update(Person)', () => {
  it('broadcasts the full actor with the current banner to remote followers', async () => {
    const followerInbox = await seedFollowerWithInbox(scope, USER_OWNER, { username: 'x' });

    await deliveryService.federateActorUpdate(USER_OWNER, 'alice');

    const activity = deliveredActivity();
    expect(activity.type).toBe('Update');
    expect(activity.actor).toBe(ALICE_ACTOR);
    expect(activity.to).toEqual([AP_PUBLIC]);
    expect(activity.cc).toEqual([ALICE_FOLLOWERS]);
    expect(typeof activity.updated).toBe('string');

    const object = activity.object as Record<string, unknown>;
    expect(object.type).toBe('Person');
    expect(object.id).toBe(ALICE_ACTOR);
    expect(object.preferredUsername).toBe('alice');
    expect(object.name).toBe('Alice');
    // The embedded actor object must NOT carry its own JSON-LD context (the
    // envelope owns it).
    expect(object['@context']).toBeUndefined();
    // The banner is advertised as the AP `image`, resolved to an absolute URL.
    expect(object.image).toEqual({ type: 'Image', url: 'https://cloud.oxy.so/banner-file-id' });

    expect(deliveredInboxes()).toEqual([followerInbox]);
  });

  it('advertises only the light banner when the account also has a dark one', async () => {
    await getDb()
      .update(userSettings)
      .set({ profileHeaderImageDark: 'banner-dark-file-id' })
      .where(eq(userSettings.oxyUserId, USER_OWNER));
    await seedFollowerWithInbox(scope, USER_OWNER, { username: 'x' });

    await deliveryService.federateActorUpdate(USER_OWNER, 'alice');

    const object = deliveredActivity().object as Record<string, unknown>;
    expect(object.image).toEqual({ type: 'Image', url: 'https://cloud.oxy.so/banner-file-id' });
    expect(JSON.stringify(object)).not.toContain('banner-dark-file-id');
  });

  it('skips entirely when sharing is disabled', async () => {
    isFediverseSharingEnabled.mockResolvedValue(false);

    await deliveryService.federateActorUpdate(USER_OWNER, 'alice');

    expect(resolveOxyUser).not.toHaveBeenCalled();
    expect(enqueueDelivery).not.toHaveBeenCalled();
  });

  it('is a no-op when the user cannot be resolved', async () => {
    resolveOxyUser.mockResolvedValue(null);
    await seedFollowerWithInbox(scope, USER_OWNER, { username: 'x' });

    await deliveryService.federateActorUpdate(USER_OWNER, 'alice');

    expect(enqueueDelivery).not.toHaveBeenCalled();
  });
});

afterEach(async () => {
  await clearFederationScope(scope);
  await getDb().delete(userSettings).where(eq(userSettings.oxyUserId, USER_OWNER));
});

afterAll(async () => {
  await closePostgres();
});
