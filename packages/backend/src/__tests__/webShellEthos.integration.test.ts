import { CrowdSourceApiError } from '@crowdsource.you/core';
import type { HydratedPost } from '@mention/shared-types';
import express from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * What an account whose Ethos is below zero is served, on the web shell's pages
 * and in their first frames, against REAL post rows and the REAL standing
 * service (`ethosStanding.ts`): only CrowdSource's answer is doubled.
 *
 * CrowdSource's own switch is the whole gate: while scoring is off its balance
 * read answers `503`, and then every page must be exactly what it is for an
 * account nobody scored. The sitemaps are in `seoSitemapBuild.integration.test.ts`
 * and the service's rules in `services/ethosStanding.test.ts`.
 */
// The real standing service; setup.ts doubles it for every other file.
vi.unmock('../services/accounts/ethosStanding');

vi.mock('../services/posts/PostHydrationService', () => ({
  postHydrationService: { hydratePosts: vi.fn() },
}));

const { balanceOf, standingStore } = vi.hoisted(() => ({
  balanceOf: vi.fn(),
  standingStore: new Map<string, unknown>(),
}));

vi.mock('../services/moderation/crowdSourceClient', () => ({
  getCrowdSourceClient: () => ({ ethos: { balanceOf } }),
}));

vi.mock('../utils/cache', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/cache')>();
  const { createMemoryCache } = await import('./helpers/memoryCache');
  return {
    ...actual,
    createCache: (config: Parameters<typeof actual.createCache>[0]) =>
      config.name === 'EthosStanding'
        ? createMemoryCache(standingStore)
        : actual.createCache(config),
  };
});

vi.mock('../services/accounts/userSummaryCache', () => ({
  mget: vi.fn(async () => new Map<string, unknown>()),
}));

const { byUsername, handles } = vi.hoisted(() => ({
  byUsername: vi.fn(),
  /** Each test account's handle, by its id. */
  handles: new Map<string, string>(),
}));

vi.mock('../utils/oxyHelpers', () => {
  const user = (id: string) => ({
    id,
    username: handles.get(id) ?? 'nate',
    name: { displayName: 'Someone' },
  });
  const client = () => ({
    users: {
      byUsername,
      getMany: async (ids: string[]) => ids.map(user),
      lookupMany: async (ids: string[]) => ({
        found: ids.map(user),
        missing: [],
        failed: [],
        error: undefined,
      }),
    },
    serviceRequest: async (_method: string, _url: string, body: { ids: string[] }) =>
      body.ids.map(user),
    withCallOptions: () => ({ users: { byUsername } }),
  });
  return { getServiceOxyClient: client, getWebShellProfileClient: client };
});

import webShellRoutes from '../routes/webShell.routes';
import { closePostgres, connectPostgres } from '../db/postgres';
import { resetEthosStanding } from '../services/accounts/ethosStanding';
import { postHydrationService } from '../services/posts/PostHydrationService';
import * as postRenderBudget from '../services/webshell/postRenderBudget';
import * as profileReadBudget from '../services/webshell/profileReadBudget';
import { hashtagPostList } from '../services/webshell/prerenderPostLists';
import { clearPostScope, postScope, seedPost } from './helpers/postFixtures';

const scope = postScope('web-shell-ethos');
const LOW = scope.user('low-ethos');
const FINE = scope.user('fine-ethos');

const SHELL =
  '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="mention-first-frame" content="1"><title>Mention</title></head>' +
  '<body><div id="root"></div></body></html>';

const INDEXED = '<meta data-mention-seo="true" name="robots" content="index,follow">';
const NOINDEX = '<meta data-mention-seo="true" name="robots" content="noindex,follow">';

/** Scoring on: CrowdSource gives every account its total. */
function scoringOn(totals: Record<string, number>) {
  balanceOf.mockImplementation(async (id: string) => ({
    userId: id,
    total: totals[id] ?? 0,
    trustTier: 'new',
    reviewableByJury: true,
  }));
}

/** Scoring off, as in production: no `ethos_settings` row, so every read is refused. */
function scoringOff() {
  balanceOf.mockRejectedValue(
    new CrowdSourceApiError({
      status: 503,
      code: 'service_unavailable',
      message: 'Ethos is not active',
    }),
  );
}

handles.set(LOW, 'lowethos');
handles.set(FINE, 'fineethos');

function makeApp() {
  const app = express();
  app.use('/', webShellRoutes);
  return app;
}

