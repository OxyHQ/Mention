import type { HydratedPost } from '@mention/shared-types';
import express from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * What Mention's internal test accounts (`@test`, `@test123`: `internalAccounts.ts`) are served,
 * against REAL post rows: their profile and post pages stay public and answer `200`, so a search
 * engine can read that they are `noindex,follow`, in the head and in the `X-Robots-Tag` header.
 * Every other account, a look-alike handle included, is served as it always was.
 *
 * Their exclusion from the sitemaps and IndexNow is in `seoSitemapBuild.integration.test.ts`.
 */
vi.mock('../services/posts/PostHydrationService', () => ({
  postHydrationService: { hydratePosts: vi.fn() },
}));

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
import { postHydrationService } from '../services/posts/PostHydrationService';
import * as postRenderBudget from '../services/webshell/postRenderBudget';
import * as profileReadBudget from '../services/webshell/profileReadBudget';
import { clearPostScope, postScope, seedPost } from './helpers/postFixtures';

const scope = postScope('web-shell-internal');
const TEST = scope.user('test');
const TEST123 = scope.user('test123');
const LOOKALIKE = scope.user('test1234');
const FINE = scope.user('fine');

const SHELL =
  '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="mention-first-frame" content="1"><title>Mention</title></head>' +
  '<body><div id="root"></div></body></html>';

const INDEXED = '<meta data-mention-seo="true" name="robots" content="index,follow">';
const NOINDEX = '<meta data-mention-seo="true" name="robots" content="noindex,follow">';

/** Each account's handle, as Oxy spells it: @test123's in mixed case. */
handles.set(TEST, 'test');
handles.set(TEST123, 'Test123');
handles.set(LOOKALIKE, 'test1234');
handles.set(FINE, 'fineaccount');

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
    const found = [...handles].find(([, known]) => known.toLowerCase() === handle.toLowerCase());
    if (!found) throw Object.assign(new Error('HTTP 404'), { status: 404 });
    return {
      id: found[0],
      username: found[1],
      name: { displayName: 'Someone' },
      bio: 'my page',
    };
  });
}

function hydrate(id: string, userId: string, text: string) {
  vi.mocked(postHydrationService.hydratePosts).mockResolvedValue([
    {
      id,
      user: { id: userId, username: handles.get(userId), name: { displayName: 'Someone' } },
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

const CRAWLERS = ['Googlebot/2.1', 'Mozilla/5.0 (X11; Linux x86_64) Firefox/130.0'];
const crawlProfile = (handle: string, agent = CRAWLERS[0]) =>
  request(makeApp()).get(`/@${handle}`).set('User-Agent', agent);
const crawlPost = (id: string, agent = CRAWLERS[0]) =>
  request(makeApp()).get(`/p/${id}`).set('User-Agent', agent);

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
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

describe.each([
  ['@test', 'test', TEST],
  ['@test123', 'test123', TEST123],
])('the internal test account %s', (_label, handle, id) => {
  it.each(CRAWLERS)(
    'has a public, noindex,follow profile page, in the head and the header (%s)',
    async (agent) => {
      const res = await crawlProfile(handle, agent);

      expect(res.status).toBe(200);
      expect(res.text).toContain(NOINDEX);
      expect(res.text).not.toContain(INDEXED);
      expect(res.headers['x-robots-tag']).toBe('noindex, follow');
      // Crawlable and shown to people: the page renders and unfurls as any other.
      expect(res.text).toContain('property="og:title"');
      expect(res.text).toContain('id="mention-prerender"');
    },
  );

  it.each(CRAWLERS)(
    'has a public, noindex,follow post page, in the head and the header (%s)',
    async (agent) => {
      const postId = await post(id);
      hydrate(postId, id, 'a post by a test account');

      const res = await crawlPost(postId, agent);

      expect(res.status).toBe(200);
      expect(res.text).toContain('content="noindex,follow"');
      expect(res.text).not.toContain(INDEXED);
      expect(res.headers['x-robots-tag']).toBe('noindex, follow');
      expect(res.text).toContain('a post by a test account');
    },
  );

  it('sends the header in the document parts the Bloom edge merges', async () => {
    const postId = await post(id);
    hydrate(postId, id, 'a post by a test account');

    const res = await request(makeApp())
      .get(`/p/${postId}`)
      .set('Accept', 'application/vnd.bloom.document+json')
      .set('X-Bloom-Document', 'parts')
      .set('User-Agent', 'Googlebot/2.1');

    expect(res.status).toBe(200);
    expect(res.headers['x-robots-tag']).toBe('noindex, follow');
    expect(res.text).toContain('content=\\"noindex,follow\\"');
  });

  it('is `noindex` on a boost of its post too, which repeats the words', async () => {
    const original = await post(id);
    const boost = await seedPost(scope, {
      oxyUserId: FINE,
      authorship: [{ oxyUserId: FINE, role: 'owner', status: 'accepted' }],
      boostOf: original,
    });
    hydrate(boost.id, FINE, 'a boost');

    const res = await crawlPost(boost.id);

    expect(res.status).toBe(200);
    expect(res.headers['x-robots-tag']).toBe('noindex, follow');
    expect(res.text).not.toContain(INDEXED);
  });
});

describe('every other account', () => {
  it('is indexed and carries no robots header, profile and post', async () => {
    const postId = await post(FINE);
    hydrate(postId, FINE, 'a post by someone');

    const profile = await crawlProfile('fineaccount');
    const page = await crawlPost(postId);

    expect(profile.status).toBe(200);
    expect(profile.text).toContain(INDEXED);
    expect(profile.headers['x-robots-tag']).toBeUndefined();
    expect(page.status).toBe(200);
    expect(page.text).toContain(INDEXED);
    expect(page.headers['x-robots-tag']).toBeUndefined();
  });

  it('is indexed when its handle only looks like a test account', async () => {
    const postId = await post(LOOKALIKE);
    hydrate(postId, LOOKALIKE, 'a post by someone');

    const profile = await crawlProfile('test1234');
    const page = await crawlPost(postId);

    expect(profile.text).toContain(INDEXED);
    expect(profile.headers['x-robots-tag']).toBeUndefined();
    expect(page.text).toContain(INDEXED);
    expect(page.headers['x-robots-tag']).toBeUndefined();
  });
});
