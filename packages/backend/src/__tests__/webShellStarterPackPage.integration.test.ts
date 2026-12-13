import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { eq } from 'drizzle-orm';

/**
 * `/starter-packs/<id>` as a search engine reads it (its own page: title, description,
 * canonical, `CollectionPage` JSON-LD, the accounts it names), and the real 404 of a
 * starter pack, a list or an event whose id names nothing (an app screen with a 200
 * was a soft 404).
 */
const { summaries, seo } = vi.hoisted(() => ({ summaries: vi.fn(), seo: vi.fn() }));

vi.mock('../services/posts/PostHydrationService', () => ({
  postHydrationService: { hydratePosts: vi.fn() },
  resolveUserSummaries: summaries,
  isFallbackUserSummary: () => false,
}));

vi.mock('../services/webshell/postPageAuthorPolicy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/webshell/postPageAuthorPolicy')>()),
  authorSeoPolicy: seo,
}));

import { config } from '../config';
import webShellRoutes from '../routes/webShell.routes';
import { closePostgres, connectPostgres, getDb } from '../db/postgres';
import { accountLists, starterPackMembers, starterPacks } from '../db/schema/lists';

const OWNER = 'starter-pack-page-owner';
const MEMBERS = ['sp-member-a', 'sp-member-b', 'sp-member-c'];
const host = new URL(config.web.origin).hostname;
const PARTS_TYPE = 'application/vnd.bloom.document+json';

function makeApp() {
  const app = express();
  app.use('/', webShellRoutes);
  app.use((_req, res) => res.status(299).send('next'));
  return app;
}

function jsonLd(html: string): Record<string, unknown> | undefined {
  const match = /<script[^>]*type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html);
  return match ? (JSON.parse(match[1]) as Record<string, unknown>) : undefined;
}

const user = (id: string, username: string, displayName: string) => [
  id,
  { user: { id, username, name: { displayName } } },
];

