/**
 * The admission policy over real ActivityPub syncs (mocked network, real rows):
 * who asked decides what is stored and which mentions create accounts. Every
 * note is synthetic.
 */

import { PassThrough } from 'node:stream';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { asc, like } from 'drizzle-orm';

import { closePostgres, connectPostgres, getDb } from '../../../db/postgres';
import { posts } from '../../../db/schema/posts';
import { findPostRecords } from '../../../db/posts/postRepository';
import {
  clearFederationScope,
  federationScope,
  seedActor,
  seedFollow,
} from '../../helpers/federationFixtures';

const scope = federationScope('import-admission');

const mocks = vi.hoisted(() => ({
  safeFetch: vi.fn(),
  create: vi.fn(),
  publicStatuses: [] as string[],
  /** The actors each stored-note read was asked about. */
  noteReads: [] as string[][],
}));

vi.mock('../../../services/quality/consume/importHistory', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../../services/quality/consume/importHistory')>();
  return {
    ...actual,
    loadStoredAuthorHistories: (uris: Iterable<string>) => {
      const asked = [...uris];
      mocks.noteReads.push(asked);
      return actual.loadStoredAuthorHistories(asked);
    },
  };
});

vi.mock('../../../connectors/activitypub/crypto', () => ({
  getPublicKey: async () => ({
    keyId: 'https://mention.earth/ap/users/instance#main-key',
    publicKeyPem: 'public',
  }),
  signViaOxy: async () => 'c2lnbmF0dXJl',
}));
vi.mock('@oxy.so/core/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@oxy.so/core/server')>()),
  safeFetch: mocks.safeFetch,
  assertSafePublicUrl: async () => ({ ok: true, ip: '93.184.216.34', family: 4 }),
}));
vi.mock('../../../services/media/mediaCache/cacheWorker', () => ({
  persistRemoteMediaForFederatedOwnerDetailed: async () => ({ ok: false, permanent: false }),
}));
vi.mock('../../../services/media/mediaCache/cacheStore', () => ({
  recordAccessAndMaybeEnqueue: async () => undefined,
}));
vi.mock('../../../connectors/activitypub/mastodonPublicStatuses', () => ({
  mastodonPublicStatusUris: async function* () {
    yield* mocks.publicStatuses;
  },
}));
vi.mock('../../../services/serviceRegistry', () => ({
  getPostCreator: () => ({ create: mocks.create }),
  registerPostFederator: vi.fn(),
  registerPostCreator: vi.fn(),
  getPostFederator: vi.fn(),
}));

import { config } from '../../../config';
import { actorService } from '../../../connectors/activitypub/actor.service';
import {
  outboxSyncService,
  type OutboxSyncOptions,
} from '../../../connectors/activitypub/outbox.service';
import {
  findUnrequestedAuthors,
  loadImportHistories,
  PROBATION_POST_LIMIT,
} from '../../../connectors/shared/admissionPolicy';
import { metrics } from '../../../utils/metrics';

const ACTOR_URI = `${scope.origin}/users/painter`;
const OUTBOX_URL = `${ACTOR_URI}/outbox`;
const PAGE_URL = `${ACTOR_URI}/outbox?page=true`;
const MENTIONED = 'https://elsewhere.example/users/bob';
const MENTION_ANCHOR =
  '<span class="h-card"><a href="https://elsewhere.example/@bob" class="u-url mention">@<span>bob</span></a></span>';

const federation = config.federation as { importAdmission: string };
const defaults = { ...federation };

function create(id: string, object: Record<string, unknown>) {
  const published = '2023-04-01T12:00:00Z';
  return {
    id: `${ACTOR_URI}/statuses/${id}/activity`,
    type: 'Create',
    actor: ACTOR_URI,
    published,
    object: {
      id: `${ACTOR_URI}/statuses/${id}`,
      type: 'Note',
      attributedTo: ACTOR_URI,
      published,
      to: ['https://www.w3.org/ns/activitystreams#Public'],
      ...object,
    },
  };
}

