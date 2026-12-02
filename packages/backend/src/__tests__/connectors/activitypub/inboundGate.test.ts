import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Whose inbound `Announce` and `Update` Mention resolves or imports anything for
 * (`connectors/activitypub/inboundGate.ts`), driven through the real
 * `InboxProcessingService` against real follow, actor and post rows. The actor
 * resolver and the import are the seams: what a dropped activity must not reach.
 */

const mocks = vi.hoisted(() => ({
  importAnnounce: vi.fn(),
  ensureQuotedNote: vi.fn(),
  ensureFederatedReplyLink: vi.fn(),
  safeFetch: vi.fn(),
  postCreatorCreate: vi.fn(),
}));

vi.mock('../../../connectors/activitypub/crypto', () => ({
  getPublicKey: vi.fn(async () => ({ keyId: 'https://mention.earth/ap/users/instance#main-key' })),
  signViaOxy: vi.fn(async () => 'signature'),
  signRequest: vi.fn(async () => ({ Signature: 'signature' })),
}));
vi.mock('@oxy.so/core/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@oxy.so/core/server')>()),
  safeFetch: mocks.safeFetch,
  assertSafePublicUrl: vi.fn(async () => ({ ok: true, ip: '93.184.216.34', family: 4 })),
}));
vi.mock('../../../utils/oxyHelpers', () => ({ getServiceOxyClient: vi.fn() }));
vi.mock('../../../services/serviceRegistry', () => ({
  getPostCreator: () => ({ create: mocks.postCreatorCreate }),
  registerPostFederator: vi.fn(),
  registerPostCreator: vi.fn(),
  getPostFederator: vi.fn(),
}));
vi.mock('../../../services/federation/fediverseSharing', () => ({
  isFediverseSharingEnabled: vi.fn(async () => true),
}));
vi.mock('../../../connectors/activitypub/outbox.service', () => ({
  outboxSyncService: {
    importAnnounce: mocks.importAnnounce,
    ensureQuotedNote: mocks.ensureQuotedNote,
    ensureFederatedReplyLink: mocks.ensureFederatedReplyLink,
    syncOutboxPosts: vi.fn(),
  },
}));

import { config } from '../../../config';
import { actorService } from '../../../connectors/activitypub/actor.service';
import { inboxProcessingService } from '../../../connectors/activitypub/inbox.service';
import { bridgyActorUriForDid } from '../../../connectors/shared/bridgyActor';
import { closePostgres, connectPostgres } from '../../../db/postgres';
import { metrics } from '../../../utils/metrics';
import {
  clearFederationScope,
  federationScope,
  seedActor,
  seedFollow,
  seedPost,
} from '../../helpers/federationFixtures';

const scope = federationScope('inbound-gate');
const STRANGER_URI = `${scope.origin}/users/stranger`;
const FRIEND_URI = `${scope.origin}/users/friend`;
const COMMUNITY_URI = `${scope.origin}/c/technology`;
const REMOTE_OBJECT = `https://elsewhere.${scope.domain}/users/x/statuses/1`;
const PUBLIC = 'https://www.w3.org/ns/activitystreams#Public';
const configured = config.federation.inboundGate;

const getOrFetch = vi.spyOn(actorService, 'getOrFetchActor');
const resolveOxyId = vi.spyOn(actorService, 'resolveActorOxyUserId');
const fetchActor = vi.spyOn(actorService, 'fetchRemoteActor');

function announce(actorUri: string, object: unknown = REMOTE_OBJECT) {
  return { id: `${actorUri}/boosts/1`, type: 'Announce', actor: actorUri, object };
}

function drops(activity: string, reason: string, mode: string): number {
  return metrics.getCounter('federation_inbound_gate_total', {
    activity,
    decision: 'drop',
    reason,
    mode,
  });
}

function admits(activity: string, reason: string, mode: string): number {
  return metrics.getCounter('federation_inbound_gate_total', {
    activity,
    decision: 'admit',
    reason,
    mode,
  });
}

