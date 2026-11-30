/**
 * The sitemaps are built in one pass by a scheduled one-shot task and only READ
 * by requests.
 *
 * Each child sitemap used to be built on demand by a query that read the whole
 * eligible half of `posts` to keep one bucket in 64 (~30 s for a profile
 * shard, ~18 s for a post shard in production), and a crawler walking the index
 * rebuilt them at ~50 an hour — 70% of Mention's database load (#1160).
 *
 * Asserted against real post rows:
 *  - before any build, every sitemap URL answers 503 and nothing reaches Oxy
 *    (and so nothing reached the database's sitemap reads either: the build is
 *    the only caller of both);
 *  - `buildAllSitemaps` lists a public post and its author, and leaves out a
 *    private post and an author Oxy does not return;
 *  - a shard the catalog does not list is a 404, not a build;
 *  - a fresh catalog is not rebuilt by the job;
 *  - only Mention's own posts are listed, never a federated copy, with their
 *    images and an honest lastmod;
 *  - remote profiles are listed from their actor rows, once per account, at
 *    their Oxy handle and with no Oxy call, unless their origin opted out.
 *
 * Redis is replaced by an in-memory store: `__tests__/setup.ts` mocks the real
 * client as never ready, which would make every read a miss.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createHash } from 'node:crypto';
import { PostType, PostVisibility } from '@mention/shared-types';

const { serviceRequest, store } = vi.hoisted(() => ({
  serviceRequest: vi.fn(),
  store: new Map<string, unknown>(),
}));

vi.mock('../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({ serviceRequest }),
}));

vi.mock('../utils/cache', () => ({
  createCache: () => ({
    get: async (key: string) => store.get(key),
    getMany: async (keys: string[]) => keys.map((key) => store.get(key)),
    has: async (key: string) => store.has(key),
    // A real round trip's latency: with an instant write the build's own
    // awaits never yield long enough to expose a stream that ends early.
    set: async (key: string, value: unknown) => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      store.set(key, value);
    },
    setMany: async (entries: Iterable<readonly [string, unknown]>) => {
      for (const [key, value] of entries) store.set(key, value);
    },
    delete: async (keys: string[]) => {
      for (const key of keys) store.delete(key);
    },
    getOrCompute: async <T>(key: string, compute: () => Promise<T>): Promise<T> => {
      if (store.has(key)) return store.get(key) as T;
      const value = await compute();
      store.set(key, value);
      return value;
    },
  }),
}));

import webShellRoutes from '../routes/webShell.routes';
import { config } from '../config';
import { eq, sql } from 'drizzle-orm';
import { closePostgres, connectPostgres, getDb } from '../db/postgres';
import { federatedActors, posts, userSettings } from '../db/schema';
import {
  SITEMAP_BUCKET_COUNT,
  buildAllSitemaps,
  buildSitemapsIfDue,
  sitemapsAreDue,
} from '../services/webshell/seoSitemap';
import { clearPostScope, postScope, seedPost } from './helpers/postFixtures';

const scope = postScope('seo-sitemap-build');
const AUTHOR = scope.user('author');
const HIDDEN = scope.user('hidden');
const OPTED_OUT = scope.user('opted-out');
const FEDERATED = scope.user('federated');

function bucketOf(value: string): string {
  return (
    Number.parseInt(createHash('md5').update(value).digest('hex').slice(0, 8), 16) %
    SITEMAP_BUCKET_COUNT
  )
    .toString(16)
    .padStart(2, '0');
}

function makeApp() {
  const app = express();
  app.use('/', webShellRoutes);
  return app;
}

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(() => {
  store.clear();
  serviceRequest.mockReset();
  // Oxy answers for every requested author except HIDDEN, as its bulk endpoint
  // omits an account that is not publicly discoverable.
  serviceRequest.mockImplementation(
    async (_method: string, _url: string, body: { ids: string[] }) =>
      body.ids
        .filter((id) => id !== HIDDEN)
        .map((id) => ({
          id,
          // The sitemap is instance-wide: a handle derived from the whole id
          // cannot collide with another file's author.
          username: id === AUTHOR ? 'sitemapauthor' : `u-${id}`,
          name: { displayName: 'A' },
        })),
  );
});

afterEach(async () => {
  await clearPostScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

describe('SEO sitemaps', () => {
  it('never builds a sitemap on a request', async () => {
    const app = makeApp();

    const index = await request(app).get('/sitemap.xml');
    const shard = await request(app).get('/sitemaps/posts-00-0.xml');

    expect(index.status).toBe(503);
    expect(index.headers['retry-after']).toBe('900');
    expect(shard.status).toBe(503);
    expect(serviceRequest).not.toHaveBeenCalled();
  });

  it('builds every sitemap in one pass and serves them from the cache', async () => {
    const listed = await seedPost(scope, {
      oxyUserId: AUTHOR,
      authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
    });
    const privatePost = await seedPost(scope, {
      oxyUserId: AUTHOR,
      authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
      visibility: PostVisibility.PRIVATE,
    });
    const hidden = await seedPost(scope, {
      oxyUserId: HIDDEN,
      authorship: [{ oxyUserId: HIDDEN, role: 'owner', status: 'accepted' }],
    });

    const report = await buildAllSitemaps();
    expect(report.postRows).toBeGreaterThanOrEqual(2);
    // Bulk resolution only: 100 authors per Oxy call, never one per profile.
    expect(
      serviceRequest.mock.calls.every(
        ([method, url]) => method === 'POST' && url === '/users/by-ids',
      ),
    ).toBe(true);

    const app = makeApp();
    const index = await request(app).get('/sitemap.xml');
    expect(index.status).toBe(200);
    // The build is finished when it returns: postgres.js does not await the
    // cursor callback for the final batch, and a build that returned early
    // listed a bucket twice and kept adding shards to the catalog afterwards.
    const shards = [...index.text.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1]);
    expect(new Set(shards).size).toBe(shards.length);
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect((await request(app).get('/sitemap.xml')).text).toBe(index.text);
    expect(index.headers['last-modified']).toBeTruthy();
    expect(index.text).toContain(
      `https://mention.earth/sitemaps/profiles-${bucketOf(AUTHOR)}-0.xml`,
    );
    expect(index.text).toContain(
      `https://mention.earth/sitemaps/posts-${bucketOf(listed.id)}-0.xml`,
    );

    const postShard = await request(app).get(`/sitemaps/posts-${bucketOf(listed.id)}-0.xml`);
    expect(postShard.status).toBe(200);
    expect(postShard.headers['content-type']).toContain('application/xml');
    expect(postShard.headers['cache-control']).toContain('s-maxage=21600');
    expect(postShard.text).toContain(`https://mention.earth/p/${listed.id}`);
    expect(postShard.text).not.toContain(privatePost.id);

    const hiddenShard = await request(app).get(`/sitemaps/posts-${bucketOf(hidden.id)}-0.xml`);
    expect(hiddenShard.text).not.toContain(hidden.id);

    const profileShard = await request(app).get(`/sitemaps/profiles-${bucketOf(AUTHOR)}-0.xml`);
    expect(profileShard.status).toBe(200);
    expect(profileShard.text).toContain('https://mention.earth/@sitemapauthor');

    // A revalidating crawler gets a 304 without the body.
    const revalidated = await request(app)
      .get(`/sitemaps/posts-${bucketOf(listed.id)}-0.xml`)
      .set('If-None-Match', postShard.headers.etag);
    expect(revalidated.status).toBe(304);

    // A page the catalog does not list is a cheap 404, never a build.
    const callsBefore = serviceRequest.mock.calls.length;
    const absent = await request(app).get(`/sitemaps/posts-${bucketOf(listed.id)}-7.xml`);
    expect(absent.status).toBe(404);
    expect(serviceRequest.mock.calls.length).toBe(callsBefore);
  });

  it('lists an original, never the boosts that repeat it', async () => {
    const original = await seedPost(scope, {
      oxyUserId: AUTHOR,
      authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
    });
    const repost = await seedPost(scope, {
      oxyUserId: AUTHOR,
      authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
      type: PostType.REPOST,
      boostOf: original.id,
    });

    await buildAllSitemaps();

    const app = makeApp();
    const originalShard = await request(app).get(`/sitemaps/posts-${bucketOf(original.id)}-0.xml`);
    expect(originalShard.text).toContain(`https://mention.earth/p/${original.id}`);
    const repostShard = await request(app).get(`/sitemaps/posts-${bucketOf(repost.id)}-0.xml`);
    expect(repostShard.text).not.toContain(repost.id);
  });

  it('leaves out every post and the profile of an author who opted out of search engines', async () => {
    await getDb()
      .insert(userSettings)
      .values({ oxyUserId: OPTED_OUT, privacySearchEngineIndexing: false });
    try {
      const listed = await seedPost(scope, {
        oxyUserId: AUTHOR,
        authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
      });
      const optedOut = await seedPost(scope, {
        oxyUserId: OPTED_OUT,
        authorship: [{ oxyUserId: OPTED_OUT, role: 'owner', status: 'accepted' }],
      });

      await buildAllSitemaps();

      const app = makeApp();
      const listedShard = await request(app).get(`/sitemaps/posts-${bucketOf(listed.id)}-0.xml`);
      expect(listedShard.text).toContain(`https://mention.earth/p/${listed.id}`);
      const optedOutShard = await request(app).get(
        `/sitemaps/posts-${bucketOf(optedOut.id)}-0.xml`,
      );
      expect(optedOutShard.text).not.toContain(optedOut.id);
      const profileShard = await request(app).get(
        `/sitemaps/profiles-${bucketOf(OPTED_OUT)}-0.xml`,
      );
      expect(profileShard.text).not.toContain(`/@u-${OPTED_OUT}<`);
      // The opted-out author was never even resolved for a profile entry.
      const resolved = serviceRequest.mock.calls.flatMap(
        ([, , body]) => (body as { ids: string[] }).ids,
      );
      expect(resolved).not.toContain(OPTED_OUT);
    } finally {
      await getDb().delete(userSettings).where(eq(userSettings.oxyUserId, OPTED_OUT));
    }
  });

  it('leaves out a federated author whose origin did not opt in to indexing', async () => {
    // An ActivityPub actor that never sent `indexable: true` — Mastodon's rule.
    const actorUri = `https://origin.example/users/${FEDERATED}`;
    await getDb()
      .insert(federatedActors)
      .values({
        uri: actorUri,
        username: FEDERATED,
        domain: 'origin.example',
        acct: `${FEDERATED}@origin.example`,
        oxyUserId: FEDERATED,
      });
    try {
      const listed = await seedPost(scope, {
        oxyUserId: AUTHOR,
        authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
      });
      const post = await seedPost(scope, {
        oxyUserId: FEDERATED,
        authorship: [{ oxyUserId: FEDERATED, role: 'owner', status: 'accepted' }],
      });

      await buildAllSitemaps();

      const app = makeApp();
      // The opt-out is the author's own, not anyone else's.
      const listedShard = await request(app).get(`/sitemaps/posts-${bucketOf(listed.id)}-0.xml`);
      expect(listedShard.text).toContain(listed.id);
      const shard = await request(app).get(`/sitemaps/posts-${bucketOf(post.id)}-0.xml`);
      expect(shard.text).not.toContain(post.id);
      const resolved = serviceRequest.mock.calls.flatMap(
        ([, , body]) => (body as { ids: string[] }).ids,
      );
      expect(resolved).not.toContain(FEDERATED);
      // Nor its profile: the page serves it `noindex`, by the same rule.
      const profiles = await request(app).get('/sitemaps/profiles-00-0.xml');
      expect(profiles.text).not.toContain(`/@${FEDERATED}@origin.example`);
    } finally {
      await getDb().delete(federatedActors).where(eq(federatedActors.uri, actorUri));
    }
  });

  describe('remote profiles', () => {
    const origin = `https://${scope.name}.remote.example`;
    const handleOf = (local: string) => `${local}@${scope.name}.remote.example`;

    /** An actor row; the defaults are an account its origin lets search engines index. */
    async function seedActor(local: string, values: Partial<typeof federatedActors.$inferInsert>) {
      await getDb()
        .insert(federatedActors)
        .values({
          uri: `${origin}/users/${local}`,
          username: local,
          domain: `${scope.name}.remote.example`,
          acct: handleOf(local),
          networkAcct: handleOf(local),
          oxyUserId: scope.user(local),
          discoverable: true,
          indexable: true,
          ...values,
        });
    }

    async function seedRemotePost(local: string) {
      return seedPost(scope, {
        oxyUserId: scope.user(local),
        authorship: [{ oxyUserId: scope.user(local), role: 'owner', status: 'accepted' }],
        federation: {
          activityId: `${origin}/activities/${local}`,
          url: `${origin}/@${local}/1`,
          actorUri: `${origin}/users/${local}`,
        },
      });
    }

    async function profileSitemap(): Promise<string> {
      await buildAllSitemaps();
      const app = makeApp();
      const index = await request(app).get('/sitemap.xml');
      const shards = [...index.text.matchAll(/<loc>([^<]+\/profiles-[^<]+)<\/loc>/g)].map(
        (match) => new URL(match[1]).pathname,
      );
      const bodies = await Promise.all(shards.map((path) => request(app).get(path)));
      return bodies.map((body) => body.text).join('');
    }

    afterEach(async () => {
      await getDb()
        .delete(federatedActors)
        .where(sql`${federatedActors.uri} like ${`${origin}/%`}`);
    });

    it('lists an indexable account once, at its Oxy handle, without asking Oxy', async () => {
      await seedActor('listed', {});
      // A second transport of the same person: one URL, not two.
      await seedActor('listed-mirror', {
        oxyUserId: scope.user('listed'),
        networkAcct: handleOf('listed'),
      });
      const post = await seedRemotePost('listed');

      const xml = await profileSitemap();

      const url = `https://mention.earth/@${handleOf('listed')}`;
      expect(xml.split(`<loc>${url}</loc>`)).toHaveLength(2);
      expect(xml).toContain(`<lastmod>${post.createdAt.toISOString()}</lastmod>`);
      const resolved = serviceRequest.mock.calls.flatMap(
        ([, , body]) => (body as { ids: string[] }).ids,
      );
      expect(resolved).not.toContain(scope.user('listed'));
    });

    it('leaves out an account its origin keeps out of search engines, by any of its rows', async () => {
      await seedActor('silent', { indexable: null });
      await seedActor('hidden', { discoverable: false });
      await seedActor('members', { protocol: 'atproto', indexable: null, requiresSignIn: true });
      await seedActor('split', {});
      // The same person through another transport that opted out.
      await seedActor('split-mirror', { oxyUserId: scope.user('split'), indexable: false });
      await seedActor('gone', { suspended: true });
      // Opted out on Mention itself, as the page's policy also reads.
      await seedActor('unlisted', {});
      await getDb()
        .insert(userSettings)
        .values({ oxyUserId: scope.user('unlisted'), privacySearchEngineIndexing: false });
      const locals = ['silent', 'hidden', 'members', 'split', 'gone', 'unlisted'];
      try {
        for (const local of locals) await seedRemotePost(local);

        const xml = await profileSitemap();

        for (const local of locals) expect(xml).not.toContain(`/@${handleOf(local)}<`);
      } finally {
        await getDb()
          .delete(userSettings)
          .where(eq(userSettings.oxyUserId, scope.user('unlisted')));
      }
    });

    it('leaves out an account with no eligible stored post, or no Oxy handle', async () => {
      await seedActor('quiet', {});
      await seedActor('private', {});
      await seedPost(scope, {
        oxyUserId: scope.user('private'),
        authorship: [{ oxyUserId: scope.user('private'), role: 'owner', status: 'accepted' }],
        visibility: PostVisibility.PRIVATE,
      });
      await seedActor('unlinked', { networkAcct: null });
      await seedRemotePost('unlinked');

      const xml = await profileSitemap();

      expect(xml).not.toContain(`/@${handleOf('quiet')}<`);
      expect(xml).not.toContain(`/@${handleOf('private')}<`);
      expect(xml).not.toContain(`/@${handleOf('unlinked')}<`);
    });
  });

  it("lists only Mention's own posts, never a federated copy", async () => {
    const local = await seedPost(scope, {
      oxyUserId: AUTHOR,
      authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
    });
    // A copy of a post on another server, by an author with no opt-out at all.
    const copy = await seedPost(scope, {
      oxyUserId: FEDERATED,
      authorship: [{ oxyUserId: FEDERATED, role: 'owner', status: 'accepted' }],
      federation: {
        activityId: `https://origin.example/activities/${scope.name}`,
        url: `https://origin.example/@${FEDERATED}/1`,
      },
    });

    await buildAllSitemaps();

    const app = makeApp();
    const shard = await request(app).get(`/sitemaps/posts-${bucketOf(local.id)}-0.xml`);
    expect(shard.text).toContain(`https://mention.earth/p/${local.id}`);
    expect(shard.text).not.toContain(copy.id);
    // Its author was never even resolved for a profile entry.
    const resolved = serviceRequest.mock.calls.flatMap(
      ([, , body]) => (body as { ids: string[] }).ids,
    );
    expect(resolved).not.toContain(FEDERATED);
  });

  it("states a post's images and when its page last changed, not its last counter write", async () => {
    const createdAt = new Date('2026-09-01T10:00:00.000Z');
    const listed = await seedPost(scope, {
      oxyUserId: AUTHOR,
      authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
      createdAt,
      content: {
        variants: [{ source: 'author', text: 'with a picture', tag: 'en' }],
        media: [{ id: 'sitemap-image-file', type: 'image', alt: 'A dog' }],
      },
    });
    // A like bumps `updated_at`; the page itself did not change.
    await getDb().update(posts).set({ statsLikesCount: 1 }).where(eq(posts.id, listed.id));

    await buildAllSitemaps();

    const app = makeApp();
    const shard = await request(app).get(`/sitemaps/posts-${bucketOf(listed.id)}-0.xml`);
    expect(shard.text).toContain(
      `<loc>https://mention.earth/p/${listed.id}</loc><lastmod>${createdAt.toISOString()}</lastmod><image:image><image:loc>`,
    );
    expect(shard.text).toContain('sitemap-image-file');
    const index = await request(app).get('/sitemap.xml');
    expect(index.text).toMatch(/<\/loc><lastmod>[0-9T:.Z-]+<\/lastmod><\/sitemap>/);
  });

  it('leaves out a post behind a content warning, which its own page serves noindex', async () => {
    const warned = await seedPost(scope, {
      oxyUserId: AUTHOR,
      authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
    });
    await getDb()
      .update(posts)
      .set({ federationSpoilerText: 'Spoiler: the ending' })
      .where(eq(posts.id, warned.id));
    const plain = await seedPost(scope, {
      oxyUserId: AUTHOR,
      authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
    });

    await buildAllSitemaps();

    const app = makeApp();
    const warnedShard = await request(app).get(`/sitemaps/posts-${bucketOf(warned.id)}-0.xml`);
    expect(warnedShard.text).not.toContain(warned.id);
    const plainShard = await request(app).get(`/sitemaps/posts-${bucketOf(plain.id)}-0.xml`);
    expect(plainShard.text).toContain(`https://mention.earth/p/${plain.id}`);
  });

  it('still lists the profile of an author whose every post is behind a content warning', async () => {
    const warned = await seedPost(scope, {
      oxyUserId: AUTHOR,
      authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
    });
    await getDb()
      .update(posts)
      .set({ federationSpoilerText: 'Spoiler: the ending' })
      .where(eq(posts.id, warned.id));

    await buildAllSitemaps();

    const app = makeApp();
    // The post is left out, the profile is not: the warning gates one page, never the author.
    const postShard = await request(app).get(`/sitemaps/posts-${bucketOf(warned.id)}-0.xml`);
    expect(postShard.text).not.toContain(warned.id);
    const profileShard = await request(app).get(`/sitemaps/profiles-${bucketOf(AUTHOR)}-0.xml`);
    expect(profileShard.text).toContain('https://mention.earth/@sitemapauthor');
  });

  describe('IndexNow', () => {
    const KEY = '0123456789abcdef0123456789abcdef';
    const indexNow = config.indexNow as { key?: string };
    const configured = indexNow.key;
    let submitted: string[][];

    beforeEach(() => {
      submitted = [];
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
        expect(String(url)).toBe('https://api.indexnow.org/indexnow');
        const body = JSON.parse(String(init?.body)) as { key: string; urlList: string[] };
        expect(body.key).toBe(KEY);
        submitted.push(body.urlList);
        return new Response(null, { status: 202 });
      });
    });

    afterEach(() => {
      indexNow.key = configured;
      vi.mocked(globalThis.fetch).mockRestore();
    });

    it('sends every listed URL once, then only what changed, and nothing without a key', async () => {
      indexNow.key = undefined;
      await seedPost(scope, {
        oxyUserId: AUTHOR,
        authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
      });
      expect((await buildAllSitemaps()).indexNow).toBeUndefined();
      expect(submitted).toEqual([]);

      // The first build with a key: everything listed, including what was
      // listed before IndexNow existed.
      indexNow.key = KEY;
      const baseline = await buildAllSitemaps();
      expect(baseline.indexNow).toMatchObject({ baseline: true, failed: 0 });
      expect(submitted.flat()).toContain('https://mention.earth/@sitemapauthor');

      // Nothing of ours changed: none of it is sent again. (The database is
      // shared with suites running beside this one, so only our URLs are read.)
      submitted = [];
      const idle = await buildAllSitemaps();
      expect(idle.indexNow).toMatchObject({ baseline: false });
      expect(submitted.flat()).not.toContain('https://mention.earth/@sitemapauthor');

      // A new post: its page, and its author's profile, whose lastmod moved.
      const fresh = await seedPost(scope, {
        oxyUserId: AUTHOR,
        authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
        createdAt: new Date(Date.now() + 60_000),
      });
      submitted = [];
      const next = await buildAllSitemaps();
      expect(next.indexNow).toMatchObject({ baseline: false, failed: 0 });
      expect(submitted.flat()).toEqual(
        expect.arrayContaining([
          `https://mention.earth/p/${fresh.id}`,
          'https://mention.earth/@sitemapauthor',
        ]),
      );
    });

    it('never fails the build when IndexNow is down', async () => {
      indexNow.key = KEY;
      vi.mocked(globalThis.fetch).mockImplementation(async () => {
        throw new Error('connection refused');
      });
      await seedPost(scope, {
        oxyUserId: AUTHOR,
        authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
      });

      const report = await buildAllSitemaps();

      expect(report.indexNow?.submitted).toBe(0);
      expect(report.indexNow?.failed).toBeGreaterThan(0);
      expect((await request(makeApp()).get('/sitemap.xml')).status).toBe(200);
    }, 60_000);
  });

  it('keeps the previous sitemaps when a build fails', async () => {
    await seedPost(scope, {
      oxyUserId: AUTHOR,
      authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
    });
    await buildAllSitemaps();
    const before = (await request(makeApp()).get('/sitemap.xml')).text;

    serviceRequest.mockRejectedValue(
      Object.assign(new Error('HTTP 429: Too Many Requests'), { status: 429 }),
    );
    await expect(buildAllSitemaps()).rejects.toThrow('HTTP 429');

    const after = await request(makeApp()).get('/sitemap.xml');
    expect(after.status).toBe(200);
    expect(after.text).toBe(before);
  });

  it('rebuilds only when the catalog is due', async () => {
    await seedPost(scope, {
      oxyUserId: AUTHOR,
      authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
    });

    expect(await sitemapsAreDue()).toBe(true);
    expect(await buildSitemapsIfDue()).not.toBeNull();
    expect(await sitemapsAreDue()).toBe(false);
    const callsAfterBuild = serviceRequest.mock.calls.length;
    expect(callsAfterBuild).toBeGreaterThan(0);

    // Fresh: a run is one cache read.
    expect(await buildSitemapsIfDue()).toBeNull();
    expect(serviceRequest.mock.calls.length).toBe(callsAfterBuild);

    // Due again seven hours later.
    expect(await buildSitemapsIfDue(Date.now() + 7 * 60 * 60 * 1000)).not.toBeNull();
  });
});