/** A written post that mentions a stranger, and an empty one. */
const PAGE = [
  create('words', {
    content: `<p>The tide came in while ${MENTION_ANCHOR} was still drawing on the sand.</p>`,
    tag: [{ type: 'Mention', href: MENTIONED, name: '@bob@elsewhere.example' }],
  }),
  create('empty', { content: '<p>🫂</p>' }),
];

const AUTHOR = {
  uri: ACTOR_URI,
  oxyUserId: 'oxy_painter',
  followersUrl: `${ACTOR_URI}/followers`,
};

let page = PAGE;
let fetchMention: ReturnType<typeof vi.spyOn>;

async function sync(options: Partial<OutboxSyncOptions> = {}) {
  await outboxSyncService.syncOutboxPostsDetailed(
    {
      uri: ACTOR_URI,
      acct: 'painter@remote.example',
      outboxUrl: OUTBOX_URL,
      oxyUserId: 'oxy_painter',
    },
    { limit: 40, maxPages: 1, importReason: 'requested_profile', ...options },
  );
  const stored = await findPostRecords(like(posts.federationActivityId, `${ACTOR_URI}/%`), {
    orderBy: [asc(posts.federationActivityId)],
  });
  return {
    ids: stored.map((post) => post.federation?.activityId?.split('/').at(-1) ?? ''),
    stored,
  };
}

const series = (name: Parameters<typeof metrics.getSeries>[0]) =>
  metrics
    .getSeries(name)
    .map(({ labels, sum }) => ({ ...labels, sum }))
    .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));

const decided = (mode: string, reason: string, rule: string, decision: string, sum = 1) => ({
  mode,
  road: 'activitypub_outbox',
  reason,
  rule,
  decision,
  sum,
});

const follow = () =>
  seedFollow(scope, { remoteActorUri: ACTOR_URI, direction: 'outbound', status: 'accepted' });

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(() => {
  page = PAGE;
  metrics.reset();
  mocks.create.mockReset().mockResolvedValue({ id: 'created' });
  mocks.publicStatuses = [];
  fetchMention = vi.spyOn(actorService, 'getOrFetchActor').mockResolvedValue(null);
  mocks.safeFetch.mockImplementation(async (url: string) => {
    const body =
      url === OUTBOX_URL
        ? { type: 'OrderedCollection', totalItems: page.length, first: PAGE_URL }
        : url === PAGE_URL
          ? { type: 'OrderedCollectionPage', id: PAGE_URL, orderedItems: page }
          : page.map(({ object }) => object).find((object) => object.id === url);
    const stream = new PassThrough();
    stream.end(Buffer.from(JSON.stringify(body ?? {})));
    return {
      response: stream,
      status: body ? 200 : 404,
      headers: { 'content-type': 'application/activity+json' },
    };
  });
});