function stubProfiles() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL) => ({
      ok: true,
      status: 200,
      text: async () => SHELL,
      json: async () => ({}),
      url: String(url),
    })),
  );
  byUsername.mockImplementation(async (handle: string) => {
    const id = [...handles].find(([, known]) => known === handle)?.[0];
    if (!id) throw Object.assign(new Error('HTTP 404'), { status: 404 });
    return {
      id,
      username: handle,
      name: { displayName: 'Someone' },
      bio: 'my page https://example.com/me',
      links: ['https://example.com/me'],
    };
  });
}

function hydrate(id: string, userId: string, text: string) {
  vi.mocked(postHydrationService.hydratePosts).mockResolvedValue([
    {
      id,
      user: {
        id: userId,
        username: handles.get(userId),
        name: { displayName: 'Someone' },
      },
      content: { text },
    } as unknown as HydratedPost,
  ]);
}

async function post(oxyUserId: string): Promise<string> {
  const record = await seedPost(scope, {
    oxyUserId,
    authorship: [{ oxyUserId, role: 'owner', status: 'accepted' }],
  });
  return record.id;
}

const crawlProfile = (handle: string) =>
  request(makeApp()).get(`/@${handle}`).set('User-Agent', 'Googlebot/2.1');
const crawlPost = (id: string) =>
  request(makeApp()).get(`/p/${id}`).set('User-Agent', 'Googlebot/2.1');

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  standingStore.clear();
  balanceOf.mockReset();
  resetEthosStanding();
  profileReadBudget.resetProfileReadBudgetForTests();
  postRenderBudget.resetPostRenderBudgetForTests();
  stubProfiles();
});