describe('webShell starter pack page (integration)', () => {
  let packId: string;
  let thinPackId: string;
  let listId: string;

  beforeAll(async () => {
    await connectPostgres();
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('no network in this suite'));
    const db = getDb();
    const [pack] = await db
      .insert(starterPacks)
      .values({ ownerOxyUserId: OWNER, name: 'Designers', description: 'People who draw things.' })
      .returning({ id: starterPacks.id });
    packId = pack.id;
    await db
      .insert(starterPackMembers)
      .values(MEMBERS.map((oxyUserId, position) => ({ packId, oxyUserId, position })));
    const [thin] = await db
      .insert(starterPacks)
      .values({ ownerOxyUserId: OWNER, name: 'Just one' })
      .returning({ id: starterPacks.id });
    thinPackId = thin.id;
    await db
      .insert(starterPackMembers)
      .values({ packId: thinPackId, oxyUserId: MEMBERS[0], position: 0 });
    const [list] = await db
      .insert(accountLists)
      .values({ ownerOxyUserId: OWNER, title: 'Friends', isPublic: false })
      .returning({ id: accountLists.id });
    listId = list.id;
  });

  afterAll(async () => {
    const db = getDb();
    await db.delete(starterPacks).where(eq(starterPacks.ownerOxyUserId, OWNER));
    await db.delete(accountLists).where(eq(accountLists.ownerOxyUserId, OWNER));
    vi.restoreAllMocks();
    await closePostgres();
  });

  beforeEach(() => {
    summaries.mockResolvedValue(
      new Map([
        user(OWNER, 'nate', 'Nate'),
        user(MEMBERS[0], 'ana', 'Ana'),
        user(MEMBERS[1], 'bo', 'Bo'),
        user(MEMBERS[2], 'cy', 'Cy'),
      ] as [string, unknown][]),
    );
    seo.mockResolvedValue({ visible: true, indexable: true, adult: false });
  });

  it('serves a pack with its title, canonical, JSON-LD and the accounts it names, indexable', async () => {
    const res = await request(makeApp()).get(`/starter-packs/${packId}`).set('Host', host);

    expect(res.status).toBe(200);
    const url = `${config.web.origin}/starter-packs/${packId}`;
    expect(res.text).toContain('Designers by Nate · Starter pack on Mention</title>');
    expect(res.text).toContain(`rel="canonical" href="${url}"`);
    expect(res.text).toContain('People who draw things.');
    expect(res.text).not.toContain('noindex');
    expect(res.text).toContain('href="/@ana"');
    expect(res.headers['cache-control']).toContain('s-maxage=300');
    expect(jsonLd(res.text)).toMatchObject({
      '@type': 'CollectionPage',
      name: 'Designers',
      url,
      author: { '@type': 'Person', name: 'Nate', url: `${config.web.origin}/@nate` },
      mainEntity: {
        '@type': 'ItemList',
        numberOfItems: 3,
        itemListElement: [
          { position: 1, name: 'Ana', url: `${config.web.origin}/@ana` },
          { position: 2, name: 'Bo' },
          { position: 3, name: 'Cy' },
        ],
      },
    });
  });

  it("writes a federated account's address with its `@` literal, never `%40`", async () => {
    summaries.mockResolvedValue(
      new Map([
        user(OWNER, 'nate@remote.example', 'Nate'),
        user(MEMBERS[0], 'truthout.org@bsky.social', 'Truthout'),
      ] as [string, unknown][]),
    );

    const res = await request(makeApp()).get(`/starter-packs/${packId}`).set('Host', host);

    expect(res.text).not.toContain('%40');
    expect(res.text).toContain('href="/@truthout.org@bsky.social"');
    expect(res.text).toContain('href="/@nate@remote.example"');
    expect(jsonLd(res.text)).toMatchObject({
      author: { url: `${config.web.origin}/@nate@remote.example` },
      mainEntity: {
        itemListElement: [{ url: `${config.web.origin}/@truthout.org@bsky.social` }],
      },
    });
  });

  it('answers the Bloom Worker with the same page as document parts', async () => {
    const res = await request(makeApp())
      .get(`/starter-packs/${packId}`)
      .set('Host', host)
      .set('X-Bloom-Document', 'parts');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain(PARTS_TYPE);
    const body = JSON.parse(res.text) as { document: string; head: string; body: string };
    expect(body.document).toBe('page');
    expect(body.head).toContain('data-bloom-head="server"');
    expect(body.head).toContain('"@type":"CollectionPage"');
    expect(body.body).toContain('href="/@bo"');
  });

  it('keeps a thin pack, or one whose owner opted out, out of search engines', async () => {
    const thin = await request(makeApp()).get(`/starter-packs/${thinPackId}`).set('Host', host);
    expect(thin.status).toBe(200);
    expect(thin.text).toContain('noindex,follow');

    seo.mockResolvedValue({ visible: true, indexable: false, adult: false });
    const optedOut = await request(makeApp()).get(`/starter-packs/${packId}`).set('Host', host);
    expect(optedOut.status).toBe(200);
    expect(optedOut.text).toContain('noindex,follow');
  });

  it('is a 404 for a pack, a list or an event that does not exist', async () => {
    const app = makeApp();
    for (const path of [
      '/starter-packs/no-such-pack',
      '/lists/no-such-list',
      '/events/no-such-post',
    ]) {
      const res = await request(app).get(path).set('Host', host).set('X-Bloom-Document', 'parts');
      expect(res.status, path).toBe(404);
      expect(res.headers['cache-control'], path).toBe('no-store');
      const body = JSON.parse(res.text) as { document: string; head: string };
      expect(body.document, path).toBe('page');
      expect(body.head, path).toContain('noindex');
    }
  });

  it('leaves the app its own screens: an existing list, the create forms, the API host', async () => {
    const app = makeApp();
    for (const path of [`/lists/${listId}`, '/lists/create', '/starter-packs/create']) {
      expect((await request(app).get(path).set('Host', host)).status, path).toBe(299);
    }
    const api = await request(app)
      .get(`/starter-packs/${packId}`)
      .set('Host', new URL(config.web.apiOrigin).hostname);
    expect(api.status).toBe(299);
  });

  it('asks for a retry when the pack cannot be read', async () => {
    seo.mockRejectedValue(new Error('Oxy is down'));
    const res = await request(makeApp()).get(`/starter-packs/${packId}`).set('Host', host);
    expect(res.status).toBe(503);
    expect(res.headers['retry-after']).toBe('60');
  });
});