/** Everything a boost costs, none of which a dropped one may reach. */
function expectNoBoostWork() {
  expect(resolveOxyId).not.toHaveBeenCalled();
  expect(getOrFetch).not.toHaveBeenCalled();
  expect(fetchActor).not.toHaveBeenCalled();
  expect(mocks.importAnnounce).not.toHaveBeenCalled();
  expect(mocks.safeFetch).not.toHaveBeenCalled();
}

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(async () => {
  await clearFederationScope(scope);
  vi.clearAllMocks();
  metrics.reset();
  config.federation.inboundGate = 'enforce';
  resolveOxyId.mockResolvedValue(scope.user('booster'));
  getOrFetch.mockResolvedValue(null);
  fetchActor.mockResolvedValue(null);
  mocks.importAnnounce.mockResolvedValue(false);
});

afterEach(async () => {
  config.federation.inboundGate = configured;
  await clearFederationScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

describe('the configured default', () => {
  it('only measures', () => {
    expect(configured).toBe('shadow');
  });
});

describe('a boost', () => {
  it('of a remote object by an actor nobody follows costs nothing', async () => {
    await inboxProcessingService.processInboxActivity(announce(STRANGER_URI), STRANGER_URI);

    expectNoBoostWork();
    expect(drops('announce', 'not-followed', 'enforce')).toBe(1);
  });

  it('of a held remote post by an actor nobody follows is dropped too', async () => {
    await seedActor(scope, { username: 'x', oxyUserId: scope.user('x') });
    await seedPost(scope, {
      oxyUserId: scope.user('x'),
      federation: { activityId: REMOTE_OBJECT, actorUri: `https://elsewhere.${scope.domain}/x` },
    });

    await inboxProcessingService.processInboxActivity(announce(STRANGER_URI), STRANGER_URI);

    expectNoBoostWork();
  });

  it('by an actor whose follow is still pending is counted apart', async () => {
    await seedFollow(scope, {
      remoteActorUri: STRANGER_URI,
      direction: 'outbound',
      status: 'pending',
    });

    await inboxProcessingService.processInboxActivity(announce(STRANGER_URI), STRANGER_URI);

    expectNoBoostWork();
    expect(drops('announce', 'follow-pending', 'enforce')).toBe(1);
  });

  it('by an actor that only follows somebody here is dropped', async () => {
    await seedFollow(scope, {
      remoteActorUri: STRANGER_URI,
      direction: 'inbound',
      status: 'accepted',
    });

    await inboxProcessingService.processInboxActivity(announce(STRANGER_URI), STRANGER_URI);

    expectNoBoostWork();
  });

  it('naming a local post that does not exist is dropped', async () => {
    await inboxProcessingService.processInboxActivity(
      announce(STRANGER_URI, 'https://mention.earth/ap/users/alice/posts/missing'),
      STRANGER_URI,
    );

    expectNoBoostWork();
    expect(drops('announce', 'unknown-local-target', 'enforce')).toBe(1);
  });

  it('by a followed actor is imported', async () => {
    await seedFollow(scope, {
      remoteActorUri: FRIEND_URI,
      direction: 'outbound',
      status: 'accepted',
    });

    await inboxProcessingService.processInboxActivity(announce(FRIEND_URI), FRIEND_URI);

    expect(mocks.importAnnounce).toHaveBeenCalledWith(
      expect.objectContaining({ actor: FRIEND_URI }),
      REMOTE_OBJECT,
      scope.user('booster'),
    );
    expect(admits('announce', 'followed-booster', 'enforce')).toBe(1);
  });

  it('by a followed community that boosts by IRI is imported', async () => {
    await seedFollow(scope, {
      remoteActorUri: COMMUNITY_URI,
      direction: 'outbound',
      status: 'accepted',
    });

    await inboxProcessingService.processInboxActivity(announce(COMMUNITY_URI), COMMUNITY_URI);

    expect(mocks.importAnnounce).toHaveBeenCalledTimes(1);
  });

  it('through Bridgy Fed of a followed Bluesky account is imported', async () => {
    const did = 'did:plc:inboundgatefollowed';
    const bridged = bridgyActorUriForDid(did);
    await seedFollow(scope, {
      remoteActorUri: did,
      direction: 'outbound',
      status: 'accepted',
      network: 'atproto',
    });

    await inboxProcessingService.processInboxActivity(announce(bridged), bridged);

    expect(mocks.importAnnounce).toHaveBeenCalledTimes(1);
  });

  it('of a local post by anybody is imported', async () => {
    const local = await seedPost(scope, { oxyUserId: scope.user('alice') });
    const uri = `https://mention.earth/ap/users/alice/posts/${local.id}`;

    await inboxProcessingService.processInboxActivity(announce(STRANGER_URI, uri), STRANGER_URI);

    expect(mocks.importAnnounce).toHaveBeenCalledWith(
      expect.objectContaining({ actor: STRANGER_URI }),
      uri,
      scope.user('booster'),
    );
    expect(admits('announce', 'local-target', 'enforce')).toBe(1);
  });

  it.each([
    ['with no remote actor row', async () => undefined],
    [
      'who follows somebody from here',
      async () => {
        await seedActor(scope, { username: 'moved', oxyUserId: scope.user('moved') });
        await seedFollow(scope, {
          localUserId: scope.user('moved'),
          remoteActorUri: FRIEND_URI,
          direction: 'outbound',
          status: 'accepted',
        });
      },
    ],
  ])(
    'by anybody of a federated post that now belongs to an account here, %s, is imported',
    async (_label, arrange) => {
      await arrange();
      await seedPost(scope, {
        oxyUserId: scope.user('moved'),
        federation: { activityId: REMOTE_OBJECT, actorUri: `https://elsewhere.${scope.domain}/x` },
      });

      await inboxProcessingService.processInboxActivity(announce(STRANGER_URI), STRANGER_URI);

      expect(mocks.importAnnounce).toHaveBeenCalledTimes(1);
      expect(admits('announce', 'local-target', 'enforce')).toBe(1);
    },
  );

  for (const mode of ['shadow', 'off'] as const) {
    it(`by a stranger is still imported in ${mode}`, async () => {
      config.federation.inboundGate = mode;

      await inboxProcessingService.processInboxActivity(announce(STRANGER_URI), STRANGER_URI);

      expect(mocks.importAnnounce).toHaveBeenCalledTimes(1);
      expect(drops('announce', 'not-followed', mode)).toBe(mode === 'shadow' ? 1 : 0);
    });
  }
});

describe('a relayed Create', () => {
  /** An author on ANOTHER origin, so verifying the activity takes a fetch. */
  const AUTHOR_URI = `https://outsider.${scope.domain}/u/mallory`;

  function relayed(object: Record<string, unknown> = {}) {
    const origin = new URL(AUTHOR_URI).origin;
    return announce(COMMUNITY_URI, {
      id: `${origin}/activities/create/1`,
      type: 'Create',
      actor: AUTHOR_URI,
      object: {
        id: `${origin}/post/1`,
        type: 'Page',
        attributedTo: AUTHOR_URI,
        content: '<p>hello</p>',
        to: [PUBLIC],
        ...object,
      },
    });
  }

  beforeEach(() => {
    mocks.safeFetch.mockRejectedValue(new Error('no network in this suite'));
  });

  it('nobody here asked for is not even verified', async () => {
    await inboxProcessingService.processInboxActivity(relayed(), COMMUNITY_URI);

    expectNoBoostWork();
    expect(drops('relay', 'relay-not-followed', 'enforce')).toBe(1);
  });

  const grounds: Array<[string, () => Promise<unknown>, Record<string, unknown>]> = [
    [
      'followed-relayer',
      () =>
        seedFollow(scope, {
          remoteActorUri: COMMUNITY_URI,
          direction: 'outbound',
          status: 'accepted',
        }),
      {},
    ],
    [
      'followed-author',
      () =>
        seedFollow(scope, {
          remoteActorUri: AUTHOR_URI,
          direction: 'outbound',
          status: 'accepted',
        }),
      {},
    ],
    [
      'addresses-local',
      async () => undefined,
      { inReplyTo: 'https://mention.earth/ap/users/alice/posts/abc' },
    ],
  ];

  for (const [reason, arrange, object] of grounds) {
    it(`is verified at its origin when admitted as ${reason}`, async () => {
      await arrange();

      await inboxProcessingService.processInboxActivity(relayed(object), COMMUNITY_URI);

      expect(mocks.safeFetch).toHaveBeenCalled();
      expect(admits('relay', reason, 'enforce')).toBe(1);
    });
  }

  it.each([
    ['names no audience', { to: undefined }],
    ['is only an id and a type', { to: undefined, content: undefined, attributedTo: undefined }],
  ])('whose embedded copy %s is judged on the verified one', async (_label, object) => {
    await inboxProcessingService.processInboxActivity(relayed(object), COMMUNITY_URI);

    expect(mocks.safeFetch).toHaveBeenCalled();
    expect(admits('relay', 'unjudged', 'enforce')).toBe(1);
  });

  it('is still verified in shadow', async () => {
    config.federation.inboundGate = 'shadow';

    await inboxProcessingService.processInboxActivity(relayed(), COMMUNITY_URI);

    expect(mocks.safeFetch).toHaveBeenCalled();
    expect(drops('relay', 'relay-not-followed', 'shadow')).toBe(1);
  });
});

describe('an Update', () => {
  const NOTE_ID = `${STRANGER_URI}/statuses/900`;

  function updateNote() {
    return {
      id: `${NOTE_ID}/update`,
      type: 'Update',
      actor: STRANGER_URI,
      object: {
        id: NOTE_ID,
        type: 'Note',
        attributedTo: STRANGER_URI,
        content: '<p>edited</p>',
        to: [PUBLIC],
      },
    };
  }

  it('of a post nobody here holds or asked for resolves no sender', async () => {
    await inboxProcessingService.processInboxActivity(updateNote(), STRANGER_URI);

    expect(getOrFetch).not.toHaveBeenCalled();
    expect(mocks.postCreatorCreate).not.toHaveBeenCalled();
    expect(drops('update', 'update-unknown-post', 'enforce')).toBe(1);
  });

  it('of a held post resolves its sender and edits it', async () => {
    await seedPost(scope, {
      oxyUserId: scope.user('stranger'),
      federation: { activityId: NOTE_ID, actorUri: STRANGER_URI },
    });

    await inboxProcessingService.processInboxActivity(updateNote(), STRANGER_URI);

    expect(getOrFetch).toHaveBeenCalledTimes(1);
    expect(admits('update', 'held-post', 'enforce')).toBe(1);
  });

  it('of an unheld post still resolves the sender in shadow', async () => {
    config.federation.inboundGate = 'shadow';

    await inboxProcessingService.processInboxActivity(updateNote(), STRANGER_URI);

    expect(getOrFetch).toHaveBeenCalledWith(STRANGER_URI);
    expect(drops('update', 'update-unknown-post', 'shadow')).toBe(1);
  });

  function updateProfile() {
    return {
      id: `${STRANGER_URI}#updates/1`,
      type: 'Update',
      actor: STRANGER_URI,
      object: { id: STRANGER_URI, type: 'Person' },
    };
  }

  it('of an actor nobody here holds fetches nothing', async () => {
    await inboxProcessingService.processInboxActivity(updateProfile(), STRANGER_URI);

    expect(fetchActor).not.toHaveBeenCalled();
    expect(drops('update', 'update-unknown-actor', 'enforce')).toBe(1);
  });

  it('of a held actor refreshes it', async () => {
    await seedActor(scope, { username: 'stranger', uri: STRANGER_URI });

    await inboxProcessingService.processInboxActivity(updateProfile(), STRANGER_URI);

    expect(fetchActor).toHaveBeenCalledWith(STRANGER_URI);
  });
});
