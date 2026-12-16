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
 *  - no remote account's profile, post or video is listed, whatever its handle
 *    looks like, and the children an earlier build listed them in are gone;
 *  - hashtags count remote posts too, unless their origin or their author opted
 *    out, and are counted again once a day;
 *  - channels are listed with the profiles at `/@<handle>` (the `/c/` family is
 *    retired), hashtags once enough posts carry them.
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
import { SUBSTANTIAL_TEXT, clearPostScope, postScope, seedPost } from './helpers/postFixtures';

const scope = postScope('seo-sitemap-build');
const AUTHOR = scope.user('author');
const HIDDEN = scope.user('hidden');
const OPTED_OUT = scope.user('opted-out');
const FEDERATED = scope.user('federated');
const CHANNEL = scope.user('channel');
const ADULT = scope.user('adult');
const LOW_ETHOS = scope.user('low-ethos');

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
          username: id === AUTHOR ? 'sitemapauthor' : `u-${id}`,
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

    it('lists no remote profile or post, however indexable', async () => {
      await seedActor('listed', { summary: 'Writes about bicycles' });
      const post = await seedRemotePost('listed', { hashtags: [tagOf('bikes')] });
      await seedTagged('listed', tagOf('bikes'), 4);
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

    it.each([
      ['states indexable: false', { indexable: false }],
      ['is not discoverable', { discoverable: false }],
      ['hides from signed-out readers', { requiresSignIn: true }],
      [
        'was never read since `indexable` is recorded',
        { indexable: null, lastFetchedAt: new Date('2026-10-01T00:00:00.000Z') },
      ],
    ])('does not count the hashtags of an actor that %s', async (_label, values) => {
      await seedActor('out', values);
      await seedTagged('out', tagOf('out'));

      await buildAllSitemaps();

      expect(await sitemapsOf('hashtags')).not.toContain(tagOf('out'));
    });

    it('counts hashtags again only once a day, keeping them listed meanwhile', async () => {
      await seedActor('daily', {});
      await seedTagged('daily', tagOf('daily'));
      const start = Date.now();
      expect((await buildAllSitemaps(start)).hashtags).toBeDefined();

      const later = await buildAllSitemaps(start + 7 * 60 * 60 * 1000);
      expect(later.hashtags).toBeUndefined();
      expect(await sitemapsOf('hashtags')).toContain(tagOf('daily'));

      expect((await buildAllSitemaps(start + 25 * 60 * 60 * 1000)).hashtags).toBeDefined();
    });

    it('lists a hashtag once five indexable posts carry it', async () => {
      await seedActor('tagger', {});
      const enough = tagOf('enough');
      const short = tagOf('short');
      for (let index = 0; index < 5; index += 1) {
        await seedRemotePost('tagger', { hashtags: index < 4 ? [enough, short] : [enough] });
      }

      await buildAllSitemaps();

      const hashtags = await sitemapsOf('hashtags');
      expect(hashtags).toContain(`<loc>https://mention.earth/hashtag/${enough}</loc>`);
      expect(hashtags).not.toContain(short);
    });

    it('does not count what is adult by its account or its newest posts', async () => {
      await seedActor('promo', { summary: 'My OnlyFans is open' });
      await seedActor('mostly', { summary: 'Draws at night' });
      // Nothing but the handle says it.
      await seedActor('nsfwdrawings', { summary: 'Draws' });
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
