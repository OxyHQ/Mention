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
 *  - a shard the catalog does not list is a 410, not a build, and so are the
 *    retired 64-bucket and numeric shard names;
 *  - a fresh catalog is not rebuilt by the job;
 *  - Mention's own posts are listed with their images and an honest lastmod;
 *  - no remote account's video is listed, and a remote profile or post only in
 *    the one bounded remote shard: the best-followed accounts with substantial
 *    public posts, each passing every check a remote page's robots read, within
 *    a cap, plus an offline seed list put through the same checks; the children
 *    an earlier build listed remote accounts in are gone;
 *  - hashtags count remote posts too, unless their origin or their author opted
 *    out, and are counted again once a day;
 *  - channels are listed with the profiles at `/@<handle>` (the `/c/` family is
 *    retired), hashtags once five posts of the last 180 days from three accounts
 *    carry them (the core topics always);
 *  - the internal test accounts (`@test`, `@test123`) are in no sitemap and no IndexNow
 *    submission, their posts and hashtag counts included.
 *
 * Redis is replaced by an in-memory store: `__tests__/setup.ts` mocks the real
 * client as never ready, which would make every read a miss.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { PostType, PostVisibility } from '@mention/shared-types';

const { serviceRequest, store, redis, balanceOf } = vi.hoisted(() => {
  const sets = new Map<string, Set<string>>();
  const strings = new Set<string>();
  const set = (key: string) => sets.get(key) ?? sets.set(key, new Set()).get(key)!;
  return {
    serviceRequest: vi.fn(),
    // CrowdSource's balance read (`ethosStanding.ts`): refused while scoring is off.
    balanceOf: vi.fn(),
    store: new Map<string, unknown>(),
    // The few commands the IndexNow set uses, in memory. Unready, as
    // `__tests__/setup.ts` leaves it, outside the IndexNow tests.
    redis: {
      sets,
      strings,
      client: {
        isReady: false,
        sAdd: async (key: string, members: string[]) => {
          for (const member of members) set(key).add(member);
        },
        sCard: async (key: string) => set(key).size,
        sPopCount: async (key: string, count: number) => {
          const popped = [...set(key)].slice(0, count);
          for (const member of popped) set(key).delete(member);
          return popped;
        },
        set: async (key: string) => {
          if (strings.has(key)) return null;
          strings.add(key);
          return 'OK';
        },
      },
    },
  };
});

// The real standing service; setup.ts doubles it for every other file.
vi.unmock('../services/accounts/ethosStanding');

vi.mock('../utils/redis', () => ({
  getRedisClient: () => redis.client,
  closeRedisConnection: vi.fn(async () => undefined),
  reportRedisConnectionFailure: vi.fn(),
}));

vi.mock('../services/moderation/crowdSourceClient', () => ({
  getCrowdSourceClient: () => ({ ethos: { balanceOf } }),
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
    getOrComputeEach: <T>(requests: { key: string; compute: () => Promise<T> }[]) =>
      requests.map(async ({ key, compute }) => {
        if (store.has(key)) return store.get(key) as T;
        const value = await compute();
        store.set(key, value);
        return value;
      }),
  }),
}));

import { CrowdSourceApiError } from '@crowdsource.you/core';
import webShellRoutes from '../routes/webShell.routes';
import { config } from '../config';
import { resetEthosStanding } from '../services/accounts/ethosStanding';
import { eq, sql } from 'drizzle-orm';
import { closePostgres, connectPostgres, getDb } from '../db/postgres';
import { federatedActors, posts, userSettings } from '../db/schema';
import {
  buildAllSitemaps,
  buildRemoteSitemaps,
  buildSitemapsIfDue,
  sitemapsAreDue,
  removedPostUrls,
  listedPostUrls,
  listedProfileUrls,
} from '../services/webshell/seoSitemap';
import {
  INDEXNOW_KEY,
  INDEXNOW_PENDING_KEY,
  queueIndexNow,
  queuePostForIndexNow,
} from '../services/webshell/indexNow';
import { flushIndexNow } from '../services/webshell/indexNowJob';
import { saveRemoteSitemapSeeds } from '../services/webshell/remoteSitemapSeeds';
import { SUBSTANTIAL_TEXT, clearPostScope, postScope, seedPost } from './helpers/postFixtures';

const scope = postScope('seo-sitemap-build');
const AUTHOR = scope.user('author');
const HIDDEN = scope.user('hidden');
const OPTED_OUT = scope.user('opted-out');
const FEDERATED = scope.user('federated');
const CHANNEL = scope.user('channel');
const ADULT = scope.user('adult');
const LOW_ETHOS = scope.user('low-ethos');
const TEST_ACCOUNT = scope.user('internal-test');
const TEST123_ACCOUNT = scope.user('internal-test123');
const LOOKALIKE = scope.user('internal-lookalike');

/** The handles of the internal test accounts, as Oxy spells them: one in mixed case. */
const internalHandles = new Map([
  [TEST_ACCOUNT, 'test'],
  [TEST123_ACCOUNT, 'Test123'],
  // Close, and not one of them.
  [LOOKALIKE, 'test1234'],
]);

/** Scoring off, as in production: CrowdSource refuses every balance read. */
function scoringOff() {
  balanceOf.mockRejectedValue(
    new CrowdSourceApiError({
      status: 503,
      code: 'service_unavailable',
      message: 'Ethos is not active',
    }),
  );
}

/** Scoring on: every account has the total it is given here, zero otherwise. */
function scoringOn(totals: Record<string, number>) {
  balanceOf.mockImplementation(async (id: string) => ({
    userId: id,
    total: totals[id] ?? 0,
    trustTier: 'new',
    reviewableByJury: true,
  }));
}

/**
 * Mention's own posts' first child sitemap for this month: posts are named by the month they were published
 * (`postPeriod`), and a post a test seeds without a date is published now.
 */