afterEach(async () => {
  await clearPostScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

describe('an account whose Ethos is below zero', () => {
  describe('with scoring on', () => {
    beforeEach(() => scoringOn({ [LOW]: -5, [FINE]: 12 }));

    it('has a noindex profile page, in the head and in the header', async () => {
      const res = await crawlProfile('lowethos');

      expect(res.status).toBe(200);
      expect(res.text).toContain(NOINDEX);
      expect(res.text).not.toContain(INDEXED);
      expect(res.headers['x-robots-tag']).toBe('noindex');
      // Kept out of search results, not hidden from people: the page still renders and unfurls.
      expect(res.text).toContain('property="og:title"');
      expect(res.text).toContain('id="mention-prerender"');
      // Their bio's link is not followable, and noopener is kept beside it.
      expect(res.text).toContain(
        '<a href="https://example.com/me" rel="nofollow ugc noopener" target="_blank">',
      );
    });

    it('has noindex post pages, in the head and in the header', async () => {
      const id = await post(LOW);
      hydrate(id, LOW, 'a post by someone');

      const res = await crawlPost(id);

      expect(res.status).toBe(200);
      expect(res.text).toContain('content="noindex,follow"');
      expect(res.text).not.toContain(INDEXED);
      expect(res.headers['x-robots-tag']).toBe('noindex');
      expect(res.text).toContain('a post by someone');
    });

    it('is noindex in the document parts the Bloom edge merges, header included', async () => {
      const id = await post(LOW);
      hydrate(id, LOW, 'a post by someone');

      const res = await request(makeApp())
        .get(`/p/${id}`)
        .set('Accept', 'application/vnd.bloom.document+json')
        .set('X-Bloom-Document', 'parts')
        .set('User-Agent', 'Googlebot/2.1');

      expect(res.status).toBe(200);
      expect(res.headers['x-robots-tag']).toBe('noindex');
      expect(res.text).toContain('content=\\"noindex,follow\\"');
    });

    it('keeps their links nofollow ugc in the first frame, with noopener kept', async () => {
      const id = await post(LOW);
      hydrate(id, LOW, 'read https://example.com/page now');

      const res = await crawlPost(id);

      expect(res.text).toContain(
        '<a href="https://example.com/page" rel="nofollow ugc noopener" target="_blank">',
      );
      // No outbound link of theirs is followable.
      const links = [...res.text.matchAll(/<a [^>]*href="https?:\/\/(?!mention)[^"]*"[^>]*>/g)].map(
        (match) => match[0],
      );
      expect(links.length).toBeGreaterThan(0);
      for (const link of links) {
        expect(link).toMatch(
          /rel="[^"]*\bnofollow\b[^"]*\bugc\b|rel="[^"]*\bugc\b[^"]*\bnofollow\b/,
        );
      }
    });

    it('is left out of the lists a page links', async () => {
      const lowPost = await seedPost(scope, {
        oxyUserId: LOW,
        authorship: [{ oxyUserId: LOW, role: 'owner', status: 'accepted' }],
        hashtags: ['ethosscope'],
      });
      const finePost = await seedPost(scope, {
        oxyUserId: FINE,
        authorship: [{ oxyUserId: FINE, role: 'owner', status: 'accepted' }],
        hashtags: ['ethosscope'],
      });
      vi.mocked(postHydrationService.hydratePosts).mockImplementation(async (records) =>
        records.map(
          (record) =>
            ({
              id: record.id,
              user: { id: record.oxyUserId, username: 'u', name: { displayName: 'U' } },
              content: { text: 'a post about the tag with enough words to be listed here' },
            }) as unknown as HydratedPost,
        ),
      );

      const list = await hashtagPostList('ethosscope');

      expect(list.posts.map((item) => item.path)).toEqual([`/p/${finePost.id}`]);
      expect(list.posts.map((item) => item.path)).not.toContain(`/p/${lowPost.id}`);
    });

    it('leaves an account at zero or above exactly as it is', async () => {
      const id = await post(FINE);
      hydrate(id, FINE, 'a post by someone');

      const profile = await crawlProfile('fineethos');
      const page = await crawlPost(id);

      expect(profile.text).toContain(INDEXED);
      expect(profile.headers['x-robots-tag']).toBeUndefined();
      expect(page.text).toContain(INDEXED);
      expect(page.headers['x-robots-tag']).toBeUndefined();
    });

    it('is indexable again once their Ethos is back at zero or above', async () => {
      const id = await post(LOW);
      hydrate(id, LOW, 'a post by someone');
      expect((await crawlProfile('lowethos')).text).toContain(NOINDEX);
      expect((await crawlPost(id)).headers['x-robots-tag']).toBe('noindex');

      // Their Ethos recovers; the remembered verdict ages out.
      scoringOn({ [LOW]: 0 });
      standingStore.clear();

      const profile = await crawlProfile('lowethos');
      const page = await crawlPost(id);
      expect(profile.text).toContain(INDEXED);
      expect(profile.headers['x-robots-tag']).toBeUndefined();
      expect(page.text).toContain(INDEXED);
      expect(page.headers['x-robots-tag']).toBeUndefined();
    });
  });

  describe('with scoring off (CrowdSource refuses every read)', () => {
    beforeEach(() => scoringOff());

    it('is served exactly as an account nobody scored, profile and post', async () => {
      const id = await post(LOW);
      hydrate(id, LOW, 'a post by someone');

      const profile = await crawlProfile('lowethos');
      const page = await crawlPost(id);

      expect(profile.status).toBe(200);
      expect(profile.text).toContain(INDEXED);
      expect(profile.text).not.toContain(NOINDEX);
      expect(profile.headers['x-robots-tag']).toBeUndefined();
      expect(page.status).toBe(200);
      expect(page.text).toContain(INDEXED);
      expect(page.headers['x-robots-tag']).toBeUndefined();
    });

    it('asks CrowdSource once, not on every page view', async () => {
      const id = await post(LOW);
      hydrate(id, LOW, 'a post by someone');

      await crawlProfile('lowethos');
      await crawlPost(id);
      await crawlPost(id);
      await crawlProfile('fineethos');

      expect(balanceOf).toHaveBeenCalledTimes(1);
    });

    it('lists their posts as it always did', async () => {
      const lowPost = await seedPost(scope, {
        oxyUserId: LOW,
        authorship: [{ oxyUserId: LOW, role: 'owner', status: 'accepted' }],
        hashtags: ['ethosoff'],
      });
      vi.mocked(postHydrationService.hydratePosts).mockImplementation(async (records) =>
        records.map(
          (record) =>
            ({
              id: record.id,
              user: { id: record.oxyUserId, username: 'u', name: { displayName: 'U' } },
              content: { text: 'a post about the tag with enough words to be listed here' },
            }) as unknown as HydratedPost,
        ),
      );

      const list = await hashtagPostList('ethosoff');

      expect(list.posts.map((item) => item.path)).toEqual([`/p/${lowPost.id}`]);
    });
  });

  describe('when the read fails', () => {
    it('leaves the account indexable', async () => {
      balanceOf.mockRejectedValue(new Error('connect ECONNREFUSED'));
      const id = await post(LOW);
      hydrate(id, LOW, 'a post by someone');

      const profile = await crawlProfile('lowethos');
      const page = await crawlPost(id);

      expect(profile.text).toContain(INDEXED);
      expect(profile.headers['x-robots-tag']).toBeUndefined();
      expect(page.text).toContain(INDEXED);
      expect(page.headers['x-robots-tag']).toBeUndefined();
    });
  });
});
