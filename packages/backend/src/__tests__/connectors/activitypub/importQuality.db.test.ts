/**
 * The import quality switch over a real outbox sync (mocked network, real
 * rows): what each mode stores, and what it measures. Every note is synthetic.
 */

import { PassThrough } from 'node:stream';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { asc, like } from 'drizzle-orm';

import { closePostgres, connectPostgres, getDb } from '../../../db/postgres';
import { posts } from '../../../db/schema/posts';
import { findPostRecords } from '../../../db/posts/postRepository';
import { clearFederationScope, federationScope } from '../../helpers/federationFixtures';

const scope = federationScope('import-quality');

const mocks = vi.hoisted(() => ({ safeFetch: vi.fn() }));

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
vi.mock('../../../services/serviceRegistry', () => ({
  getPostCreator: () => ({ create: vi.fn() }),
  registerPostFederator: vi.fn(),
  registerPostCreator: vi.fn(),
  getPostFederator: vi.fn(),
}));

import { config } from '../../../config';
import { outboxSyncService } from '../../../connectors/activitypub/outbox.service';
import { metrics } from '../../../utils/metrics';

const ACTOR_URI = `${scope.origin}/users/painter`;
const OUTBOX_URL = `${ACTOR_URI}/outbox`;
const PAGE_URL = `${ACTOR_URI}/outbox?page=true`;
const federation = config.federation as {
  discoveryAdmission: string;
  importQuality: string;
};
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

/** A drawing without a caption, a written post, and an empty one. */
const PAGE = [
  create('drawing', {
    content: '',
    attachment: [
      { type: 'Document', mediaType: 'image/png', url: `${scope.origin}/media/drawing.png` },
    ],
  }),
  create('words', {
    content: '<p>The tide came in while we were still drawing on the sand.</p>',
  }),
  create('empty', { content: '<p>🫂</p>' }),
];

/** The ids of the notes stored after a sync, on probation unless said otherwise. */
async function sync(filterContent = true): Promise<string[]> {
  await outboxSyncService.syncOutboxPostsDetailed(
    {
      uri: ACTOR_URI,
      acct: 'painter@remote.example',
      outboxUrl: OUTBOX_URL,
      oxyUserId: 'oxy_painter',
    },
    { limit: 10, maxPages: 1, filterContent, importReason: 'discovery_backfill' },
  );
  const stored = await findPostRecords(like(posts.federationActivityId, `${ACTOR_URI}/%`), {
    orderBy: [asc(posts.federationActivityId)],
  });
  return stored.map((post) => post.federation?.activityId?.split('/').at(-1) ?? '');
}

const measured = () =>
  metrics
    .getSeries('federation_import_quality_total')
    .map(({ labels, sum }) => ({ ...labels, sum }))
    .sort((a, b) => String(a.reason).localeCompare(String(b.reason)));

beforeAll(async () => {
  await connectPostgres();
});

let page = PAGE;

beforeEach(() => {
  page = PAGE;
  metrics.reset();
  mocks.safeFetch.mockImplementation(async (url: string) => {
    const body =
      url === OUTBOX_URL
        ? { type: 'OrderedCollection', totalItems: page.length, first: PAGE_URL }
        : url === PAGE_URL
          ? { type: 'OrderedCollectionPage', id: PAGE_URL, orderedItems: page }
          : undefined;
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
  Object.assign(federation, defaults);
  await getDb()
    .delete(posts)
    .where(like(posts.federationActivityId, `${ACTOR_URI}/%`));
  await clearFederationScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

describe('FEDERATION_IMPORT_QUALITY', () => {
  it('ships measuring only', () => {
    expect(defaults).toMatchObject({ discoveryAdmission: 'enforce', importQuality: 'shadow' });
  });

  it('shadow stores what the text screen stored, and counts both answers', async () => {
    expect(await sync()).toEqual(['words']);
    expect(measured()).toEqual([
      { mode: 'shadow', reason: 'keep', text_screen: 'junk', sum: 1 },
      { mode: 'shadow', reason: 'keep', text_screen: 'keep', sum: 1 },
      { mode: 'shadow', reason: 'no_content', text_screen: 'junk', sum: 1 },
    ]);
  });

  it('counts a note once: not again when the page is read after it was stored', async () => {
    await sync();
    metrics.reset();
    await sync();
    // The two the screen dropped are not stored, so they are judged again.
    expect(measured()).toEqual([
      { mode: 'shadow', reason: 'keep', text_screen: 'junk', sum: 1 },
      { mode: 'shadow', reason: 'no_content', text_screen: 'junk', sum: 1 },
    ]);
  });

  it.each([
    ['on probation', true],
    ['of a followed account', false],
  ])('never stores or measures an oversized note %s', async (_account, filterContent) => {
    const over = `<p>${'word '.repeat(config.federation.maxContentLength / 5)}</p>`;
    page = [
      create('body', { content: over }),
      create('translated', { content: '', contentMap: { en: over } }),
      create('warned', { content: '<p>Short.</p>', summary: over }),
      PAGE[1],
    ];
    expect(await sync(filterContent)).toEqual(['words']);
    expect(measured().reduce((total, series) => total + series.sum, 0)).toBe(filterContent ? 1 : 0);
  });

  it('off stores the same and measures nothing', async () => {
    federation.importQuality = 'off';
    expect(await sync()).toEqual(['words']);
    expect(measured()).toEqual([]);
  });

  it('enforce lets the judge decide: the drawing is stored', async () => {
    federation.importQuality = 'enforce';
    expect(await sync()).toEqual(['drawing', 'words']);
    expect(measured()).toEqual([
      { mode: 'enforce', reason: 'keep', text_screen: 'not_run', sum: 2 },
      { mode: 'enforce', reason: 'no_content', text_screen: 'not_run', sum: 1 },
    ]);
  });

  it('keeps a followed account outside the discovery screen even under enforcement', async () => {
    federation.importQuality = 'enforce';
    expect(await sync(false)).toEqual(['drawing', 'empty', 'words']);
    expect(measured()).toEqual([]);
  });

  it('drops nothing while discovery admission only measures', async () => {
    federation.discoveryAdmission = 'shadow';
    federation.importQuality = 'enforce';
    expect(await sync()).toEqual(['drawing', 'empty', 'words']);
  });
});