const POSTS_SHARD = `/sitemaps/posts-00-${new Date().toISOString().slice(0, 7)}-0.xml`;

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
  resetEthosStanding();
  balanceOf.mockReset();
  scoringOff();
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
          username: internalHandles.get(id) ?? (id === AUTHOR ? 'sitemapauthor' : `u-${id}`),
          name: { displayName: 'A' },
          ...(id === CHANNEL ? { kind: 'channel' } : {}),
          // Adult by what its Oxy profile says alone.
          ...(id === ADULT ? { bio: 'porn' } : {}),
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
    const shard = await request(app).get(POSTS_SHARD);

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
    expect(index.text).toContain(`https://mention.earth/sitemaps/profiles-00-0.xml`);
    expect(index.text).toContain(`https://mention.earth${POSTS_SHARD}`);

    const postShard = await request(app).get(POSTS_SHARD);
    expect(postShard.status).toBe(200);
    expect(postShard.headers['content-type']).toContain('application/xml');
    expect(postShard.headers['cache-control']).toContain('s-maxage=21600');
    expect(postShard.text).toContain(`https://mention.earth/p/${listed.id}`);
    expect(postShard.text).not.toContain(privatePost.id);

    const hiddenShard = await request(app).get(POSTS_SHARD);
    expect(hiddenShard.text).not.toContain(hidden.id);

    const profileShard = await request(app).get('/sitemaps/profiles-00-0.xml');
    expect(profileShard.status).toBe(200);
    expect(profileShard.text).toContain('https://mention.earth/@sitemapauthor');

    // A moderation appeal screen is a private decision: no sitemap names one.
    expect(index.text).not.toContain('/moderation');
    for (const path of [POSTS_SHARD, '/sitemaps/profiles-00-0.xml', '/sitemaps/static.xml']) {
      expect((await request(app).get(path)).text).not.toContain('/moderation');
    }

    // A revalidating crawler gets a 304 without the body.
    const revalidated = await request(app)
      .get(POSTS_SHARD)
      .set('If-None-Match', postShard.headers.etag);
    expect(revalidated.status).toBe(304);

    // A page the catalog does not list is retired: a cheap 410 with an empty
    // urlset, never a build. So are the 64-bucket names crawlers kept asking for
    // after the buckets were folded into one (`posts-32-1.xml`), and the
    // numeric names before them.
    const callsBefore = serviceRequest.mock.calls.length;
    for (const path of [
      '/sitemaps/posts-00-7.xml',
      '/sitemaps/posts-32-1.xml',
      '/sitemaps/profiles-29-0.xml',
      '/sitemaps/profiles-3.xml',
    ]) {
      const gone = await request(app).get(path);
      expect(gone.status).toBe(410);
      expect(gone.headers['content-type']).toContain('application/xml');
      expect(gone.text).toContain('<urlset');
      expect(gone.text).not.toContain('<url>');
    }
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
    const originalShard = await request(app).get(POSTS_SHARD);
    expect(originalShard.text).toContain(`https://mention.earth/p/${original.id}`);
    const repostShard = await request(app).get(POSTS_SHARD);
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
      const listedShard = await request(app).get(POSTS_SHARD);
      expect(listedShard.text).toContain(`https://mention.earth/p/${listed.id}`);
      const optedOutShard = await request(app).get(POSTS_SHARD);
      expect(optedOutShard.text).not.toContain(optedOut.id);
      const profileShard = await request(app).get('/sitemaps/profiles-00-0.xml');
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

  describe('an author whose Ethos is below zero', () => {
    async function seedBoth() {
      const fine = await seedPost(scope, {
        oxyUserId: AUTHOR,
        authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
      });
      const low = await seedPost(scope, {
        oxyUserId: LOW_ETHOS,
        authorship: [{ oxyUserId: LOW_ETHOS, role: 'owner', status: 'accepted' }],
      });
      return { fine, low };
    }

    async function listings() {
      const app = makeApp();
      return {
        posts: (await request(app).get(POSTS_SHARD)).text,
        profiles: (await request(app).get('/sitemaps/profiles-00-0.xml')).text,
        index: (await request(app).get('/sitemap.xml')).text,
      };
    }

    it('is left out of the profile and post sitemaps once scoring is on', async () => {
      scoringOn({ [LOW_ETHOS]: -3, [AUTHOR]: 10 });
      const { fine, low } = await seedBoth();

      await buildAllSitemaps();

      const { posts, profiles } = await listings();
      expect(posts).toContain(`https://mention.earth/p/${fine.id}`);
      expect(posts).not.toContain(low.id);
      expect(profiles).toContain('https://mention.earth/@sitemapauthor');
      expect(profiles).not.toContain(`/@u-${LOW_ETHOS}<`);
    });

    it('is read in one pass for every author, not once per profile entry', async () => {
      scoringOn({ [LOW_ETHOS]: -3 });
      await seedBoth();

      await buildAllSitemaps();

      const asked = balanceOf.mock.calls.map(([id]) => id);
      expect(asked.filter((id) => id === LOW_ETHOS)).toHaveLength(1);
      expect(asked.filter((id) => id === AUTHOR)).toHaveLength(1);
    });

    it('is not announced to IndexNow, while everyone else is', async () => {
      scoringOn({ [LOW_ETHOS]: -3 });
      const { fine, low } = await seedBoth();

      expect(await listedPostUrls([fine.id, low.id])).toEqual([
        `https://mention.earth/p/${fine.id}`,
      ]);
      expect(await listedProfileUrls([AUTHOR, LOW_ETHOS])).toEqual([
        'https://mention.earth/@sitemapauthor',
      ]);
    });

    it('is listed exactly as before while scoring is off', async () => {
      const { fine, low } = await seedBoth();

      await buildAllSitemaps();

      const { posts, profiles } = await listings();
      expect(posts).toContain(`https://mention.earth/p/${fine.id}`);
      expect(posts).toContain(`https://mention.earth/p/${low.id}`);
      expect(profiles).toContain(`/@u-${LOW_ETHOS}<`);
      // The refused reads paused every later one: a build that follows asks nobody.
      const refused = balanceOf.mock.calls.length;
      await buildAllSitemaps();
      expect(balanceOf).toHaveBeenCalledTimes(refused);
    });

    it('is listed when the read fails', async () => {
      balanceOf.mockRejectedValue(new Error('connect ECONNREFUSED'));
      const { low } = await seedBoth();

      await buildAllSitemaps();

      const { posts, profiles } = await listings();
      expect(posts).toContain(`https://mention.earth/p/${low.id}`);
      expect(profiles).toContain(`/@u-${LOW_ETHOS}<`);
    });

    it('is listed again by the first build after their Ethos is back at zero', async () => {
      scoringOn({ [LOW_ETHOS]: -3 });
      const { low } = await seedBoth();
      await buildAllSitemaps();
      expect((await listings()).posts).not.toContain(low.id);

      // Their Ethos recovers; the remembered verdict has aged out by the next build.
      scoringOn({ [LOW_ETHOS]: 0 });
      store.delete(`ethos-negative:v1:${LOW_ETHOS}`);
      await buildAllSitemaps();

      const { posts, profiles } = await listings();
      expect(posts).toContain(`https://mention.earth/p/${low.id}`);
      expect(profiles).toContain(`/@u-${LOW_ETHOS}<`);
    });
  });

  describe('the internal test accounts @test and @test123', () => {
    /** A post of `author` carrying `tag`, and the video sitemap's entry of it when `video`. */
    const postOf = (author: string, extra: Parameters<typeof seedPost>[1] = {}) =>
      seedPost(scope, {
        oxyUserId: author,
        authorship: [{ oxyUserId: author, role: 'owner', status: 'accepted' }],
        ...extra,
      });

    async function seedAll() {
      return {
        fine: await postOf(AUTHOR),
        test: await postOf(TEST_ACCOUNT),
        test123: await postOf(TEST123_ACCOUNT),
        lookalike: await postOf(LOOKALIKE),
      };
    }

    async function shard(path: string) {
      return (await request(makeApp()).get(path)).text;
    }

    it('are in no profile or post sitemap, and a look-alike handle is', async () => {
      const posted = await seedAll();

      await buildAllSitemaps();

      const profiles = await shard('/sitemaps/profiles-00-0.xml');
      expect(profiles).toContain('https://mention.earth/@sitemapauthor');
      expect(profiles).toContain('https://mention.earth/@test1234');
      expect(profiles).not.toContain('/@test<');
      expect(profiles).not.toMatch(/\/@test123</i);
      const postShard = await shard(POSTS_SHARD);
      expect(postShard).toContain(`/p/${posted.fine.id}`);
      expect(postShard).toContain(`/p/${posted.lookalike.id}`);
      expect(postShard).not.toContain(posted.test.id);
      expect(postShard).not.toContain(posted.test123.id);
    });

    it('have no video in the video sitemap', async () => {
      const video = (id: string) => ({
        content: {
          variants: [{ source: 'author', text: SUBSTANTIAL_TEXT, tag: 'en' }],
          media: [{ id, type: 'video' as const, width: 1920, height: 1080 }],
        },
      });
      const fine = await postOf(AUTHOR, video('fine-video-file'));
      const test = await postOf(TEST_ACCOUNT, video('test-video-file'));
      const test123 = await postOf(TEST123_ACCOUNT, video('test123-video-file'));

      await buildAllSitemaps();

      const videos = await shard('/sitemaps/videos.xml');
      expect(videos).toContain(`/watch/${fine.id}`);
      expect(videos).not.toContain(test.id);
      expect(videos).not.toContain(test123.id);
    });

    it('do not make a hashtag listed: their posts are not counted', async () => {
      const tag = `${scope.name.replace(/[^a-z0-9]/g, '')}internal`;
      // Five posts from three accounts, if the two internal ones counted.
      await postOf(AUTHOR, { hashtags: [tag] });
      await postOf(AUTHOR, { hashtags: [tag] });
      await postOf(TEST_ACCOUNT, { hashtags: [tag] });
      await postOf(TEST_ACCOUNT, { hashtags: [tag] });
      await postOf(TEST123_ACCOUNT, { hashtags: [tag] });

      await buildAllSitemaps();

      expect(await shard('/sitemaps/hashtags-00-0.xml')).not.toContain(tag);
    });

    it('leave the hashtags others make listed alone', async () => {
      const tag = `${scope.name.replace(/[^a-z0-9]/g, '')}shared`;
      // Five posts from three ordinary accounts, and two of the internal ones beside them.
      for (const author of [AUTHOR, AUTHOR, CHANNEL, CHANNEL, LOOKALIKE]) {
        await postOf(author, { hashtags: [tag] });
      }
      await postOf(TEST_ACCOUNT, { hashtags: [tag] });
      await postOf(TEST123_ACCOUNT, { hashtags: [tag] });

      await buildAllSitemaps();

      expect(await shard('/sitemaps/hashtags-00-0.xml')).toContain(`/hashtag/${tag}<`);
    });

    it('are not announced to IndexNow, their profiles or their posts', async () => {
      const posted = await seedAll();

      expect(await listedPostUrls(Object.values(posted).map((post) => post.id))).toEqual(
        [posted.fine.id, posted.lookalike.id].map((id) => `https://mention.earth/p/${id}`),
      );
      expect(await listedProfileUrls([AUTHOR, TEST_ACCOUNT, TEST123_ACCOUNT, LOOKALIKE])).toEqual([
        'https://mention.earth/@sitemapauthor',
        'https://mention.earth/@test1234',
      ]);
    });

    it('are left as they are: nothing is written about them', async () => {
      // The verdict is the handle Oxy answers with; no row of theirs is marked or removed.
      const posted = await seedAll();
      const before = await getDb().select().from(posts).where(eq(posts.id, posted.test.id));

      await buildAllSitemaps();

      expect(await getDb().select().from(posts).where(eq(posts.id, posted.test.id))).toEqual(
        before,
      );
    });
  });

  it('leaves out a federated author whose origin opted out of indexing', async () => {
    const actorUri = `https://origin.example/users/${FEDERATED}`;
    await getDb()
      .insert(federatedActors)
      .values({
        uri: actorUri,
        username: FEDERATED,
        domain: 'origin.example',
        acct: `${FEDERATED}@origin.example`,
        oxyUserId: FEDERATED,
        indexable: false,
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
      const listedShard = await request(app).get(POSTS_SHARD);
      expect(listedShard.text).toContain(listed.id);
      const shard = await request(app).get(POSTS_SHARD);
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

  describe('remote accounts', () => {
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
          lastFetchedAt: new Date(),
          ...values,
        });
    }

    async function seedRemotePost(local: string, values: Parameters<typeof seedPost>[1] = {}) {
      return seedPost(scope, {
        oxyUserId: scope.user(local),
        authorship: [{ oxyUserId: scope.user(local), role: 'owner', status: 'accepted' }],
        federation: {
          activityId: `${origin}/activities/${local}-${Math.random()}`,
          url: `${origin}/@${local}/1`,
          actorUri: `${origin}/users/${local}`,
        },
        content: { variants: [{ source: 'author', text: SUBSTANTIAL_TEXT, tag: 'en' }] },
        ...values,
      });
    }

    /** Every URL set the index names for `kind`, joined. */
    async function sitemapsOf(kind: string): Promise<string> {
      const app = makeApp();
      const index = await request(app).get('/sitemap.xml');
      const paths = [...index.text.matchAll(/<loc>([^<]+)<\/loc>/g)]
        .map((match) => new URL(match[1]).pathname)
        .filter((path) => path.startsWith(`/sitemaps/${kind}`));
      const bodies = await Promise.all(paths.map((path) => request(app).get(path)));
      return bodies.map((body) => body.text).join('');
    }

    afterEach(async () => {
      await getDb()
        .delete(federatedActors)
        .where(sql`${federatedActors.uri} like ${`${origin}/%`}`);
    });

    /** A tag no other test file seeds. */
    const tagOf = (name: string) => `${scope.name.replace(/[^a-z0-9]/g, '')}${name}`;

    /** Seed `count` posts of a remote account carrying `tag`. */
    async function seedTagged(local: string, tag: string, count = 5) {
      for (let index = 0; index < count; index += 1) {
        await seedRemotePost(local, { hashtags: [tag] });
      }
    }

    /** Ordinary remote accounts `names`, each posting `tag` `count` times. */
    async function seedTaggedBy(names: string[], tag: string, count: number) {
      for (const name of names) {
        await seedActor(name, {});
        await seedTagged(name, tag, count);
      }
    }

    /** A tag the listing's thresholds pass: six posts from three accounts. */
    const seedListedTag = (prefix: string, tag: string) =>
      seedTaggedBy([`${prefix}a`, `${prefix}b`, `${prefix}c`], tag, 2);

    /**
     * Four posts of `tag` from two ordinary accounts: one short of every threshold,
     * so what a third account adds decides whether the tag is listed.
     */
    const seedPeers = (prefix: string, tag: string) =>
      seedTaggedBy([`${prefix}a`, `${prefix}b`], tag, 2);

    it('lists no remote profile or post in the profile and post sitemaps, however indexable', async () => {
      await seedActor('listed', { summary: 'Writes about bicycles' });
      const post = await seedRemotePost('listed', { hashtags: [tagOf('bikes')] });
      await seedTagged('listed', tagOf('bikes'), 4);
      await seedTaggedBy(['cyclist', 'commuter'], tagOf('bikes'), 1);
      const own = await seedPost(scope, {
        // January puts -01- in both the native shard's period and lastmod.
        createdAt: new Date('2026-01-15T12:00:00Z'),
        oxyUserId: AUTHOR,
        authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
      });

      await buildAllSitemaps();

      expect(await sitemapsOf('profiles')).not.toContain(handleOf('listed'));
      expect(await sitemapsOf('profiles')).toContain('/@sitemapauthor<');
      expect(await sitemapsOf('posts')).not.toContain(post.id);
      expect(await sitemapsOf('posts')).toContain(own.id);
      const index = (await request(makeApp()).get('/sitemap.xml')).text;
      expect(index).toContain('/sitemaps/posts-00-2026-01-');
      // Only the first field after the kind is the bucket. All remote
      // buckets must be absent, even when other suites seed January posts.
      expect(index).not.toMatch(/\/sitemaps\/(?:profiles|posts)-(?!00-)\d+-/);
      // Its posts still count towards Mention's own hashtag page.
      expect(await sitemapsOf('hashtags')).toContain(`/hashtag/${tagOf('bikes')}<`);
    });

    it('knows a remote account by its actor row, not by its handle or its post', async () => {
      // A handle with no `@host`, and a post that carries no federation origin:
      // only the actor row says the account lives elsewhere.
      await seedActor('bare', {});
      const post = await seedPost(scope, {
        oxyUserId: scope.user('bare'),
        authorship: [{ oxyUserId: scope.user('bare'), role: 'owner', status: 'accepted' }],
        content: {
          variants: [{ source: 'author', text: SUBSTANTIAL_TEXT, tag: 'en' }],
          media: [{ id: 'bare-video-file', type: 'video', width: 1920, height: 1080 }],
        },
      });

      await buildAllSitemaps();

      expect(await sitemapsOf('profiles')).not.toContain(`/@u-${scope.user('bare')}<`);
      expect(await sitemapsOf('posts')).not.toContain(post.id);
      expect(await sitemapsOf('videos')).not.toContain(post.id);
    });

    it('drops the remote children an earlier build listed, which then answer 410', async () => {
      const retired = ['/sitemaps/profiles-01-0.xml', '/sitemaps/posts-01-2026-12-06-0.xml'];
      // A catalog as the previous policy published it.
      store.set('seo:sitemap:v5:catalog', {
        profiles: [{ bucket: 1, page: 0 }],
        posts: [{ bucket: 1, page: 0, period: '2026-12-06' }],
        builtAt: new Date().toISOString(),
        remoteBuiltAt: new Date().toISOString(),
        policy: 11,
      });
      const app = makeApp();

      await buildSitemapsIfDue();

      const index = await request(app).get('/sitemap.xml');
      for (const path of retired) {
        expect(index.text).not.toContain(path);
        expect((await request(app).get(path)).status).toBe(410);
      }
    });

    describe('the bounded remote shard', () => {
      /** More followers than any fixture another file seeds, so these rank first. */
      const FOLLOWERS = 5_000_000;
      const SHARD = '/sitemaps/remote-00-0.xml';
      const handle = (local: string) => handleOf(local).toLowerCase();

      /** Oxy's word on remote accounts: a federated profile with its handle and, if any, a bio. */
      function oxyKnowsRemote(accounts: Record<string, { local: string; bio?: string }>) {
        const fallback = serviceRequest.getMockImplementation() as (
          method: string,
          url: string,
          body: { ids: string[] },
        ) => Promise<unknown[]>;
        serviceRequest.mockImplementation(
          async (method: string, url: string, body: { ids: string[] }) => [
            ...body.ids
              .filter((id) => accounts[id])
              .map((id) => ({
                id,
                username: handleOf(accounts[id].local),
                type: 'federated',
                isFederated: true,
                name: { displayName: accounts[id].local },
                ...(accounts[id].bio ? { bio: accounts[id].bio } : {}),
              })),
            ...(await fallback(method, url, { ids: body.ids.filter((id) => !accounts[id]) })),
          ],
        );
      }

      /** A remote account with a bio, followers and `count` posts, the first newest. */
      async function seedRankable(
        local: string,
        options: {
          followers?: number;
          count?: number;
          actor?: Partial<typeof federatedActors.$inferInsert>;
        } = {},
      ) {
        await seedActor(local, {
          summary: 'Writes about bicycles',
          followersCount: options.followers ?? FOLLOWERS,
          ...options.actor,
        });
        const ids: string[] = [];
        for (let index = 0; index < (options.count ?? 4); index += 1) {
          const post = await seedRemotePost(local, {
            createdAt: new Date(Date.UTC(2026, 10, 20 - index, 12)),
          });
          ids.push(post.id);
        }
        return ids;
      }

      async function setLikes(id: string, likes: number) {
        await getDb().update(posts).set({ statsLikesCount: likes }).where(eq(posts.id, id));
      }

      it('lists the best-followed profiles and their most engaged posts, in the index', async () => {
        const ids = await seedRankable('star', { count: 5 });
        await setLikes(ids[4], 40);
        await setLikes(ids[3], 30);
        await setLikes(ids[2], 20);
        oxyKnowsRemote({ [scope.user('star')]: { local: 'star' } });

        await buildAllSitemaps();

        const app = makeApp();
        const index = await request(app).get('/sitemap.xml');
        expect(index.text).toContain(`${config.web.origin}${SHARD}`);
        const shard = await request(app).get(SHARD);
        expect(shard.status).toBe(200);
        // A literal @ and the handle in lowercase; a real lastmod (its newest post's).
        expect(shard.text).toContain(
          `<url><loc>${config.web.origin}/@${handle('star')}</loc><lastmod>2026-11-20T12:00:00.000Z</lastmod></url>`,
        );
        expect(shard.text).not.toContain('%40');
        // Its three most engaged posts, not the other two.
        for (const id of [ids[4], ids[3], ids[2]]) {
          expect(shard.text).toContain(`<loc>${config.web.origin}/p/${id}</loc>`);
        }
        for (const id of [ids[0], ids[1]]) expect(shard.text).not.toContain(id);
        // Remote pages stay out of the local profile and post sitemaps.
        expect(await sitemapsOf('profiles')).not.toContain(handle('star'));
        expect(await sitemapsOf('posts')).not.toContain(ids[4]);
      });

      it('needs followers and several posts of its own from an account nobody named', async () => {
        await seedRankable('few-followers', { followers: 5 });
        await seedRankable('few-posts', { count: 2 });
        await seedRankable('listed');
        oxyKnowsRemote({
          [scope.user('few-followers')]: { local: 'few-followers' },
          [scope.user('few-posts')]: { local: 'few-posts' },
          [scope.user('listed')]: { local: 'listed' },
        });

        await buildAllSitemaps();

        const shard = (await request(makeApp()).get(SHARD)).text;
        expect(shard).toContain(`/@${handle('listed')}<`);
        expect(shard).not.toContain(handle('few-followers'));
        expect(shard).not.toContain(handle('few-posts'));
      });

      it.each([
        ['states indexable: false', { indexable: false }],
        ['is not discoverable', { discoverable: false }],
        ['hides from signed-out readers', { requiresSignIn: true }],
        ['is suspended', { suspended: true }],
        [
          'was never read since `indexable` is recorded',
          { indexable: null, lastFetchedAt: new Date('2026-10-01T00:00:00.000Z') },
        ],
      ])('leaves out an account whose actor %s', async (_label, actor) => {
        await seedRankable('out', { actor });
        oxyKnowsRemote({ [scope.user('out')]: { local: 'out' } });

        await buildAllSitemaps();

        expect((await request(makeApp()).get(SHARD)).text).not.toContain(handle('out'));
      });

      it('leaves out an account that hides its profile or opted out of search engines on Mention', async () => {
        for (const [local, settings] of [
          ['private', { privacyProfileVisibility: 'private' }],
          ['opted', { privacySearchEngineIndexing: false }],
        ] as const) {
          await seedRankable(local);
          await getDb()
            .insert(userSettings)
            .values({ oxyUserId: scope.user(local), ...settings });
        }
        oxyKnowsRemote({
          [scope.user('private')]: { local: 'private' },
          [scope.user('opted')]: { local: 'opted' },
        });
        try {
          await buildAllSitemaps();

          const shard = (await request(makeApp()).get(SHARD)).text;
          expect(shard).not.toContain(handle('private'));
          expect(shard).not.toContain(handle('opted'));
        } finally {
          await getDb()
            .delete(userSettings)
            .where(
              sql`${userSettings.oxyUserId} in (${scope.user('private')}, ${scope.user('opted')})`,
            );
        }
      });

      it('leaves out an adult account and one that Oxy does not return', async () => {
        await seedRankable('adult');
        await seedRankable('hidden');
        await seedRankable('fine');
        oxyKnowsRemote({
          [scope.user('adult')]: { local: 'adult', bio: 'porn' },
          [scope.user('fine')]: { local: 'fine' },
        });

        await buildAllSitemaps();

        const shard = (await request(makeApp()).get(SHARD)).text;
        expect(shard).toContain(`/@${handle('fine')}<`);
        expect(shard).not.toContain(handle('adult'));
        expect(shard).not.toContain(handle('hidden'));
      });

      it('leaves out a remote account that hardly posts and has no bio, however it was named', async () => {
        // No bio and one post: its page is `noindex` as thin.
        await seedActor('thin', { followersCount: FOLLOWERS });
        await seedRemotePost('thin');
        oxyKnowsRemote({ [scope.user('thin')]: { local: 'thin' } });
        await saveRemoteSitemapSeeds({ handles: [handle('thin')], postIds: [] });

        await buildAllSitemaps();

        expect((await request(makeApp()).get(SHARD)).text).not.toContain(handle('thin'));
      });

      describe('with Ethos scoring on', () => {
        it('leaves out an account below zero and lists one at zero', async () => {
          await seedRankable('negative');
          await seedRankable('zero');
          oxyKnowsRemote({
            [scope.user('negative')]: { local: 'negative' },
            [scope.user('zero')]: { local: 'zero' },
          });
          scoringOn({ [scope.user('negative')]: -1, [scope.user('zero')]: 0 });

          await buildAllSitemaps();

          const shard = (await request(makeApp()).get(SHARD)).text;
          expect(shard).toContain(`/@${handle('zero')}<`);
          expect(shard).not.toContain(handle('negative'));
        });
      });

      it('leaves out a post that is sensitive, behind a warning, thin, a boost or not public', async () => {
        const ids = await seedRankable('mixed', { count: 3 });
        const variants = {
          variants: [{ source: 'author' as const, text: SUBSTANTIAL_TEXT, tag: 'en' }],
        };
        const sensitive = await seedRemotePost('mixed', { metadata: { isSensitive: true } });
        const warned = await seedRemotePost('mixed', {
          federation: {
            activityId: `${origin}/activities/warned`,
            actorUri: `${origin}/users/mixed`,
            spoilerText: 'cw',
          },
        });
        const thin = await seedRemotePost('mixed', {
          content: { variants: [{ source: 'author', text: 'hi there', tag: 'en' }] },
        });
        const followersOnly = await seedRemotePost('mixed', {
          visibility: PostVisibility.FOLLOWERS_ONLY,
          content: variants,
        });
        const boost = await seedRemotePost('mixed', {
          type: PostType.REPOST,
          boostOf: ids[0],
          content: variants,
        });
        for (const post of [sensitive, warned, thin, followersOnly, boost]) {
          await setLikes(post.id, 1_000);
        }
        oxyKnowsRemote({ [scope.user('mixed')]: { local: 'mixed' } });

        await buildAllSitemaps();

        const shard = (await request(makeApp()).get(SHARD)).text;
        for (const [name, post] of Object.entries({
          sensitive,
          warned,
          thin,
          followersOnly,
          boost,
        })) {
          expect(shard.includes(post.id), name).toBe(false);
        }
        for (const id of ids) expect(shard).toContain(`/p/${id}<`);
      });

      it('never lists more than its cap, the best-followed accounts first', async () => {
        await seedRankable('first', { followers: FOLLOWERS + 3 });
        await seedRankable('second', { followers: FOLLOWERS + 2 });
        await seedRankable('third', { followers: FOLLOWERS + 1 });
        await seedRankable('fourth', { followers: FOLLOWERS });
        oxyKnowsRemote(
          Object.fromEntries(
            ['first', 'second', 'third', 'fourth'].map((local) => [scope.user(local), { local }]),
          ),
        );

        // A first build puts the shard in the catalog; the small one replaces its page.
        await buildAllSitemaps();
        const built = await buildRemoteSitemaps(undefined, {
          urlCap: 6,
          maxProfiles: 3,
          postsPerProfile: 2,
        });

        expect(built).toMatchObject({ profiles: 3, posts: 3 });
        const shard = (await request(makeApp()).get(SHARD)).text;
        expect(shard.match(/<loc>/g)?.length ?? 0).toBeLessThanOrEqual(6);
        expect(shard).toContain(`/@${handle('first')}<`);
        expect(shard).toContain(`/@${handle('third')}<`);
        expect(shard).not.toContain(handle('fourth'));
      });

      describe('from an offline seed list', () => {
        it('lists a named account below the floors and a named post, through the same checks', async () => {
          // Below both floors: named by the seed list, it is looked at.
          await seedActor('seeded', { summary: 'Writes about bicycles', followersCount: 2 });
          const seededPost = await seedRemotePost('seeded');
          // Named, but its post is thin and its actor opted out.
          await seedActor('seeded-out', { summary: 'Bikes', indexable: false });
          const outPost = await seedRemotePost('seeded-out');
          await seedActor('other', { summary: 'Bikes', followersCount: 1 });
          const thin = await seedRemotePost('other', {
            content: { variants: [{ source: 'author', text: 'hi there', tag: 'en' }] },
          });
          const fine = await seedRemotePost('other');
          oxyKnowsRemote({
            [scope.user('seeded')]: { local: 'seeded' },
            [scope.user('seeded-out')]: { local: 'seeded-out' },
            [scope.user('other')]: { local: 'other' },
          });
          await saveRemoteSitemapSeeds({
            handles: [handle('seeded'), handle('seeded-out')],
            postIds: [thin.id, fine.id, outPost.id],
          });

          await buildAllSitemaps();

          const shard = (await request(makeApp()).get(SHARD)).text;
          expect(shard).toContain(`/@${handle('seeded')}<`);
          expect(shard).toContain(`/p/${seededPost.id}<`);
          // A named post brings its author's profile, and is judged alone.
          expect(shard).toContain(`/@${handle('other')}<`);
          expect(shard).toContain(`/p/${fine.id}<`);
          expect(shard).not.toContain(thin.id);
          // An opted-out actor is not listed because someone named it.
          expect(shard).not.toContain(handle('seeded-out'));
          expect(shard).not.toContain(outPost.id);
        });

        it('is remembered by the builds that follow', async () => {
          await seedActor('kept', { summary: 'Writes about bicycles', followersCount: 3 });
          await seedRemotePost('kept');
          oxyKnowsRemote({ [scope.user('kept')]: { local: 'kept' } });
          await saveRemoteSitemapSeeds({ handles: [handle('kept')], postIds: [] });

          await buildAllSitemaps();
          await buildAllSitemaps();

          expect((await request(makeApp()).get(SHARD)).text).toContain(`/@${handle('kept')}<`);
        });
      });

      it('answers 410 for a page of it the catalog does not list', async () => {
        await seedRankable('listed');
        oxyKnowsRemote({ [scope.user('listed')]: { local: 'listed' } });
        await buildAllSitemaps();

        expect((await request(makeApp()).get('/sitemaps/remote-00-1.xml')).status).toBe(410);
        expect((await request(makeApp()).get('/sitemaps/remote-01-0.xml')).status).toBe(410);
      });
    });

    it.each([
      ['states indexable: false', { indexable: false }],
      ['is not discoverable', { discoverable: false }],
      ['hides from signed-out readers', { requiresSignIn: true }],
      [
        'was never read since `indexable` is recorded',
        { indexable: null, lastFetchedAt: new Date('2026-10-01T00:00:00.000Z') },
      ],
    ])('does not count the hashtags of an actor that %s', async (_label, values) => {
      await seedPeers('outpeer', tagOf('out'));
      await seedActor('out', values);
      await seedTagged('out', tagOf('out'), 3);

      await buildAllSitemaps();

      expect(await sitemapsOf('hashtags')).not.toContain(tagOf('out'));
    });

    it('counts hashtags again only once a day, keeping them listed meanwhile', async () => {
      await seedListedTag('daily', tagOf('daily'));
      const start = Date.now();
      expect((await buildAllSitemaps(start)).hashtags).toBeDefined();

      const later = await buildAllSitemaps(start + 7 * 60 * 60 * 1000);
      expect(later.hashtags).toBeUndefined();
      expect(await sitemapsOf('hashtags')).toContain(tagOf('daily'));

      expect((await buildAllSitemaps(start + 25 * 60 * 60 * 1000)).hashtags).toBeDefined();
    });

    describe('which hashtags are listed', () => {
      const day = 24 * 60 * 60 * 1000;
      const daysAgo = (days: number) => new Date(Date.now() - days * day);

      /** Every hashtag URL the build listed. */
      const listed = async () =>
        [...(await sitemapsOf('hashtags')).matchAll(/\/hashtag\/([^<]+)</g)].map(
          (match) => match[1],
        );

      it('lists a hashtag carried by five posts from three accounts', async () => {
        const tag = tagOf('enough');
        await seedTaggedBy(['enougha', 'enoughb'], tag, 2);
        await seedTaggedBy(['enoughc'], tag, 1);

        await buildAllSitemaps();

        expect(await sitemapsOf('hashtags')).toContain(
          `<loc>https://mention.earth/hashtag/${tag}</loc>`,
        );
      });

      it('leaves out a hashtag of four posts, however many accounts wrote them', async () => {
        await seedTaggedBy(['shorta', 'shortb', 'shortc'], tagOf('short'), 1);
        await seedTaggedBy(['shortd'], tagOf('short'), 1);

        await buildAllSitemaps();

        expect(await listed()).not.toContain(tagOf('short'));
      });

      it('leaves out a hashtag of fifty posts from two accounts', async () => {
        await seedTaggedBy(['flooda', 'floodb'], tagOf('flood'), 25);

        await buildAllSitemaps();

        expect(await listed()).not.toContain(tagOf('flood'));
      });

      it('counts an account once, whatever it posts', async () => {
        const tag = tagOf('twice');
        await seedTaggedBy(['twicea', 'twiceb'], tag, 6);

        await buildAllSitemaps();

        expect(await listed()).not.toContain(tag);
      });

      it('counts Mention’s own accounts beside remote ones', async () => {
        const tag = tagOf('mixed');
        await seedTaggedBy(['mixeda'], tag, 3);
        for (const author of [AUTHOR, CHANNEL]) {
          await seedPost(scope, {
            oxyUserId: author,
            authorship: [{ oxyUserId: author, role: 'owner', status: 'accepted' }],
            hashtags: [tag],
          });
        }

        await buildAllSitemaps();

        expect(await listed()).toContain(tag);
      });

      it('counts only the posts of the last 180 days', async () => {
        const recent = tagOf('recent');
        const old = tagOf('old');
        const fading = tagOf('fading');
        const posted = (tag: string, author: string, createdAt: Date) =>
          seedRemotePost(author, { hashtags: [tag], createdAt });
        for (const author of ['windowa', 'windowb', 'windowc']) await seedActor(author, {});
        // Six posts, three accounts, each 179 days old: in the window.
        for (const author of ['windowa', 'windowb', 'windowc']) {
          await posted(recent, author, daysAgo(179));
          await posted(recent, author, daysAgo(179));
        }
        // The same six, 181 days old: out of it.
        for (const author of ['windowa', 'windowb', 'windowc']) {
          await posted(old, author, daysAgo(181));
          await posted(old, author, daysAgo(181));
        }
        // Four in the window and a hundred beyond it: the window's four are short.
        for (const author of ['windowa', 'windowb']) {
          await posted(fading, author, daysAgo(10));
          await posted(fading, author, daysAgo(10));
        }
        for (let index = 0; index < 20; index += 1) {
          await posted(fading, 'windowc', daysAgo(200 + index));
        }

        await buildAllSitemaps();

        const names = await listed();
        expect(names).toContain(recent);
        expect(names).not.toContain(old);
        expect(names).not.toContain(fading);
      });

      it('counts the accounts of the window only', async () => {
        const tag = tagOf('lapsed');
        for (const author of ['lapseda', 'lapsedb', 'lapsedc']) await seedActor(author, {});
        // Three accounts used it, but one of them 200 days ago: two accounts are the window's.
        for (const author of ['lapseda', 'lapsedb']) {
          await seedRemotePost(author, { hashtags: [tag], createdAt: daysAgo(3) });
          await seedRemotePost(author, { hashtags: [tag], createdAt: daysAgo(4) });
          await seedRemotePost(author, { hashtags: [tag], createdAt: daysAgo(5) });
        }
        await seedRemotePost('lapsedc', { hashtags: [tag], createdAt: daysAgo(200) });

        await buildAllSitemaps();

        expect(await listed()).not.toContain(tag);
      });

      it('keeps a core topic carried by one post, and only those tags', async () => {
        await seedActor('coreposter', {});
        await seedRemotePost('coreposter', { hashtags: ['fediverse'] });
        await seedRemotePost('coreposter', { hashtags: ['bluesky', tagOf('notcore')] });

        await buildAllSitemaps();

        const names = await listed();
        expect(names).toContain('fediverse');
        expect(names).toContain('bluesky');
        expect(names).not.toContain(tagOf('notcore'));
      });

      it('does not keep a core topic that only an adult account posts', async () => {
        await seedActor('coreadult', { summary: 'My OnlyFans is open' });
        await seedRemotePost('coreadult', { hashtags: ['activitypub'] });

        await buildAllSitemaps();

        // Its posts do not count, so no listable post carries the topic: its page is empty.
        expect(await listed()).not.toContain('activitypub');
      });

      it('links from the homepage only hashtags it lists', async () => {
        const tag = tagOf('linked');
        await seedListedTag('linked', tag);
        await seedTaggedBy(['linkedbot'], tagOf('botonly'), 40);

        await buildAllSitemaps();

        const catalog = store.get('seo:sitemap:v5:catalog') as { topHashtags: string[] };
        const names = await listed();
        expect(catalog.topHashtags).toContain(tag);
        expect(catalog.topHashtags).not.toContain(tagOf('botonly'));
        for (const linked of catalog.topHashtags) expect(names).toContain(linked);
      });

      it('reports how many hashtags it listed', async () => {
        await seedListedTag('counted', tagOf('counted'));

        const report = await buildAllSitemaps();

        expect(report.hashtags?.listed).toBeGreaterThanOrEqual(1);
        expect(report.hashtags?.listed).toBe((await listed()).length);
      });
    });

    it('does not count what is adult by its account or its newest posts', async () => {
      await seedActor('promo', { summary: 'My OnlyFans is open' });
      await seedActor('mostly', { summary: 'Draws at night' });
      // Nothing but the handle says it.
      await seedActor('nsfwdrawings', { summary: 'Draws' });
      // Ordinary accounts use each tag too, so the adult account's posts are the third account
      // the listing would need: listed if they counted.
      await seedPeers('promopeer', tagOf('promo'));
      await seedPeers('handledpeer', tagOf('handled'));
      await seedPeers('inheritedpeer', tagOf('inherited'));
      await seedTagged('promo', tagOf('promo'));
      await seedTagged('nsfwdrawings', tagOf('handled'));
      // Clean posts of an account that is mostly adult.
      await seedTagged('mostly', tagOf('inherited'));
      for (let index = 0; index < 8; index += 1) {
        await seedRemotePost('mostly', { metadata: { isSensitive: true } });
      }

      await buildAllSitemaps();

      const hashtags = await sitemapsOf('hashtags');
      expect(hashtags).not.toContain(tagOf('promo'));
      expect(hashtags).not.toContain(tagOf('handled'));
      expect(hashtags).not.toContain(tagOf('inherited'));
    });
  });

  it('lists a channel with the profiles at /@<handle>, and the static pages', async () => {
    await seedPost(scope, {
      oxyUserId: CHANNEL,
      authorship: [{ oxyUserId: CHANNEL, role: 'owner', status: 'accepted' }],
    });

    await buildAllSitemaps();

    const app = makeApp();
    const index = await request(app).get('/sitemap.xml');
    expect(index.text).toContain('https://mention.earth/sitemaps/static.xml');
    expect(index.text).not.toContain('https://mention.earth/sitemaps/communities-00-0.xml');
    const profiles = await request(app).get('/sitemaps/profiles-00-0.xml');
    expect(profiles.text).toContain(`<loc>https://mention.earth/@u-${CHANNEL}</loc>`);
    expect(profiles.text).not.toContain('/c/');
    const statics = await request(app).get('/sitemaps/static.xml');
    expect(statics.text).toContain('<loc>https://mention.earth/</loc>');
    expect(statics.text).toContain('<loc>https://mention.earth/explore</loc>');
    expect(statics.text).toContain('<loc>https://mention.earth/?hl=es</loc>');
    expect(statics.text).toContain('<loc>https://mention.earth/?hl=ca</loc>');
  });

  it("keeps a copy of a remote post out of Mention's own post sitemap", async () => {
    const local = await seedPost(scope, {
      oxyUserId: AUTHOR,
      authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
    });
    // A copy of a post on another server, by an author with no actor row.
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
    const shard = await request(app).get(POSTS_SHARD);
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
    // Published in September 2026: that month's child sitemap.
    const shard = await request(app).get('/sitemaps/posts-00-2026-09-0.xml');
    expect(shard.text).toContain(
      `<loc>https://mention.earth/p/${listed.id}</loc><lastmod>${createdAt.toISOString()}</lastmod><image:image><image:loc>`,
    );
    expect(shard.text).toContain('sitemap-image-file');
    const index = await request(app).get('/sitemap.xml');
    expect(index.text).toMatch(/<\/loc><lastmod>[0-9T:.Z-]+<\/lastmod><\/sitemap>/);
  });

  it("lists Mention's own videos by their canonical pages, and no post without one", async () => {
    const createdAt = new Date('2026-09-02T10:00:00.000Z');
    const video = await seedPost(scope, {
      oxyUserId: AUTHOR,
      authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
      createdAt,
      content: {
        variants: [{ source: 'author', text: 'a video & its words', tag: 'en' }],
        media: [
          { id: 'sitemap-video-file', type: 'video', durationSec: 42, width: 1920, height: 1080 },
        ],
      },
    });
    // A tall-only post's video is canonical at its reel.
    const tall = await seedPost(scope, {
      oxyUserId: AUTHOR,
      authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
      content: {
        variants: [{ source: 'author', text: 'a tall video', tag: 'en' }],
        media: [{ id: 'sitemap-tall-file', type: 'video', width: 1080, height: 1920 }],
      },
    });
    const plain = await seedPost(scope, {
      oxyUserId: AUTHOR,
      authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
    });

    await buildAllSitemaps();

    const app = makeApp();
    const videos = await request(app).get('/sitemaps/videos.xml');
    expect(videos.status).toBe(200);
    expect(videos.text).toContain(`<loc>https://mention.earth/watch/${video.id}</loc>`);
    expect(videos.text).toContain('<video:title>a video &amp; its words</video:title>');
    expect(videos.text).toContain('sitemap-video-file');
    expect(videos.text).toContain(
      `<video:player_loc>https://mention.earth/embed/${video.id}</video:player_loc>`,
    );
    expect(videos.text).toContain('<video:duration>42</video:duration>');
    expect(videos.text).toContain(
      `<video:publication_date>${createdAt.toISOString()}</video:publication_date>`,
    );
    expect(videos.text).not.toContain(plain.id);
    expect(videos.text).toContain(`<loc>https://mention.earth/clips/${tall.id}</loc>`);
    const index = await request(app).get('/sitemap.xml');
    expect(index.text).toContain('https://mention.earth/sitemaps/videos.xml');
  });

  it('answers 410 for the video sitemap when no video was listed', async () => {
    await seedPost(scope, {
      oxyUserId: AUTHOR,
      authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
    });

    await buildAllSitemaps();

    const app = makeApp();
    expect((await request(app).get('/sitemaps/videos.xml')).status).toBe(410);
    expect((await request(app).get('/sitemap.xml')).text).not.toContain('videos.xml');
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
    const warnedShard = await request(app).get(POSTS_SHARD);
    expect(warnedShard.text).not.toContain(warned.id);
    const plainShard = await request(app).get(POSTS_SHARD);
    expect(plainShard.text).toContain(`https://mention.earth/p/${plain.id}`);
  });

  it('is due again at once when what may be listed has changed', async () => {
    await buildAllSitemaps();
    expect(await sitemapsAreDue()).toBe(false);
    const key = 'seo:sitemap:v5:catalog';
    const { policy, ...earlier } = store.get(key) as { policy: number };
    store.set(key, earlier);
    expect(await sitemapsAreDue()).toBe(true);
    expect((await buildAllSitemaps()).hashtags).toBeDefined();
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
    const postShard = await request(app).get(POSTS_SHARD);
    expect(postShard.text).not.toContain(warned.id);
    const profileShard = await request(app).get('/sitemaps/profiles-00-0.xml');
    expect(profileShard.text).toContain('https://mention.earth/@sitemapauthor');
  });

  describe('IndexNow', () => {
    const indexNow = config.indexNow as { enabled: boolean };
    const pending = () => [...(redis.sets.get(INDEXNOW_PENDING_KEY) ?? [])];
    let submissions: { host: string; key: string; keyLocation: string; urlList: string[] }[];
    let status: number;

    beforeEach(() => {
      indexNow.enabled = true;
      redis.client.isReady = true;
      redis.sets.clear();
      redis.strings.clear();
      submissions = [];
      status = 202;
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
        expect(String(url)).toBe('https://api.indexnow.org/indexnow');
        submissions.push(JSON.parse(String(init?.body)));
        return new Response(null, { status });
      });
    });

    afterEach(() => {
      indexNow.enabled = false;
      redis.client.isReady = false;
      vi.mocked(globalThis.fetch).mockRestore();
    });

    it('queues the static pages from the build, once', async () => {
      expect((await buildAllSitemaps()).indexNowQueued).toBeGreaterThan(0);
      expect(pending()).toContain('https://mention.earth/explore');
      expect((await buildAllSitemaps()).indexNowQueued).toBe(0);
    });

    it('never submits an internal test account: profile, post or removal', async () => {
      const fine = await seedPost(scope, { oxyUserId: AUTHOR });
      const test = await seedPost(scope, { oxyUserId: TEST_ACCOUNT });
      const test123 = await seedPost(scope, { oxyUserId: TEST123_ACCOUNT });
      const removedTest = await seedPost(scope, { oxyUserId: TEST_ACCOUNT });
      const removedFine = await seedPost(scope, { oxyUserId: AUTHOR });
      for (const post of [fine, test, test123]) queuePostForIndexNow(post);
      await queueIndexNow([`profile:${TEST_ACCOUNT}`, `profile:${TEST123_ACCOUNT}`]);
      await queueIndexNow(await removedPostUrls([removedTest.id, removedFine.id]));

      await flushIndexNow();

      expect(submissions).toHaveLength(1);
      expect([...submissions[0].urlList].sort()).toEqual(
        [
          `https://mention.earth/p/${fine.id}`,
          `https://mention.earth/p/${removedFine.id}`,
          'https://mention.earth/@sitemapauthor',
        ].sort(),
      );
      expect(JSON.stringify(submissions)).not.toMatch(/@test|internal-test/i);
    });

    it('announces no removal when Oxy cannot say whose the posts were', async () => {
      const removed = await seedPost(scope, { oxyUserId: AUTHOR });
      serviceRequest.mockRejectedValue(new Error('Oxy is down'));

      expect(await removedPostUrls([removed.id])).toEqual([]);
    });

    it('sends published and removed local pages, at most once per window', async () => {
      const published = await seedPost(scope, { oxyUserId: AUTHOR });
      const hidden = await seedPost(scope, {
        oxyUserId: AUTHOR,
        visibility: PostVisibility.PRIVATE,
      });
      const removed = await seedPost(scope, { oxyUserId: AUTHOR });
      const remote = await seedPost(scope, {
        oxyUserId: FEDERATED,
        federation: { activityId: `https://remote.example/${scope.user('note')}` },
      });
      // Clean posts of an adult account, and a removed post adult by its alt text.
      const adultAccount = await seedPost(scope, { oxyUserId: ADULT });
      const adultAlt = await seedPost(scope, {
        oxyUserId: AUTHOR,
        content: {
          variants: [{ source: 'author', text: 'a post', tag: 'en' }],
          media: [{ id: 'picture', type: 'image', alt: 'porn' }],
        },
      });
      for (const post of [published, hidden, remote, adultAccount]) queuePostForIndexNow(post);
      await queueIndexNow(await removedPostUrls([removed.id, remote.id, adultAlt.id]));
      expect(pending().join()).not.toContain(hidden.id);
      expect(pending().join()).not.toContain(remote.id);

      await flushIndexNow();

      expect(submissions).toHaveLength(1);
      expect(submissions[0]).toMatchObject({
        host: 'mention.earth',
        key: INDEXNOW_KEY,
        keyLocation: `https://mention.earth/${INDEXNOW_KEY}.txt`,
      });
      expect([...submissions[0].urlList].sort()).toEqual(
        [
          `https://mention.earth/p/${published.id}`,
          `https://mention.earth/p/${removed.id}`,
          'https://mention.earth/@sitemapauthor',
        ].sort(),
      );
      expect(pending()).toEqual([]);

      // Inside the window nothing is sent; after it, a failure waits for the next.
      queuePostForIndexNow(published);
      await flushIndexNow();
      expect(submissions).toHaveLength(1);
      redis.strings.clear();
      status = 503;
      await flushIndexNow();
      expect(submissions).toHaveLength(2);
      expect(pending()).toContain(`post:${published.id}`);
    });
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