afterEach(async () => {
  vi.restoreAllMocks();
  Object.assign(federation, defaults);
  await getDb()
    .delete(posts)
    .where(like(posts.federationActivityId, `${ACTOR_URI}/%`));
  await clearFederationScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

describe('FEDERATION_IMPORT_ADMISSION on a signed-out profile view of a stranger', () => {
  it('ships measuring only', () => {
    expect(defaults.importAdmission).toBe('shadow');
  });

  it('shadow stores and resolves what it did before, and counts what it would not', async () => {
    const { ids } = await sync({ anonymousViewer: true });

    expect(ids).toEqual(['empty', 'words']);
    expect(fetchMention).toHaveBeenCalledWith(MENTIONED);
    expect(series('federation_import_admission_total')).toEqual([
      decided('shadow', 'anonymous_profile', 'passed', 'admit'),
      decided('shadow', 'anonymous_profile', 'no_content', 'drop'),
    ]);
    expect(series('federation_import_mention_held_total')).toEqual([
      { mode: 'shadow', road: 'activitypub_outbox', reason: 'anonymous_profile', sum: 1 },
    ]);
  });

  it('enforce drops the junk, and keeps the mention as a link without an account', async () => {
    federation.importAdmission = 'enforce';

    const { ids, stored } = await sync({ anonymousViewer: true });

    expect(ids).toEqual(['words']);
    expect(fetchMention).not.toHaveBeenCalled();
    expect(stored[0].mentions).toEqual([]);
    expect(stored[0].content.variants?.[0]?.text).toContain(
      '[@@bob@elsewhere.example](https://elsewhere.example/@bob)',
    );
  });

  it('enforce still names a mentioned account that is already held', async () => {
    federation.importAdmission = 'enforce';
    await seedActor(scope, {
      uri: MENTIONED,
      username: 'bob',
      acct: 'bob@elsewhere.example',
      oxyUserId: 'oxy_bob',
    });

    const { stored } = await sync({ anonymousViewer: true });

    expect(fetchMention).not.toHaveBeenCalled();
    expect(stored[0].mentions).toEqual(['oxy_bob']);
  });

  it('enforce names an account held under another spelling of the tag', async () => {
    federation.importAdmission = 'enforce';
    await seedActor(scope, {
      uri: 'https://elsewhere.example/ap/actors/42',
      username: 'bob',
      acct: 'bob@elsewhere.example',
      oxyUserId: 'oxy_bob',
    });

    const { stored } = await sync({ anonymousViewer: true });

    expect(fetchMention).not.toHaveBeenCalled();
    expect(stored[0].mentions).toEqual(['oxy_bob']);
  });

  it('off asks and counts nothing', async () => {
    federation.importAdmission = 'off';

    expect((await sync({ anonymousViewer: true })).ids).toEqual(['empty', 'words']);
    expect(series('federation_import_admission_total')).toEqual([]);
    expect(series('federation_import_mention_held_total')).toEqual([]);
  });

  it('stops one account at its probation cap', async () => {
    federation.importAdmission = 'enforce';
    page = Array.from({ length: PROBATION_POST_LIMIT + 3 }, (_, index) =>
      create(`n${String(index).padStart(2, '0')}`, {
        content: `<p>Note number ${index} about the harbour at low tide.</p>`,
      }),
    );

    expect((await sync({ anonymousViewer: true })).ids).toHaveLength(PROBATION_POST_LIMIT);
    expect(series('federation_import_admission_total')).toContainEqual(
      decided('enforce', 'anonymous_profile', 'probation_cap', 'drop', 3),
    );
  });
});

describe('what somebody asked for', () => {
  beforeEach(() => {
    federation.importAdmission = 'enforce';
  });

  it('passes whole for a signed-in profile view', async () => {
    expect((await sync()).ids).toEqual(['empty', 'words']);
    expect(fetchMention).toHaveBeenCalledWith(MENTIONED);
    expect(series('federation_import_admission_total')).toEqual([
      decided('enforce', 'requested_profile', 'requested', 'admit', 2),
    ]);
  });

  it('passes whole for a followed account, whoever reads it', async () => {
    await follow();

    expect((await sync({ anonymousViewer: true })).ids).toEqual(['empty', 'words']);
    expect(fetchMention).toHaveBeenCalledWith(MENTIONED);
    expect(series('federation_import_admission_total')).toEqual([
      decided('enforce', 'anonymous_profile', 'followed', 'admit', 2),
    ]);
  });
});

describe('the discovery backfill', () => {
  it('keeps its own screen, is counted, and creates no account for a mention', async () => {
    federation.importAdmission = 'enforce';

    const { ids } = await sync({ importReason: 'discovery_backfill', filterContent: true });

    expect(ids).toEqual(['words']);
    expect(fetchMention).not.toHaveBeenCalled();
    expect(series('federation_import_admission_total')).toEqual([
      decided('enforce', 'discovery_backfill', 'discovery_screen', 'admit'),
      decided('enforce', 'discovery_backfill', 'discovery_screen', 'drop'),
    ]);
  });
});

describe('the public statuses of a stranger, read for a signed-out view', () => {
  it.each([
    ['shadow', 2],
    ['enforce', 1],
  ])('%s admits them as the account’s own posts', async (mode, written) => {
    federation.importAdmission = mode;
    mocks.publicStatuses = PAGE.map(({ object }) => object.id);
    fetchMention.mockImplementation(async (uri: string) =>
      uri === ACTOR_URI ? (AUTHOR as never) : null,
    );

    await outboxSyncService.syncPublicStatuses(
      { uri: ACTOR_URI, acct: 'painter@remote.example' },
      { limit: 20, importReason: 'requested_profile', anonymousViewer: true },
    );

    expect(mocks.create).toHaveBeenCalledTimes(written);
    expect(series('federation_import_admission_total')).toEqual([
      decided(mode, 'anonymous_profile', 'passed', 'admit'),
      decided(mode, 'anonymous_profile', 'no_content', 'drop'),
    ]);
  });
});

describe('stored account notes and a walk of public statuses', () => {
  const signals = config.quality.signals;
  beforeEach(() => {
    (config.quality as { signals: string }).signals = 'shadow';
  });
  afterEach(() => {
    (config.quality as { signals: string }).signals = signals;
  });

  const walk = async (options: {
    anonymousViewer?: boolean;
    importReason: 'discovery_backfill' | 'requested_profile';
  }) => {
    mocks.publicStatuses = PAGE.map(({ object }) => object.id);
    mocks.noteReads.length = 0;
    fetchMention.mockImplementation(async (uri: string) =>
      uri === ACTOR_URI ? (AUTHOR as never) : null,
    );
    await outboxSyncService.syncPublicStatuses(
      { uri: ACTOR_URI, acct: 'painter@remote.example' },
      { limit: 20, ...options },
    );
    return mocks.noteReads.filter((asked) => asked.length > 0);
  };

  it('reads the note once for a discovery walk, not once per status', async () => {
    expect(await walk({ importReason: 'discovery_backfill' })).toEqual([[ACTOR_URI]]);
  });

  it('reads none for a profile somebody opened', async () => {
    expect(await walk({ importReason: 'requested_profile', anonymousViewer: true })).toEqual([]);
  });

  it.each(['accepted', 'pending'] as const)(
    'reads none for a relayed member somebody here follows (%s)',
    async (status) => {
      const member = `${scope.origin}/users/member`;
      await seedFollow(scope, { remoteActorUri: member, direction: 'outbound', status });
      mocks.noteReads.length = 0;

      await loadImportHistories('discovery_backfill', [ACTOR_URI, member]);

      expect(mocks.noteReads).toEqual([[ACTOR_URI]]);
    },
  );
});

describe('findUnrequestedAuthors', () => {
  const did = 'did:plc:admissionbridged00000000';

  it('knows a follow under either spelling of a bridged Bluesky account', async () => {
    const bridged = `https://bsky.brid.gy/ap/${did}`;
    expect(await findUnrequestedAuthors('custom_feed', [did, bridged])).toEqual(
      new Set([did, bridged]),
    );

    await seedFollow(scope, { remoteActorUri: did, direction: 'outbound', status: 'accepted' });

    expect(await findUnrequestedAuthors('custom_feed', [did, bridged])).toEqual(new Set());
  });

  it('counts only an accepted follow, and only for what syncs on its own', async () => {
    await seedFollow(scope, {
      remoteActorUri: ACTOR_URI,
      direction: 'outbound',
      status: 'pending',
    });

    expect(await findUnrequestedAuthors('discovery_backfill', [ACTOR_URI])).toEqual(
      new Set([ACTOR_URI]),
    );
    expect(await findUnrequestedAuthors('requested_profile', [ACTOR_URI])).toEqual(new Set());
    expect(await findUnrequestedAuthors('reply_dependency', [ACTOR_URI])).toEqual(new Set());
  });
});
