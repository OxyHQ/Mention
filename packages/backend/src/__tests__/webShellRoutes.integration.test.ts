import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { lookupManyOf } from './helpers/oxyLookup';
import express from 'express';
import request from 'supertest';
import { PostType } from '@mention/shared-types';
import type { ExternalIdentityReference } from '@oxy.so/contracts';

/**
 * `/@handle` and `/p/:id` web-shell rendering, against REAL post rows.
 *
 * ## Why the raw row has to be real
 *
 * The OG safety verdict is deliberately read from the RAW post rather than the
 * hydrated DTO, because the DTO exposes only a subset of the sensitivity
 * signals. The previous version supplied that raw row itself — a `Post.findById`
 * double whose `lean()` returned whatever the test wrote — so every gating case
 * asserted that `requiresContentWarning` agreed with a literal, and neither the
 * lookup nor the boost's second lookup could be wrong. Both are `loadPostRecord`
 * calls now, so each case writes the post it is about.
 *
 * `postHydrationService` stays a double: it is another suite's subject, and the
 * hydrated DTO is only the SOURCE of the card's image and text here — the gate
 * that decides whether either is emitted reads the row.
 */
vi.mock('../services/posts/PostHydrationService', () => ({
  postHydrationService: { hydratePosts: vi.fn() },
}));

const { getProfileByUsername, getUsersByIds, serviceRequest } = vi.hoisted(() => ({
  getProfileByUsername: vi.fn(),
  getUsersByIds: vi.fn(async (ids: string[]) =>
    ids.map((id) => ({ id, username: 'nate', name: { displayName: 'Nate' } })),
  ),
  serviceRequest: vi.fn(async (_method: string, _url: string, body: { ids: string[] }) =>
    body.ids.map((id) => ({ id, username: 'nate', name: { displayName: 'Nate' } })),
  ),
}));

const { cachedUserSummaries } = vi.hoisted(() => ({
  cachedUserSummaries: vi.fn(async (_ids: string[]) => new Map<string, unknown>()),
}));

vi.mock('../services/accounts/userSummaryCache', () => ({ mget: cachedUserSummaries }));

/**
 * The profile read goes through the process `OxyServer`'s call scope. Each
 * test stubs `fetch` for the Oxy answer, and this stands in for the SDK between
 * the two: the payload's `data` on a 2xx, an error carrying the status
 * otherwise, the transport's own rejection as it is.
 */
const { callOptions, byUsernameInScope } = vi.hoisted(() => ({
  callOptions: vi.fn(),
  byUsernameInScope: vi.fn(async (handle: string, _options?: { cache?: boolean }) => {
    const response = await globalThis.fetch(
      `https://api.oxy.test/profiles/username/${encodeURIComponent(handle)}`,
    );
    if (!response.ok) {
      throw Object.assign(new Error(`HTTP ${response.status}`), { status: response.status });
    }
    return ((await response.json()) as { data?: unknown })?.data;
  }),
}));

const { authorVisibilityStore } = vi.hoisted(() => ({
  authorVisibilityStore: new Map<string, unknown>(),
}));

// The suite has no Redis; the author-visibility cache gets a memory store so a
// warm page is observable. Every other cache keeps its Redis-less behaviour.
// A film whose license allows no derivatives names its original artwork's type, which its host states: not asked here.
vi.mock('../services/webshell/shareImage', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/webshell/shareImage')>()),
  originalImageType: async () => 'image/png',
}));

vi.mock('../utils/cache', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/cache')>();
  const { createMemoryCache } = await import('./helpers/memoryCache');
  return {
    ...actual,
    createCache: (config: Parameters<typeof actual.createCache>[0]) =>
      config.name === 'OxyAuthorVisibilityCache'
        ? createMemoryCache(authorVisibilityStore)
        : actual.createCache(config),
  };
});

const { profileLaneReads } = vi.hoisted(() => ({ profileLaneReads: vi.fn() }));

vi.mock('../utils/oxyHelpers', () => {
  const client = (lane?: boolean) => ({
    users: {
      byUsername: getProfileByUsername,
      getMany: getUsersByIds,
      lookupMany: (ids: string[]) => lookupManyOf(getUsersByIds)(ids),
    },
    serviceRequest,
    withCallOptions: (options: unknown) => {
      callOptions(options);
      if (lane) profileLaneReads();
      return { users: { byUsername: byUsernameInScope } };
    },
  });
  return {
    getServiceOxyClient: () => client(),
    // The profile page's own Oxy queue (`runtime/oxyClient.ts`): the same
    // stand-in, counted so a test can tell which queue a read waited in.
    getWebShellProfileClient: () => client(true),
  };
});

import { config } from '../config';
import { INDEXNOW_KEY } from '../services/webshell/indexNow';
import webShellRoutes from '../routes/webShell.routes';
import { updatePostRecord } from '../db/posts/postRepository';
import * as shellCache from '../services/webshell/webShellOgCache';
import { mapPostOg } from '../services/webshell/webShellRenderer';
import { invalidateOxyAuthorVisibility } from '../services/accounts/oxyAuthorVisibilityCache';
import { logger } from '../utils/logger';
import * as profileReadBudget from '../services/webshell/profileReadBudget';
import * as postRenderBudget from '../services/webshell/postRenderBudget';
import { postHydrationService } from '../services/posts/PostHydrationService';
import type { HydratedPost } from '@mention/shared-types';
import { closePostgres, connectPostgres, getDb } from '../db/postgres';
import {
  federatedActors,
  postBoostAds,
  postFilms,
  postOriginEngagement,
  userSettings,
} from '../db/schema';
import { resolveBannerUrl } from '../utils/mediaResolver';
import { eq } from 'drizzle-orm';
import { PostVisibility } from '@mention/shared-types';
import type { PostRecordInput } from '../db/posts/postRecord';
import { SUBSTANTIAL_TEXT, clearPostScope, postScope, seedPost } from './helpers/postFixtures';

// The ladder check asks the CDN (the suite is hermetic); `filmLadder.test.ts` covers it.
const ladder = vi.hoisted(() => ({ finished: true }));
vi.mock('../services/watch/filmLadder', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../services/watch/filmLadder')>()),
  hlsLadderFinished: async () => ladder.finished,
}));

const scope = postScope('web-shell');
const AUTHOR = scope.user('author');

const SHELL =
  '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="mention-first-frame" content="1"><title>Mention</title></head>' +
  '<body><div id="root"></div><script src="/_expo/static/js/web/entry.js" defer></script></body></html>';

/** An id that matches no row — the "missing post" case, and a browser fast-path probe. */
const ABSENT_POST_ID = '019616a0-0000-7000-8000-00000000cafe';

/** The profile's server-rendered `ProfilePage`. */
function profileJsonLd(html: string): Record<string, unknown> {
  const match =
    /<script data-mention-seo="true" type="application\/ld\+json">([\s\S]*?)<\/script>/.exec(html);
  if (!match) throw new Error('no JSON-LD in the document');
  return JSON.parse(match[1]) as Record<string, unknown>;
}

/** A gated post's card carries the brand image and nothing of the post's own. */
function expectOnlyBrandImage(html: string): void {
  const images = [...html.matchAll(/(?:og|twitter):image" content="([^"]+)"/g)].map(
    (match) => match[1],
  );
  expect(images.length).toBeGreaterThan(0);
  expect(new Set(images)).toEqual(new Set([`${config.web.origin}/og-image.jpg`]));
}

/** The document with the server's first-frame layer taken out. */
function withoutFirstFrame(html: string): string {
  return html.replace(
    /<div id="mention-prerender" data-mention-prerender>[\s\S]*?<\/main><\/div>/,
    '',
  );
}

function makeApp() {
  const app = express();
  app.use('/', webShellRoutes);
  return app;
}

/** Stub `global.fetch`: the shell fetch returns SHELL; the Oxy profile fetch returns `profile`. */
function stubFetch(profile: { ok: boolean; body?: unknown }) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string | URL) => {
      const href = String(url);
      if (href.includes('/profiles/username/')) {
        return {
          ok: profile.ok,
          status: profile.ok ? 200 : 404,
          json: async () => profile.body,
        } as Response;
      }
      return { ok: true, text: async () => SHELL } as unknown as Response;
    }),
  );
}

function stubPublicAuthor() {
  stubFetch({
    ok: true,
    body: { data: { id: AUTHOR, username: 'nate', name: { displayName: 'Nate' } } },
  });
}

/** A real post row by {@link AUTHOR}. */
async function seedOgPost(overrides: Partial<PostRecordInput> = {}): Promise<string> {
  const record = await seedPost(scope, {
    oxyUserId: AUTHOR,
    authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
    ...overrides,
  });
  return record.id;
}

/**
 * The hydrated DTO the crawler path maps into the card.
 *
 * Written per test rather than derived, because the card's IMAGE and TEXT are
 * exactly what the gate withholds — supplying them unconditionally is what makes
 * "no image was emitted" evidence about the gate rather than about an empty DTO.
 */
function mockHydrated(id: string, overrides: Partial<HydratedPost> = {}) {
  vi.mocked(postHydrationService.hydratePosts).mockResolvedValue([
    {
      id,
      user: {
        id: AUTHOR,
        username: 'nate',
        name: { displayName: 'Nate' },
        avatar: 'https://cdn/a.png',
      },
      content: { text: 'hi there' },
      ...overrides,
    } as unknown as HydratedPost,
  ]);
}

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(() => {
  authorVisibilityStore.clear();
  // The suite has no Redis, so the budget counts in-process; every test starts a fresh minute.
  profileReadBudget.resetProfileReadBudgetForTests();
  postRenderBudget.resetPostRenderBudgetForTests();
});

afterEach(async () => {
  await clearPostScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

/**
 * The rules of the robots.txt group that names `agent` (RFC 9309: a group is
 * its `User-agent` lines and the rules after them, up to the next group).
 */
function robotsGroup(text: string, agent: string): string | undefined {
  const groups: Array<{ agents: string[]; rules: string[] }> = [];
  let current: { agents: string[]; rules: string[] } | undefined;
  for (const line of text.split('\n')) {
    const agentMatch = /^User-agent:\s*(.+)$/i.exec(line);
    if (agentMatch) {
      if (!current || current.rules.length > 0) {
        current = { agents: [], rules: [] };
        groups.push(current);
      }
      current.agents.push(agentMatch[1].trim());
    } else if (current && /^(Allow|Disallow):/i.test(line)) {
      current.rules.push(line);
    }
  }
  const group = groups.find((candidate) => candidate.agents.includes(agent));
  return group ? `${group.rules.join('\n')}\n` : undefined;
}

describe('webShell routes (integration)', () => {
  beforeEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  // First shell request in this module: the process cache is genuinely cold.
  it('does not cache an empty homepage when the shell origin is unavailable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 503 })),
    );
    const response = await request(makeApp())
      .get('/')
      .set('Host', new URL(config.web.origin).hostname);
    expect(response.status).toBe(502);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['x-robots-tag']).toBe('noindex');
    expect(response.text).not.toContain('rel="canonical"');
    expect(response.text).not.toContain('og-image.jpg');
  });

  it('limits homepage preview to the apex root and leaves other SPA paths neutral', async () => {
    stubFetch({ ok: true });
    const app = makeApp();
    app.use((_req, res) => res.type('html').send(SHELL));
    const host = new URL(config.web.origin).hostname;
    const home = await request(app).get('/').set('Host', host);
    expect(home.status).toBe(200);
    // The front door revalidates like every other shell path: it names one
    // release's hashed JS, and the post-deploy apex smoke refuses anything a
    // browser may keep serving after a deploy.
    expect(home.headers['cache-control']).toBe('no-cache');
    expect(home.text).toContain(`rel="canonical" href="${config.web.origin}/"`);
    expect(home.text).toContain('og-image.jpg');
    expect(home.text).toContain('"@type":"WebApplication"');
    // What the page says, for a reader without JavaScript: its first frame, once (no `<noscript>` copy).
    expect(home.text).toContain(
      '<title data-mention-seo="true">Mention: social network for the Fediverse and Bluesky</title>',
    );
    expect(home.text).toContain(
      '<h1 class="mp-title">Mention: a social network connected to the Fediverse and Bluesky</h1>',
    );
    expect(home.text.match(/<h1\b/g)).toHaveLength(1);
    // What Mention is, and the footer's links, the legal ones at their final address.
    expect(home.text).toContain('<h2 class="mp-heading">What is Mention?</h2>');
    expect(home.text.match(/<footer[\s\S]*?<\/footer>/)?.[0].match(/<a href=/g)).toHaveLength(10);
    expect(home.text).toContain('<a href="/explore">');
    expect(home.text).toContain('<a href="https://oxy.so/transparency/legal/terms/">Terms</a>');
    // A separate link beside Privacy, never merged into it.
    expect(home.text).toContain('<a href="https://oxy.so/transparency/legal/privacy/">Privacy</a>');
    expect(home.text).toContain(
      '<a href="https://oxy.so/transparency/legal/health-privacy/">Consumer Health Data Privacy</a>',
    );

    // Each language is its own canonical page, naming all of them.
    for (const [path, lang, title] of [
      ['/', 'en', 'Mention: social network for the Fediverse and Bluesky'],
      ['/?hl=es', 'es', 'Mention: la red social del Fediverso y Bluesky'],
      ['/?hl=ca', 'ca', 'Mention: la xarxa social del Fedivers i Bluesky'],
    ]) {
      const variant = await request(app).get(path).set('Host', host);
      expect(variant.status).toBe(200);
      expect(variant.text).toContain(`<html lang="${lang}">`);
      expect(variant.text).toContain(`>${title}</title>`);
      expect(variant.text).toContain(`rel="canonical" href="${config.web.origin}${path}"`);
      expect(variant.text.match(/rel="alternate" hreflang=/g)).toHaveLength(4);
      expect(variant.text.match(/<h1\b/g)).toHaveLength(1);
    }

    for (const path of ['/missing-seo-route']) {
      const response = await request(app).get(path).set('Host', host);
      expect(response.text).toBe(SHELL);
      expect(response.text).not.toContain('rel="canonical"');
      expect(response.text).not.toContain('index,follow');
    }
    const api = await request(app).get('/').set('Host', new URL(config.web.apiOrigin).hostname);
    expect(api.text).toBe(SHELL);

    const explore = await request(app).get('/explore').set('Host', host);
    expect(explore.text).toContain(`rel="canonical" href="${config.web.origin}/explore"`);
    expect(explore.text).toContain('content="index,follow"');
    expect(explore.text).toContain(
      '<h1 class="mp-title">Explore Fediverse and Bluesky conversations on Mention</h1>',
    );
    expect(explore.text.match(/<h1\b/g)).toHaveLength(1);
  });

  it('serves explicit crawler policy with the canonical sitemap', async () => {
    const res = await request(makeApp()).get('/robots.txt');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/plain');
    // Self-contained: one `*` group, stating the content signal itself.
    expect(res.text.match(/^User-agent: \*$/gm)).toHaveLength(1);
    expect(res.text).toContain(
      'User-agent: *\nContent-Signal: search=yes,ai-train=no,use=reference\nAllow: /',
    );
    expect(res.text).toContain('Sitemap: https://mention.earth/sitemap.xml');
    // Unbounded and signed-in URL spaces are not crawled.
    expect(res.text).toContain('Disallow: /search\n');
    // The WebSite JSON-LD's SearchAction (`/search?q=…`) is a URL crawlers may fetch (noindex).
    expect(res.text).toContain('Allow: /\nAllow: /search?q=\n');
    expect(res.text).toContain('Disallow: /activity\n');
    expect(res.text).toContain('Disallow: /@*/followers\n');
    for (const tab of ['media', 'replies', 'likes', 'videos', 'posts', 'reposts', 'about']) {
      expect(res.text).toContain(`Disallow: /@*/${tab}\n`);
    }
    expect(res.text).toContain('Disallow: /p/*/quotes\n');
    // Remote profiles are indexed: nothing keeps any crawler of the web hosts off them.
    expect(res.text).not.toMatch(/Disallow: \/@\*@/);

    // Training crawlers are kept out; agents fetching on a person's request and
    // search engines have no group, so they read `*`.
    for (const agent of ['GPTBot', 'ClaudeBot', 'CCBot', 'meta-externalagent']) {
      expect(robotsGroup(res.text, agent)).toBe('Disallow: /\n');
    }
    expect(robotsGroup(res.text, 'Google-Extended')).toMatch(/^Allow: \/$/m);
    expect(robotsGroup(res.text, 'Google-Extended')).not.toMatch(/^Disallow: /m);
    for (const agent of ['AwarioSmartBot', 'AwarioRssBot']) {
      expect(robotsGroup(res.text, agent)).toBe('Disallow: /\n');
    }
    for (const agent of [
      'ChatGPT-User',
      'Claude-User',
      'Perplexity-User',
      'Google-Agent',
      'Amzn-User',
      'MistralAI-User',
      'Kimi-User',
      'OAI-SearchBot',
      'PerplexityBot',
      'Claude-SearchBot',
      'Googlebot',
      'Bingbot',
      'Applebot',
      'DuckDuckBot',
      'YandexBot',
      'Baiduspider',
      'PetalBot',
      'AhrefsBot',
    ]) {
      expect(robotsGroup(res.text, agent)).toBeUndefined();
    }
  });

  it.each(['/llms.txt', '/llms-full.txt'])(
    'serves %s as plain text on the web host',
    async (path) => {
      const res = await request(makeApp())
        .get(path)
        .set('Host', new URL(config.web.origin).hostname);

      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('text/plain; charset=utf-8');
      expect(res.text.startsWith('# Mention\n> Mention (mention.org) is a social network')).toBe(
        true,
      );
      expect(res.text).toContain('- [Sitemap](https://mention.org/sitemap.xml)');
      expect(res.text).not.toMatch(/open[ -]source|ad[ -]free|no ads/i);
    },
  );

  it('keeps the SEO tools off the API host and nobody else', async () => {
    const res = await request(makeApp())
      .get('/robots.txt')
      .set('Host', new URL(config.web.apiOrigin).hostname);

    expect(robotsGroup(res.text, 'AhrefsBot')).toMatch(/^Disallow: \/$/m);
    expect(robotsGroup(res.text, 'AhrefsBot')).not.toMatch(/^Allow: /m);
    expect(robotsGroup(res.text, '*')).not.toMatch(/^Disallow: \/$/m);
    expect(res.text).toContain('Sitemap: https://mention.earth/sitemap.xml');
  });

  it('serves the IndexNow key at /<key>.txt, and nothing at any other guess', async () => {
    const app = makeApp();

    const res = await request(app).get(`/${INDEXNOW_KEY}.txt`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/plain');
    expect(res.text).toBe(INDEXNOW_KEY);
    expect(INDEXNOW_KEY).toMatch(/^[0-9a-f]{32}$/);

    for (const guess of [`/${INDEXNOW_KEY.slice(1)}0.txt`, `/x/${INDEXNOW_KEY}.txt`]) {
      expect((await request(app).get(guess)).status).toBe(404);
    }
  });

  it('gives every search engine the same rules: none is singled out', async () => {
    const res = await request(makeApp()).get('/robots.txt');
    // RFC 9309 groups: the agents a group names, and the rules under them.
    const groups: { agents: string[]; rules: string[] }[] = [];
    for (const line of res.text.split('\n')) {
      const [field, ...rest] = line.split(':');
      const value = rest.join(':').trim();
      if (/^user-agent$/i.test(field.trim())) {
        const last = groups.at(-1);
        if (last && last.rules.length === 0) last.agents.push(value.toLowerCase());
        else groups.push({ agents: [value.toLowerCase()], rules: [] });
      } else if (/^(dis)?allow$/i.test(field.trim())) {
        groups.at(-1)?.rules.push(`${field.trim()}: ${value}`);
      }
    }
    const groupOf = (agent: string) =>
      groups.find((group) => group.agents.includes(agent.toLowerCase())) ??
      groups.find((group) => group.agents.includes('*'));
    const star = groupOf('*');
    for (const engine of [
      'Googlebot',
      'Bingbot',
      'YandexBot',
      'Yeti',
      'SeznamBot',
      'Applebot',
      'DuckDuckBot',
      'Qwantbot',
    ]) {
      expect(groupOf(engine)).toBe(star);
    }
    expect(star?.rules).toContain('Allow: /');
    expect(star?.rules.some((rule) => rule.startsWith('Disallow: /@*@'))).toBe(false);
  });

  it('sends a page with click-tracking parameters to the same URL without them', async () => {
    stubPublicAuthor();
    const host = new URL(config.web.origin).hostname;
    const res = await request(makeApp())
      .get('/@nate?utm_source=x&tab=media&fbclid=abc')
      .set('Host', host);

    expect(res.status).toBe(301);
    expect(res.headers.location).toBe('/@nate?tab=media');

    const bare = await request(makeApp()).get('/p/1?utm_medium=social').set('Host', host);
    expect(bare.status).toBe(301);
    expect(bare.headers.location).toBe('/p/1');
  });

  it('never redirects an ActivityPub fetch or the API host for tracking parameters', async () => {
    stubPublicAuthor();
    const host = new URL(config.web.origin).hostname;
    const ap = await request(makeApp())
      .get('/@nate?utm_source=x')
      .set('Host', host)
      .set('Accept', 'application/activity+json');
    expect(ap.status).toBe(302);
    expect(ap.headers.location).toContain('/ap/users/nate');

    // An uppercase spelling is sent to the actor's one id, never redirected on the way.
    const cased = await request(makeApp())
      .get('/@Nate')
      .set('Host', host)
      .set('Accept', 'application/activity+json');
    expect(cased.status).toBe(302);
    expect(cased.headers.location).toMatch(/\/ap\/users\/nate$/);

    const api = await request(makeApp())
      .get('/@nate?utm_source=x')
      .set('Host', new URL(config.web.apiOrigin).hostname);
    expect(api.status).toBe(200);
  });

  it('sends every other spelling of a page to its canonical URL in one hop', async () => {
    const hosts = [config.web.origin, ...config.web.aliasOrigins].map((o) => new URL(o).hostname);
    const canonicalHost = hosts[0];
    for (const host of hosts) {
      const cases: Array<[string, string]> = [
        ['/@adamsteer%40mapstodon.space', '/@adamsteer@mapstodon.space'],
        ['/%40adamsteer%40mapstodon.space?x=1', '/@adamsteer@mapstodon.space?x=1'],
        ['/%40Adam%40Mapstodon.Space/?utm_source=x&x=1', '/@adam@mapstodon.space?x=1'],
        ['/@Nate', '/@nate'],
        ['/@Nate/replies?x=1', '/@nate/replies?x=1'],
        ['/explore/', '/explore'],
        ['/hashtag/Mediatek', '/hashtag/mediatek'],
        ['/notifications/', '/notifications'],
        ['/watch/abc?mediaIndex=0', '/watch/abc'],
      ];
      for (const [from, to] of cases) {
        const res = await request(makeApp()).get(from).set('Host', host);
        expect(res.status, `${host}${from}`).toBe(301);
        // An alias host sends the page to the canonical origin at once: one hop, not two.
        expect(res.headers.location).toBe(
          host === canonicalHost ? to : `${config.web.origin}${to}`,
        );
      }
      const head = await request(makeApp()).head('/@a%40b.example').set('Host', host);
      expect(head.status).toBe(301);
      expect(head.headers.location).toBe(
        host === canonicalHost ? '/@a@b.example' : `${config.web.origin}/@a@b.example`,
      );
    }
  });

  it('never redirects ActivityPub, the API host or a non-GET for a spelling', async () => {
    stubPublicAuthor();
    const host = new URL(config.web.origin).hostname;
    const ap = await request(makeApp())
      .get('/@nate%40remote.example')
      .set('Host', host)
      .set('Accept', 'application/activity+json');
    expect(ap.status).not.toBe(301);

    const api = await request(makeApp())
      .get('/@nate%40remote.example')
      .set('Host', new URL(config.web.apiOrigin).hostname);
    expect(api.status).not.toBe(301);

    const post = await request(makeApp()).post('/explore/').set('Host', host);
    expect(post.status).not.toBe(301);
  });

  it('sends an alias host ActivityPub request for a page with no ActivityPub form to the canonical origin', async () => {
    const [, alias] = [config.web.origin, ...config.web.aliasOrigins].map(
      (origin) => new URL(origin).hostname,
    );
    for (const accept of [
      'application/activity+json',
      'application/ld+json; profile="https://www.w3.org/ns/activitystreams"',
    ]) {
      for (const [from, to] of [
        ['/', '/'],
        ['/@nymag.com@bsky.social', '/@nymag.com@bsky.social'],
        ['/@NYMag.com%40Bsky.Social/', '/@nymag.com@bsky.social'],
        ['/hashtag/ccc', '/hashtag/ccc'],
      ]) {
        const res = await request(makeApp()).get(from).set('Host', alias).set('Accept', accept);
        expect(res.status, from).toBe(301);
        expect(res.headers.location).toBe(`${config.web.origin}${to}`);
        expect(res.headers.vary).toContain('Accept');
      }
    }
  });

  describe("a post's video pages", () => {
    const host = new URL(config.web.origin).hostname;
    const VIDEO = {
      id: 'm1',
      type: 'video',
      url: 'https://cloud.oxy.so/v1',
      posterUrl: 'https://cloud.oxy.so/v1-poster',
      mime: 'video/mp4',
      width: 1920,
      height: 1080,
      durationSec: 42,
    };

    /** An indexable local post whose hydrated DTO carries `media`. */
    async function seedVideoPost(
      media: unknown[] = [VIDEO],
      raw: Partial<PostRecordInput> = {},
    ): Promise<string> {
      stubPublicAuthor();
      const postId = await seedOgPost({
        content: { variants: [{ source: 'author', text: 'a local post', tag: 'en' }] },
        ...raw,
      });
      mockHydrated(postId, {
        content: { text: 'a local post', media },
        engagement: { likes: 3, views: 90 },
        metadata: { createdAt: '2026-12-01T10:00:00.000Z' },
      } as unknown as Partial<HydratedPost>);
      return postId;
    }

    it("describes the post's video on its watch page, which is its canonical", async () => {
      const postId = await seedVideoPost();
      const res = await request(makeApp()).get(`/watch/${postId}`).set('Host', host);

      expect(res.status).toBe(200);
      expect(res.text).toContain(
        '<title data-mention-seo="true">a local post — Nate on Mention</title>',
      );
      expect(res.text).toContain(
        `<link data-mention-seo="true" rel="canonical" href="https://mention.earth/watch/${postId}">`,
      );
      expect(res.text).toContain('name="robots" content="index,follow"');
      expect(res.text).toContain('property="og:type" content="video.other"');
      expect(res.text).toContain('property="og:video" content="https://cloud.oxy.so/v1"');
      // The share image drawn from the poster (`shareImage.ts`).
      expect(res.text).toContain(
        `property="og:image" content="https://mention.earth/watch/${postId}/share.jpg"`,
      );
      expect(res.text).toContain('name="twitter:card" content="player"');
      expect(res.text).toContain(
        `name="twitter:player" content="https://mention.earth/embed/${postId}"`,
      );
      expect(res.text).toContain('type="application/json+oembed"');
      const jsonLd = profileJsonLd(res.text);
      expect(jsonLd['@type']).toBe('VideoObject');
      expect(jsonLd.duration).toBe('PT42S');
      expect(jsonLd.embedUrl).toBe(`https://mention.earth/embed/${postId}`);
    });

    it('names the watch page as the canonical of the clips page', async () => {
      const postId = await seedVideoPost();
      const res = await request(makeApp()).get(`/clips/${postId}`).set('Host', host);
      expect(res.status).toBe(200);
      expect(res.text).toContain(
        `<link data-mention-seo="true" rel="canonical" href="https://mention.earth/watch/${postId}">`,
      );
    });

    it('names the clips page as the canonical of a tall-only video, from both pages', async () => {
      const postId = await seedVideoPost([{ ...VIDEO, width: 1080, height: 1920 }]);
      const canonical = `rel="canonical" href="https://mention.earth/clips/${postId}"`;
      const res = await request(makeApp()).get(`/clips/${postId}`).set('Host', host);
      expect(res.text).toContain('name="robots" content="index,follow"');
      expect(res.text).toContain(canonical);
      expect(res.text).toContain('property="og:video:height" content="1920"');
      const watch = await request(makeApp()).get(`/watch/${postId}`).set('Host', host);
      expect(watch.text).toContain(canonical);

      const embed = await request(makeApp()).get(`/embed/${postId}`).set('Host', host);
      expect(embed.text).toContain(`href="https://mention.earth/clips/${postId}"`);
    });

    it('is a 404 for a missing post, and noindex with no canonical for one with no video', async () => {
      for (const path of ['/watch/no-such-post', '/clips/no-such-post']) {
        const missing = await request(makeApp()).get(path).set('Host', host);
        expect(missing.status, path).toBe(404);
        expect(missing.text).toContain('name="robots" content="noindex,nofollow"');
        expect(missing.text).toContain('Video not found');
      }

      const postId = await seedVideoPost([]);
      const text = await request(makeApp()).get(`/clips/${postId}`).set('Host', host);
      expect(text.text).toContain('name="robots" content="noindex,follow"');
      expect(text.text).not.toContain('rel="canonical"');
      expect(text.text).not.toContain('og:video');
    });

    it('shows nothing of a video behind a content warning', async () => {
      const postId = await seedVideoPost([VIDEO], { metadata: { isSensitive: true } });
      const res = await request(makeApp()).get(`/watch/${postId}`).set('Host', host);

      expect(res.text).toContain('name="robots" content="noindex,nofollow"');
      expect(res.text).not.toContain('cloud.oxy.so/v1');
      expectOnlyBrandImage(res.text);

      const embed = await request(makeApp()).get(`/embed/${postId}`).set('Host', host);
      expect(embed.status).toBe(403);
      expect(embed.text).not.toContain('<video');

      const oembed = await request(makeApp())
        .get('/oembed')
        .query({ url: `https://mention.earth/watch/${postId}` });
      expect(oembed.status).toBe(401);
    });

    it('serves the player alone, frameable by anyone, and only the player', async () => {
      const postId = await seedVideoPost();
      const res = await request(makeApp()).get(`/embed/${postId}`).set('Host', host);

      expect(res.status).toBe(200);
      expect(res.headers['content-security-policy']).toContain('frame-ancestors *');
      expect(res.headers['x-frame-options']).toBeUndefined();
      expect(res.headers['x-robots-tag']).toBe('noindex');
      expect(res.text).toContain('<video controls');
      expect(res.text).toContain('src="https://cloud.oxy.so/v1"');
      expect(res.text).toContain(`href="https://mention.earth/watch/${postId}"`);
      expect(res.text).not.toContain('<script');

      const watch = await request(makeApp()).get(`/watch/${postId}`).set('Host', host);
      expect(watch.headers['content-security-policy'] ?? '').not.toContain('frame-ancestors *');
    });

    it('shows the Boost funding the post on the player, until it ends', async () => {
      const postId = await seedVideoPost([VIDEO], {
        postClassification: { status: 'baseline' },
      });
      const embed = () => request(makeApp()).get(`/embed/${postId}`).set('Host', host);
      await getDb()
        .insert(postBoostAds)
        .values({
          id: `boost-${postId}`,
          postId,
          authorOxyUserId: AUTHOR,
          payerOxyUserId: AUTHOR,
          amountMinor: 500,
          currency: 'EUR',
          political: false,
          parameters: 'test',
          status: 'active',
          startsAt: new Date(),
          endsAt: new Date(Date.now() + 86_400_000),
        });
      try {
        const res = await embed();
        expect(res.text).toContain(`<a class="boost" href="https://mention.earth/p/${postId}"`);
        expect(res.text).toContain('aria-label="Boost, €5.00 received"');
        await getDb()
          .update(postBoostAds)
          .set({ status: 'completed' })
          .where(eq(postBoostAds.postId, postId));
        expect((await embed()).text).not.toContain('class="boost"');
      } finally {
        await getDb().delete(postBoostAds).where(eq(postBoostAds.postId, postId));
      }
    });

    it('answers an oEmbed video document for a watch, clips or post URL', async () => {
      const postId = await seedVideoPost();
      for (const path of ['watch', 'clips', 'p']) {
        const res = await request(makeApp())
          .get('/oembed')
          .query({ url: `https://mention.earth/${path}/${postId}`, format: 'json', maxwidth: 640 });
        expect(res.status).toBe(200);
        expect(res.headers['access-control-allow-origin']).toBe('*');
        expect(res.body).toMatchObject({
          version: '1.0',
          type: 'video',
          provider_name: 'Mention',
          title: 'a local post',
          author_name: 'Nate',
          width: 640,
          height: 360,
          thumbnail_url: 'https://cloud.oxy.so/v1-poster',
        });
        expect(res.body.html).toContain(`src="https://mention.earth/embed/${postId}"`);
      }
    });

    it('refuses an oEmbed for no video, another host or another format', async () => {
      const missing = await request(makeApp())
        .get('/oembed')
        .query({ url: 'https://mention.earth/watch/no-such-post' });
      expect(missing.status).toBe(404);
      const elsewhere = await request(makeApp())
        .get('/oembed')
        .query({ url: 'https://elsewhere.example/watch/abc' });
      expect(elsewhere.status).toBe(404);
      const xml = await request(makeApp())
        .get('/oembed')
        .query({ url: 'https://mention.earth/watch/abc', format: 'xml' });
      expect(xml.status).toBe(501);
    });
  });

  it('retires old numeric sitemap shards without falling through to HTML', async () => {
    const res = await request(makeApp()).get('/sitemaps/posts-42.xml');

    expect(res.status).toBe(410);
    expect(res.headers['content-type']).toContain('application/xml');
    expect(res.text).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(res.text).not.toContain('<html');
  });

  it('never builds a sitemap shard on a request', async () => {
    // Sitemaps are built by the scheduled `buildSitemaps` task (see
    // `seoSitemapBuild.integration.test.ts`); a request only reads the cache,
    // which the test setup's never-ready Redis leaves empty.
    const res = await request(makeApp()).get('/sitemaps/posts-2a-0.xml');

    expect(res.status).toBe(503);
    expect(res.headers['retry-after']).toBe('900');
    expect(serviceRequest).not.toHaveBeenCalled();
    expect(getProfileByUsername).not.toHaveBeenCalled();
  });

  it('serves the shell with profile OG for a crawler /@handle request', async () => {
    stubFetch({
      ok: true,
      body: { data: { username: 'nate', name: { displayName: 'Nate' }, bio: 'bio' } },
    });

    const res = await request(makeApp()).get('/@nate').set('User-Agent', 'Twitterbot/1.0');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.headers.location).toBeUndefined();
    expect(res.headers.vary).toContain('Accept');
    expect(res.headers.vary).not.toContain('User-Agent');
    expect(res.text).toContain(
      '<meta data-mention-seo="true" property="og:title" content="Nate (@nate) on Mention">',
    );
    expect(res.text).toContain('<title data-mention-seo="true">Nate (@nate) on Mention</title>');
    expect(res.text).not.toContain('<title>Mention</title>');
    // Head hints are always injected (browsers benefit; crawlers ignore them).
    expect(res.text).toContain('rel="preconnect"');
  });

  it('asks Oxy for the profile through the process client, uncached, within the OG budget', async () => {
    // The process `OxyServer` sends it with Mention's service token
    // (`runtime/oxyServiceIdentity.test.ts`): anonymous lookups share Oxy's
    // per-IP limit across every Mention task and turned ~9,800 page loads a
    // day into 503s (429 from Oxy).
    stubFetch({ ok: true, body: { data: { username: 'nate', name: { displayName: 'Nate' } } } });

    const res = await request(makeApp()).get('/@nate').set('User-Agent', 'Twitterbot/1.0');

    expect(res.status).toBe(200);
    expect(callOptions).toHaveBeenCalledWith({ deadline: 2500, retry: false });
    // The shell's own SWR cache holds it; a second SDK cache would outlive it.
    expect(byUsernameInScope).toHaveBeenCalledWith('nate', { cache: false });
  });

  const canonicalIdentity = {
    username: 'ssr-canonical@instagram.com',
    name: { displayName: 'Canonical SSR Person' },
    bio: 'Canonical SSR biography must stay on verified routes',
    avatar: 'https://cdn.example/ssr-canonical-private-route-avatar.png',
  };

  function provenAlias(handle: string): ExternalIdentityReference {
    return {
      canonicalAcct: handle,
      network: 'threads.net',
      protocol: 'activitypub',
      actorUri: 'https://bridge.example/actors/ssr-proof',
      transportAcct: 'ssr-transport@bridge.example',
      sourceUserId: 'ssr-source-user',
    };
  }

  function expectNoCanonicalProfile(res: request.Response) {
    expect(res.status).toBe(404);
    expect(res.headers.location).toBeUndefined();
    expect(res.text).toContain(
      '<meta data-mention-seo="true" name="robots" content="noindex,nofollow">',
    );
    expect(res.text).not.toContain('"@type":"ProfilePage"');
    expect(res.text).not.toContain(canonicalIdentity.name.displayName);
    expect(res.text).not.toContain(canonicalIdentity.bio);
    expect(res.text).not.toContain('ssr-canonical-private-route-avatar');
    expect(res.text).not.toContain('ssr-canonical@instagram.com');
    expect(res.text).not.toContain(canonicalIdentity.username);
  }

  it.each(['ssr-canonical@instagram.com', 'ssr-proven@threads.net'])(
    'renders canonical metadata for the Oxy-authorized handle %s',
    async (handle) => {
      stubFetch({
        ok: true,
        body: {
          data: {
            ...canonicalIdentity,
            externalIdentities: [provenAlias('ssr-proven@threads.net')],
          },
        },
      });

      const res = await request(makeApp()).get(`/@${handle}`).set('User-Agent', 'Twitterbot/1.0');

      expect(res.status).toBe(200);
      expect(res.text).toContain('"@type":"ProfilePage"');
      expect(res.text).toContain(canonicalIdentity.name.displayName);
      expect(res.text).toContain(canonicalIdentity.bio);
      expect(res.text).toContain('ssr-canonical-private-route-avatar');
      expect(res.text).toContain(
        '<link data-mention-seo="true" rel="canonical" href="https://mention.earth/@ssr-canonical@instagram.com">',
      );
    },
  );

  it.each(['/@'])('withholds canonical metadata from a transport handle at %s', async (prefix) => {
    stubFetch({
      ok: true,
      body: {
        data: {
          ...canonicalIdentity,
          externalIdentities: [provenAlias('ssr-proven@threads.net')],
        },
      },
    });

    const res = await request(makeApp())
      .get(`${prefix}ssr-transport@bridge.example`)
      .set('User-Agent', 'Twitterbot/1.0');

    expectNoCanonicalProfile(res);
  });

  it.each([
    { label: 'missing', proof: undefined },
    { label: 'incomplete', proof: [{ canonicalAcct: 'ssr-incomplete@threads.net' }] },
    {
      label: 'malformed',
      proof: [{ ...provenAlias('ssr-malformed@threads.net'), protocol: 'unverified' }],
    },
  ])('withholds canonical metadata when alias proof is $label', async ({ label, proof }) => {
    stubFetch({ ok: true, body: { data: { ...canonicalIdentity, externalIdentities: proof } } });

    const res = await request(makeApp())
      .get(`/@ssr-${label}@threads.net`)
      .set('User-Agent', 'Twitterbot/1.0');

    expectNoCanonicalProfile(res);
  });

  it('never points a federated profile card at the remote instance', async () => {
    // A federated avatar is an absolute URL on someone else's media host. Emitted
    // verbatim it made every card renderer fetch the image from that third party,
    // which is exactly what the media proxy exists to prevent — and, once the
    // bytes are mirrored, the proxy answers from our own copy instead.
    stubFetch({
      ok: true,
      body: {
        data: {
          username: 'user@remote.social',
          name: { displayName: 'User' },
          avatar: 'https://files.remote.social/avatars/1.png',
        },
      },
    });

    const res = await request(makeApp())
      .get('/@user@remote.social')
      .set('User-Agent', 'Twitterbot/1.0');

    expect(res.status).toBe(200);
    expect(res.text).toContain(
      '<meta data-mention-seo="true" property="og:image" content="http://localhost:4110/media/proxy?url=https%3A%2F%2Ffiles.remote.social%2Favatars%2F1.png&amp;variant=w320">',
    );
    // The card is every tag a renderer reads. The app's JSON bootstrap carries
    // the raw payload the app would fetch anyway and is never unfurled.
    const cardTags = res.text.match(/<(?:meta|link|title)\b[^>]*>/g)?.join('\n') ?? '';
    expect(cardTags).not.toContain('files.remote.social/avatars');
  });

  it("serves profile metadata, leaving the app's own body unmodified, to a browser", async () => {
    stubFetch({
      ok: true,
      body: { data: { username: 'nate', name: { displayName: 'Nate' }, bio: 'bio' } },
    });

    const res = await request(makeApp())
      .get('/@nate')
      .set('User-Agent', 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/125 Safari/537.36');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.text).toContain('<title data-mention-seo="true">Nate (@nate) on Mention</title>');
    expect(res.text).toContain(
      '<meta data-mention-seo="true" property="og:title" content="Nate (@nate) on Mention">',
    );
    expect(res.text).toContain(
      '<link data-mention-seo="true" rel="canonical" href="https://mention.earth/@nate">',
    );
    expect(res.text).toContain(
      '<meta data-mention-seo="true" name="robots" content="index,follow">',
    );
    expect(res.text).toContain('<div id="root"></div>');
    // The app's own body is untouched; the first frame is a layer ahead of it.
    expect(withoutFirstFrame(res.text).match(/<body[^>]*>[\s\S]*?<\/body>/)?.[0]).toBe(
      SHELL.match(/<body[^>]*>[\s\S]*?<\/body>/)?.[0],
    );
    expect(res.text).toContain('rel="preconnect"');
  });

  describe('profile bootstrap', () => {
    const bootstrapOf = (html: string): unknown => {
      const match = html.match(
        /<script type="application\/json" id="mention-bootstrap">([\s\S]*?)<\/script>/,
      );
      return match ? JSON.parse(match[1]) : undefined;
    };
    const privateOxyUserId = 'ssr-bootstrap-private-owner';

    afterEach(async () => {
      await getDb().delete(userSettings).where(eq(userSettings.oxyUserId, privateOxyUserId));
    });

    it('hands the app the public profile the page resolved, as inert JSON', async () => {
      stubFetch({
        ok: true,
        body: { data: { id: 'oxy-nate', username: 'nate', name: { displayName: 'Nate' } } },
      });

      const res = await request(makeApp()).get('/@nate/media');

      expect(res.status).toBe(200);
      expect(bootstrapOf(res.text)).toEqual({
        profile: {
          handle: 'nate',
          data: { id: 'oxy-nate', username: 'nate', name: { displayName: 'Nate' } },
        },
      });
    });

    it('cannot be closed or escaped by a profile value', async () => {
      const bio = '</script><script>alert(1)</script> & \u2028';
      stubFetch({ ok: true, body: { data: { id: 'oxy-nate', username: 'nate', bio } } });

      const res = await request(makeApp()).get('/@nate');

      expect(res.text).not.toContain('<script>alert(1)');
      expect(bootstrapOf(res.text)).toEqual({
        profile: { handle: 'nate', data: { id: 'oxy-nate', username: 'nate', bio } },
      });
    });

    it('carries nothing for a profile Mention does not publish', async () => {
      await getDb()
        .insert(userSettings)
        .values({ oxyUserId: privateOxyUserId, privacyProfileVisibility: 'private' });
      stubFetch({
        ok: true,
        body: { data: { id: privateOxyUserId, username: 'hidden', bio: 'private bio' } },
      });

      const res = await request(makeApp()).get('/@hidden');

      expect(res.status).toBe(404);
      expect(bootstrapOf(res.text)).toBeUndefined();
      expect(res.text).not.toContain(privateOxyUserId);
    });
  });

  it("serves a former channel at /@<handle> as a publication's page, an Organization", async () => {
    stubFetch({ ok: true, body: { data: { username: 'news', kind: 'channel' } } });

    const res = await request(makeApp()).get('/@news');

    expect(res.status).toBe(200);
    expect(res.text).toContain(
      '<link data-mention-seo="true" rel="canonical" href="https://mention.earth/@news">',
    );
    expect(res.text).toContain('"@type":"ProfilePage"');
    expect(res.text).toContain('"@type":"Organization"');
  });

  it.each([
    '/channels',
    '/channels/news',
    '/c/news',
    '/c/news/',
    '/c/news/about',
    '/c/news/settings',
    '/c/news/shop',
  ])('no longer answers the retired %s: no page and no redirect', async (path) => {
    const res = await request(makeApp()).get(path);

    expect(res.status).toBe(404);
    expect(res.headers.location).toBeUndefined();
  });

  it('renders a federated profile root with accented identity in head metadata', async () => {
    stubFetch({
      ok: true,
      body: {
        data: {
          username: 'aida_quilcue@x.com',
          name: { displayName: 'Aida Quilcué' },
          bio: 'Lideresa indígena y defensora de derechos humanos',
        },
      },
    });

    const res = await request(makeApp()).get('/@aida_quilcue@x.com');

    expect(res.status).toBe(200);
    expect(res.text).toContain('<div id="root"></div>');
    expect(res.text).toContain(
      '<link data-mention-seo="true" rel="canonical" href="https://mention.earth/@aida_quilcue@x.com">',
    );
    expect(res.text).toContain('"@type":"ProfilePage"');
    // Mention holds no actor row for it, so nothing says its origin lets
    // search engines in: served, not indexed.
    expect(res.text).toContain(
      '<meta data-mention-seo="true" name="robots" content="noindex,follow">',
    );
    // Its plain first frame: kept out of search engines, so no posts listed.
    expect(res.text).toContain('<h1 class="mp-title">');
    expect(res.text).not.toContain('Latest posts');
  });

  // 2026-12-01: a crawl of ~12,700 federated profiles filled the process's one
  // Oxy queue, and every other Oxy call of the process was refused with it.
  it("reads a profile page's profile through the page's own Oxy queue", async () => {
    stubFetch({ ok: true, body: { data: { username: 'lane_reader@x.com' } } });

    const res = await request(makeApp()).get('/@lane_reader@x.com');

    expect(res.status).toBe(200);
    expect(profileLaneReads).toHaveBeenCalledTimes(1);
    expect(callOptions).toHaveBeenCalledWith({ deadline: 2500, retry: false });
  });

  it("answers 503 without asking Oxy once the minute's profile read budget is spent", async () => {
    const draw = vi.spyOn(profileReadBudget, 'drawProfileRead').mockResolvedValueOnce(false);
    stubFetch({ ok: true, body: { data: { username: 'over_budget@x.com' } } });

    const refused = await request(makeApp()).get('/@over_budget@x.com');
    expect(refused.status).toBe(503);
    expect(refused.headers['retry-after']).toBe('60');
    expect(byUsernameInScope).not.toHaveBeenCalled();

    // Nothing was remembered: the next minute's request reads the profile.
    const served = await request(makeApp()).get('/@over_budget@x.com');
    expect(served.status).toBe(200);
    expect(byUsernameInScope).toHaveBeenCalledTimes(1);
    draw.mockRestore();
  });

  it('answers 503 with Retry-After when the profile queue is full, and caches nothing', async () => {
    byUsernameInScope.mockRejectedValueOnce(new Error('Request queue is full'));
    stubFetch({ ok: true, body: { data: { username: 'queue_full@x.com' } } });

    const refused = await request(makeApp()).get('/@queue_full@x.com');
    expect(refused.status).toBe(503);
    expect(refused.headers['retry-after']).toBe('60');
    expect(refused.headers['cache-control']).toBe('no-store');

    // Nothing was remembered: the next request reads the profile and is served.
    const served = await request(makeApp()).get('/@queue_full@x.com');
    expect(served.status).toBe(200);
  });

  it('serves a federated profile flagged by Oxy as noindex,follow', async () => {
    stubFetch({
      ok: true,
      body: { data: { username: 'remote', isFederated: true, type: 'federated' } },
    });

    const res = await request(makeApp()).get('/@remote');

    expect(res.status).toBe(200);
    expect(res.text).toContain(
      '<meta data-mention-seo="true" name="robots" content="noindex,follow">',
    );
    expect(res.text).toContain(
      '<link data-mention-seo="true" rel="canonical" href="https://mention.earth/@remote">',
    );
  });

  it('serves an adult account with none of its words or pictures, and no index', async () => {
    stubFetch({
      ok: true,
      body: {
        data: {
          id: AUTHOR,
          username: 'nate',
          name: { displayName: 'Kit' },
          bio: 'Find my onlyfans',
          avatar: 'https://cdn/adult.jpg',
        },
      },
    });

    const res = await request(makeApp()).get('/@nate');

    expect(res.status).toBe(200);
    expect(res.text).toContain(
      '<meta data-mention-seo="true" name="robots" content="noindex,nofollow">',
    );
    expect(res.text).toContain('content="@nate on Mention."');
    expect(res.text).not.toContain('application/ld+json');
    expect(res.text).not.toContain('id="mention-prerender"');
    expect(res.text).toContain(`property="og:image" content="${config.web.origin}/og-image.jpg"`);
  });

  it("serves a local profile's styled first frame, and a plain one for a colour it cannot paint", async () => {
    stubFetch({
      ok: true,
      body: { data: { id: AUTHOR, username: 'nate', name: { displayName: 'Nate' }, bio: 'Hola' } },
    });
    const plain = await request(makeApp()).get('/@nate');
    expect(plain.status).toBe(200);
    expect(plain.text).toContain('<div id="mention-prerender" data-mention-prerender>');
    expect(plain.text).toContain('<h1 class="mp-pf-name"><a href="/@nate">Nate</a></h1>');
    expect(plain.text).toContain('Hola</p>');

    // A colour whose palette the release does not serve: the plain frame.
    stubFetch({
      ok: true,
      body: {
        data: { id: AUTHOR, username: 'nate2', name: { displayName: 'Nate' }, color: '#ff0088' },
      },
    });
    const seeded = await request(makeApp()).get('/@nate2');
    expect(seeded.status).toBe(200);
    expect(seeded.text).not.toContain('mp-pf-name');
    expect(seeded.text).toContain('<h1 class="mp-title">Nate</h1>');
  });

  it("preloads a profile's banner at the URL the app's header asks for, its largest picture", async () => {
    await getDb()
      .insert(userSettings)
      .values({ oxyUserId: AUTHOR, profileHeaderImage: 'banner-file-id' })
      .onConflictDoUpdate({
        target: userSettings.oxyUserId,
        set: { profileHeaderImage: 'banner-file-id' },
      });
    try {
      stubFetch({
        ok: true,
        body: { data: { id: AUTHOR, username: 'nate', name: { displayName: 'Nate' } } },
      });
      const res = await request(makeApp()).get('/@nate');
      expect(res.status).toBe(200);
      const banner = resolveBannerUrl('banner-file-id') as string;
      expect(banner).toMatch(/^https:\/\//);
      expect(res.text).toContain(
        `<link rel="preload" as="image" href="${banner.replace(/&/g, '&amp;')}" fetchpriority="high" data-mention-lcp>`,
      );
    } finally {
      await getDb()
        .update(userSettings)
        .set({ profileHeaderImage: null })
        .where(eq(userSettings.oxyUserId, AUTHOR));
    }
  });

  it('serves a profile with a dark banner both covers, each preloaded for its colour scheme', async () => {
    await getDb()
      .insert(userSettings)
      .values({
        oxyUserId: AUTHOR,
        profileHeaderImage: 'banner-file-id',
        profileHeaderImageDark: 'banner-dark-file-id',
      })
      .onConflictDoUpdate({
        target: userSettings.oxyUserId,
        set: {
          profileHeaderImage: 'banner-file-id',
          profileHeaderImageDark: 'banner-dark-file-id',
        },
      });
    try {
      stubFetch({
        ok: true,
        body: { data: { id: AUTHOR, username: 'nate', name: { displayName: 'Nate' } } },
      });
      const res = await request(makeApp()).get('/@nate');
      expect(res.status).toBe(200);
      const light = (resolveBannerUrl('banner-file-id') as string).replace(/&/g, '&amp;');
      const dark = (resolveBannerUrl('banner-dark-file-id') as string).replace(/&/g, '&amp;');
      expect(res.text).toContain(
        `<link rel="preload" as="image" href="${light}" media="(prefers-color-scheme: light)" fetchpriority="high" data-mention-lcp>`,
      );
      expect(res.text).toContain(
        `<link rel="preload" as="image" href="${dark}" media="(prefers-color-scheme: dark)" fetchpriority="high" data-mention-lcp>`,
      );
    } finally {
      await getDb()
        .update(userSettings)
        .set({ profileHeaderImage: null, profileHeaderImageDark: null })
        .where(eq(userSettings.oxyUserId, AUTHOR));
    }
  });

  it("tells search engines a local profile's public post count", async () => {
    await seedOgPost();
    await seedOgPost();
    await seedOgPost({ visibility: 'private' });
    stubFetch({
      ok: true,
      body: {
        data: {
          id: AUTHOR,
          username: 'nate',
          name: { displayName: 'Nate' },
          _count: { followers: 5, following: 2 },
        },
      },
    });

    const res = await request(makeApp()).get('/@nate');

    expect(res.status).toBe(200);
    const entity = profileJsonLd(res.text).mainEntity as Record<string, unknown>;
    expect(entity.interactionStatistic).toEqual([
      {
        '@type': 'InteractionCounter',
        interactionType: 'https://schema.org/FollowAction',
        userInteractionCount: 5,
      },
    ]);
    expect(entity.agentInteractionStatistic).toEqual([
      {
        '@type': 'InteractionCounter',
        interactionType: 'https://schema.org/WriteAction',
        userInteractionCount: 2,
      },
      {
        '@type': 'InteractionCounter',
        interactionType: 'https://schema.org/FollowAction',
        userInteractionCount: 2,
      },
    ]);
  });

  it("describes a federated profile with its origin's totals and join date", async () => {
    const actorUri = `https://origin.example/users/${AUTHOR}`;
    await getDb()
      .insert(federatedActors)
      .values({
        protocol: 'activitypub',
        uri: actorUri,
        username: AUTHOR,
        domain: 'origin.example',
        acct: `${AUTHOR}@origin.example`,
        type: 'Person',
        oxyUserId: AUTHOR,
        followersUrl: `${actorUri}/followers`,
        followingUrl: `${actorUri}/following`,
        followersCount: 382900,
        followingCount: 743,
        remoteCreatedAt: new Date('2016-03-16T00:00:00.000Z'),
        lastFetchedAt: new Date(),
      });
    try {
      await seedOgPost();
      stubFetch({
        ok: true,
        body: {
          data: {
            id: AUTHOR,
            username: `${AUTHOR}@origin.example`,
            name: { displayName: 'Origin Person' },
            createdAt: '2026-03-29T12:35:35.711Z',
            _count: { followers: 0, following: 0 },
            type: 'federated',
            isFederated: true,
            federation: { actorUri, domain: 'origin.example' },
          },
        },
      });

      const res = await request(makeApp()).get(`/@${AUTHOR}@origin.example`);

      expect(res.status).toBe(200);
      const page = profileJsonLd(res.text);
      expect(page.dateCreated).toBe('2016-03-16T00:00:00.000Z');
      expect(page.mainEntity).toMatchObject({
        sameAs: [actorUri],
        interactionStatistic: [{ userInteractionCount: 382900 }],
        agentInteractionStatistic: [{ userInteractionCount: 1 }, { userInteractionCount: 743 }],
      });
    } finally {
      await getDb().delete(federatedActors).where(eq(federatedActors.uri, actorUri));
    }
  });

  describe("a federated profile's indexing", () => {
    const actorUri = `https://origin.example/users/${AUTHOR}`;
    const handle = `${AUTHOR}@origin.example`;

    async function serveRemoteProfile(
      values: Partial<typeof federatedActors.$inferInsert>,
      path = `/@${handle}`,
      oxyBio = 'Writes about rivers',
    ) {
      await getDb()
        .insert(federatedActors)
        .values({
          protocol: 'activitypub',
          uri: actorUri,
          username: AUTHOR,
          domain: 'origin.example',
          acct: handle,
          networkAcct: handle,
          type: 'Person',
          oxyUserId: AUTHOR,
          discoverable: true,
          indexable: true,
          lastFetchedAt: new Date(),
          ...values,
        });
      stubFetch({
        ok: true,
        body: {
          data: {
            id: AUTHOR,
            username: handle,
            name: { displayName: 'Origin Person' },
            bio: oxyBio,
            type: 'federated',
            isFederated: true,
            federation: { actorUri, domain: 'origin.example' },
          },
        },
      });
      return request(makeApp()).get(path);
    }

    afterEach(async () => {
      await getDb().delete(federatedActors).where(eq(federatedActors.uri, actorUri));
    });

    it('is indexed with a self-canonical on the web origin when its origin allows it', async () => {
      const res = await serveRemoteProfile({});

      expect(res.status).toBe(200);
      const self = `https://mention.earth/@${handle}`;
      expect(res.text).toContain(`<link data-mention-seo="true" rel="canonical" href="${self}">`);
      expect(res.text).toContain(
        `<meta data-mention-seo="true" property="og:url" content="${self}">`,
      );
      expect(res.text).toContain(
        '<meta data-mention-seo="true" name="robots" content="index,follow">',
      );
      expect(res.text).toContain(
        '<title data-mention-seo="true">Origin Person (@' + handle + ') on Mention</title>',
      );
      const page = profileJsonLd(res.text);
      expect(page.url).toBe(self);
      expect(page.mainEntity).toMatchObject({
        sameAs: [actorUri],
        description: 'Writes about rivers',
      });
    });

    it('is indexed when only its actor has a bio: the profile sitemap judges thinness by that', async () => {
      const res = await serveRemoteProfile({ summary: 'Writes about rivers' }, `/@${handle}`, '');

      expect(res.text).toContain(
        '<meta data-mention-seo="true" name="robots" content="index,follow">',
      );
    });

    it('is indexed when its origin states no `indexable` and it is discoverable', async () => {
      const res = await serveRemoteProfile({ indexable: null });

      expect(res.text).toContain(
        '<meta data-mention-seo="true" name="robots" content="index,follow">',
      );
    });

    it('stays noindex when its origin keeps it out of search engines', async () => {
      for (const optOut of [
        // Never read since Mention records `indexable`: nothing is known yet.
        { indexable: null, lastFetchedAt: new Date('2026-10-01T00:00:00.000Z') },
        { indexable: null, discoverable: false },
        { indexable: false },
        { discoverable: false },
      ]) {
        const res = await serveRemoteProfile(optOut);
        expect(res.status).toBe(200);
        expect(res.text).toContain(
          '<meta data-mention-seo="true" name="robots" content="noindex,follow">',
        );
        await getDb().delete(federatedActors).where(eq(federatedActors.uri, actorUri));
      }
    });

    it('keeps its sub-tabs noindex, without a canonical that names the root as their copy', async () => {
      const res = await serveRemoteProfile({}, `/@${handle}/media`);

      expect(res.status).toBe(200);
      expect(res.text).toContain(
        '<meta data-mention-seo="true" name="robots" content="noindex,follow">',
      );
      expect(res.text).not.toContain('rel="canonical"');
    });

    it('answers a segment that is no screen of a profile with a real 404', async () => {
      const res = await serveRemoteProfile({}, `/@${handle}/zzz`);

      expect(res.status).toBe(404);
      expect(res.text).toContain('name="robots" content="noindex,nofollow"');
    });
  });

  it('serves a federated profile that hides from signed-out readers as unavailable', async () => {
    const did = `did:plc:${AUTHOR}`;
    await getDb()
      .insert(federatedActors)
      .values({
        protocol: 'atproto',
        uri: did,
        username: AUTHOR,
        domain: 'bsky.social',
        acct: `${AUTHOR}.bsky.social`,
        oxyUserId: AUTHOR,
        requiresSignIn: true,
      });
    try {
      stubFetch({
        ok: true,
        body: { data: { id: AUTHOR, username: `${AUTHOR}@bsky.social`, bio: 'members only' } },
      });

      const res = await request(makeApp()).get(`/@${AUTHOR}@bsky.social`);

      expect(res.status).toBe(404);
      expect(res.text).toContain('content="noindex,nofollow"');
      expect(res.text).not.toContain('members only');
    } finally {
      await getDb().delete(federatedActors).where(eq(federatedActors.uri, did));
    }
  });

  describe('hashtag pages', () => {
    const apex = new URL(config.web.origin).hostname;

    it('lists the latest indexable posts and their other hashtags, never a gated post', async () => {
      stubFetch({ ok: true });
      const tag = `seolist${Date.now()}`;
      const shown = await seedOgPost({ hashtags: [tag, `${tag}beside`] });
      // Enough clean posts that one gated post is not what the tag is about.
      await seedOgPost({ hashtags: [tag] });
      await seedOgPost({ hashtags: [tag] });
      const gated = await seedOgPost({ hashtags: [tag], metadata: { isSensitive: true } });
      vi.mocked(postHydrationService.hydratePosts).mockImplementation(async (rows) =>
        (rows as { id: string }[]).map(
          (row) =>
            ({
              id: row.id,
              user: { id: AUTHOR, username: 'nate', name: { displayName: 'Nate' } },
              content: { text: `words of ${row.id}` },
            }) as unknown as HydratedPost,
        ),
      );

      const res = await request(makeApp()).get(`/hashtag/${tag}`).set('Host', apex);

      expect(res.status).toBe(200);
      expect(res.text).toContain(`<h1 class="mp-title">#${tag}</h1>`);
      expect(res.text).toContain(`<a href="/p/${shown}">`);
      expect(res.text).toContain(`words of ${shown}`);
      expect(res.text).toContain(`<a href="/hashtag/${tag}beside">#${tag}beside</a>`);
      expect(res.text).not.toContain(gated);
    });

    it('gives every spelling of a hashtag one canonical page, indexed while posts carry it', async () => {
      stubFetch({ ok: true });
      const tag = `seotag${Date.now()}`;
      await seedOgPost({ hashtags: [tag] });

      const other = await request(makeApp()).get(`/hashtag/${tag.toUpperCase()}`).set('Host', apex);
      expect(other.status).toBe(301);
      expect(other.headers.location).toBe(`/hashtag/${tag}`);

      const res = await request(makeApp()).get(`/hashtag/${tag}`).set('Host', apex);

      expect(res.status).toBe(200);
      expect(res.text).toContain(`<title data-mention-seo="true">#${tag} on Mention</title>`);
      expect(res.text).toContain(
        `<link data-mention-seo="true" rel="canonical" href="https://mention.earth/hashtag/${tag}">`,
      );
      expect(res.text).toContain(
        '<meta data-mention-seo="true" name="robots" content="index,follow">',
      );
      expect(res.text).toContain('"@type":"CollectionPage"');
    });

    it('does not index a hashtag no listable post carries', async () => {
      stubFetch({ ok: true });
      const tag = `emptytag${Date.now()}`;
      await seedOgPost({ hashtags: [tag], visibility: 'private' });

      const res = await request(makeApp()).get(`/hashtag/${tag}`).set('Host', apex);

      expect(res.status).toBe(200);
      expect(res.text).toContain(
        '<meta data-mention-seo="true" name="robots" content="noindex,follow">',
      );
    });

    it('does not index or describe an adult hashtag, by its name or its newest posts', async () => {
      stubFetch({ ok: true });
      const mixed = `seomixed${Date.now()}`;
      await seedOgPost({ hashtags: [mixed] });
      await seedOgPost({ hashtags: [mixed], metadata: { isSensitive: true } });

      for (const tag of [mixed, 'bigboobs']) {
        const res = await request(makeApp()).get(`/hashtag/${tag}`).set('Host', apex);

        expect(res.status).toBe(200);
        expect(res.text).toContain(
          '<meta data-mention-seo="true" name="robots" content="noindex,nofollow">',
        );
        expect(res.text).not.toContain('application/ld+json');
        expect(res.text).not.toContain('id="mention-prerender"');
      }
    });

    it('is a real 404 for something that is not a hashtag', async () => {
      stubFetch({ ok: true });
      const res = await request(makeApp()).get('/hashtag/%23%20%21').set('Host', apex);
      expect(res.status).toBe(404);
    });

    it('leaves every other host alone', async () => {
      stubFetch({ ok: true });
      const app = makeApp();
      app.use((_req, res) => res.status(418).end());
      const res = await request(app)
        .get('/hashtag/expo')
        .set('Host', new URL(config.web.apiOrigin).hostname);
      expect(res.status).toBe(418);
    });
  });

  it('302-redirects a local /@handle to the AP actor when Accept wants ActivityPub', async () => {
    stubFetch({ ok: true, body: {} });

    const res = await request(makeApp()).get('/@nate').set('Accept', 'application/activity+json');

    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`${config.web.origin}/ap/users/nate`);
  });

  it('does NOT AP-redirect a federated handle (@user@domain), serving the shell instead', async () => {
    stubFetch({ ok: false });

    const res = await request(makeApp())
      .get('/@user@remote.social')
      .set('Accept', 'application/ld+json');

    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.headers.location).toBeUndefined();
    expect(res.text).toContain('<div id="root"></div>');
    expect(res.text).not.toContain('data-mention-seo-fallback="true"');
  });

  /**
   * The 503 paths used to catch with a bare `catch {}`.
   *
   * A crawler sweeping deep links drew 48 of them in twelve minutes in
   * production with NOTHING in the log naming the path or the reason —
   * `fetchPostOg` reports at `debug`, which production does not emit — so the
   * only evidence was a status code on an `/unmatched` route label. A 503 that
   * cannot say what failed cannot be acted on, so each one now names itself.
   */
  it('names the dependency and the path when a post page degrades to 503', async () => {
    stubPublicAuthor();
    const postId = await seedOgPost();
    vi.mocked(postHydrationService.hydratePosts).mockRejectedValue(
      Object.assign(new Error('HTTP 429: Too Many Requests'), {
        status: 429,
        code: 'INTERNAL_ERROR',
      }),
    );
    const warn = vi.spyOn(logger, 'warn');

    const res = await request(makeApp())
      .get(`/p/${postId}`)
      .set('User-Agent', 'facebookexternalhit/1.1');

    expect(res.status).toBe(503);
    expect(res.headers['retry-after']).toBe('60');
    expect(warn).toHaveBeenCalledWith('[webShell] Post page resolution failed', {
      path: `/p/${postId}`,
      reason: 'HTTP 429: Too Many Requests',
      status: 429,
      code: 'INTERNAL_ERROR',
    });
  });

  it('names a profile page failure the same way, with the upstream status', async () => {
    // The Oxy SDK rejects with a PLAIN OBJECT, which `String(error)` would have
    // printed as `[object Object]`; the status is what says "rate budget".
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        if (String(url).includes('/profiles/username/')) {
          throw Object.assign(new Error('HTTP 429: Too Many Requests'), { status: 429 });
        }
        return { ok: true, text: async () => SHELL } as unknown as Response;
      }),
    );
    const warn = vi.spyOn(logger, 'warn');

    const res = await request(makeApp()).get('/@nate').set('User-Agent', 'Twitterbot/1.0');

    expect(res.status).toBe(503);
    expect(warn).toHaveBeenCalledWith('[webShell] Profile page resolution failed', {
      path: '/@nate',
      reason: 'HTTP 429: Too Many Requests',
      status: 429,
    });
  });

  it('answers a handle Oxy refuses as malformed with a 404, not a 503', async () => {
    // Oxy answers 400 for a lookup key no username can be (too short, too long).
    // That is a permanent "no such profile", and a 503 invited crawlers back to it.
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string | URL) => {
        if (String(url).includes('/profiles/username/')) {
          return { ok: false, status: 400, json: async () => ({}) } as Response;
        }
        return { ok: true, text: async () => SHELL } as unknown as Response;
      }),
    );
    const warn = vi.spyOn(logger, 'warn');

    const res = await request(makeApp()).get('/@ab').set('User-Agent', 'Googlebot/2.1');

    expect(res.status).toBe(404);
    expect(res.text).toContain('<title data-mention-seo="true">Profile not found</title>');
    expect(warn).not.toHaveBeenCalledWith(
      '[webShell] Profile page resolution failed',
      expect.anything(),
    );
  });

  // 2026-11-24..28: crawlers made 99% of the post pages rendered, nearly all
  // cold, and nothing bounded how fast they spent Mention's Oxy allowance.
  it("answers 503 before asking Oxy anything once the post pages' budget is spent", async () => {
    stubPublicAuthor();
    const postId = await seedOgPost();
    mockHydrated(postId);
    const draw = vi.spyOn(postRenderBudget, 'drawPostRender').mockResolvedValueOnce(false);

    const refused = await request(makeApp()).get(`/p/${postId}`).set('User-Agent', 'Googlebot/2.1');

    expect(refused.status).toBe(503);
    expect(refused.headers['retry-after']).toBe('60');
    expect(refused.headers['cache-control']).toBe('no-store');
    expect(postHydrationService.hydratePosts).not.toHaveBeenCalled();
    expect(byUsernameInScope).not.toHaveBeenCalled();

    // The next one is served, and drew its own token.
    const served = await request(makeApp()).get(`/p/${postId}`).set('User-Agent', 'Googlebot/2.1');
    expect(served.status).toBe(200);
    expect(draw).toHaveBeenCalledTimes(2);
    draw.mockRestore();
  });

  it("lets only the edge's verified-bot header, never a User-Agent, take the reserve", async () => {
    stubPublicAuthor();
    const postId = await seedOgPost();
    mockHydrated(postId);
    const draw = vi.spyOn(postRenderBudget, 'drawPostRender');

    await request(makeApp()).get(`/p/${postId}`).set('User-Agent', 'Googlebot/2.1');
    expect(draw).toHaveBeenLastCalledWith(expect.any(Number), { verifiedCrawler: false });

    await request(makeApp())
      .get(`/p/${postId}`)
      .set('User-Agent', 'Googlebot/2.1')
      .set(config.federation.crawlerSignalHeader, '1');
    expect(draw).toHaveBeenLastCalledWith(expect.any(Number), { verifiedCrawler: true });
    draw.mockRestore();
  });

  it('takes no token for a page whose card is cached, and one for its refresh', async () => {
    stubPublicAuthor();
    const postId = await seedOgPost();
    mockHydrated(postId);
    const held = vi.spyOn(shellCache, 'hasShellCached').mockResolvedValue(true);
    const draw = vi.spyOn(postRenderBudget, 'drawPostRender');
    // The suite has no Redis, so the "cached" card is computed: the refresh path.
    const res = await request(makeApp()).get(`/p/${postId}`).set('User-Agent', 'Googlebot/2.1');
    expect(res.status).toBe(200);
    expect(draw).toHaveBeenCalledTimes(1);

    // Refused, a refresh computed inline (the card left the cache between the
    // check and the read) fails like an outage: 503, nothing cached. Behind a
    // stale card it is only a refresh skipped (the cache serves the stale card).
    draw.mockResolvedValueOnce(false);
    const refused = await request(makeApp()).get(`/p/${postId}`).set('User-Agent', 'Googlebot/2.1');
    expect(refused.status).toBe(503);
    held.mockRestore();
    draw.mockRestore();
  });

  it('serves the shell with post OG for a crawler /p/:id request', async () => {
    stubPublicAuthor();
    const postId = await seedOgPost();
    mockHydrated(postId);

    const res = await request(makeApp())
      .get(`/p/${postId}`)
      .set('User-Agent', 'facebookexternalhit/1.1');

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.text).toContain(
      '<meta data-mention-seo="true" property="og:title" content="Nate on Mention: &quot;hi there&quot;">',
    );
    expect(res.text).toContain(
      `<meta data-mention-seo="true" property="og:url" content="https://mention.earth/p/${postId}">`,
    );
    // NOT the remote URL. A federated avatar lives on the remote instance's own
    // media host, and emitting it here made every card renderer — crawlers,
    // Slack, WhatsApp — fetch the image from that third party. Nothing outside
    // Oxy is asked for bytes on our behalf, so it goes through our proxy.
    expect(res.text).toContain(
      '<meta data-mention-seo="true" property="og:image" content="http://localhost:4110/media/proxy?url=https%3A%2F%2Fcdn%2Fa.png&amp;variant=w320">',
    );
    expect(res.text).not.toContain('content="https://cdn/a.png"');
  });

  it('renders an OG card for a post created AFTER the id cutover', async () => {
    // The route deliberately carries no id-shape guard: an `isValidObjectId`
    // test would refuse to render a card for every post minted since ids became
    // uuid v7, and the symptom is a silently plain shell rather than an error.
    stubPublicAuthor();
    const postId = await seedOgPost();
    expect(postId).not.toMatch(/^[a-f0-9]{24}$/);
    mockHydrated(postId);

    const res = await request(makeApp())
      .get(`/p/${postId}`)
      .set('User-Agent', 'facebookexternalhit/1.1');

    expect(res.text).toContain(
      '<meta data-mention-seo="true" property="og:title" content="Nate on Mention: &quot;hi there&quot;">',
    );
  });

  it("serves post metadata, leaving the app's own body unmodified, to a browser", async () => {
    stubPublicAuthor();
    const postId = await seedOgPost();

    const res = await request(makeApp())
      .get(`/p/${postId}`)
      .set(
        'User-Agent',
        'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/125 Safari/537.36',
      );

    expect(res.status).toBe(200);
    expect(res.text).toContain(
      '<title data-mention-seo="true">Nate on Mention: &quot;hi there&quot;</title>',
    );
    expect(res.text).toContain(
      '<meta data-mention-seo="true" property="og:title" content="Nate on Mention: &quot;hi there&quot;">',
    );
    expect(res.text).toContain('<div id="root"></div>');
    // The app's own body is untouched; the first frame is a layer ahead of it.
    expect(withoutFirstFrame(res.text).match(/<body[^>]*>[\s\S]*?<\/body>/)?.[0]).toBe(
      SHELL.match(/<body[^>]*>[\s\S]*?<\/body>/)?.[0],
    );
    expect(vi.mocked(postHydrationService.hydratePosts)).toHaveBeenCalled();
  });

  it('answers a handle with a literal percent sign with a 404, not a crash', async () => {
    stubFetch({ ok: false });

    const res = await request(makeApp()).get('/@100%25').set('User-Agent', 'Googlebot/2.1');

    expect(res.status).toBe(404);
  });

  it('returns a real noindex 404 for a missing post', async () => {
    stubPublicAuthor();

    const res = await request(makeApp())
      .get(`/p/${ABSENT_POST_ID}`)
      .set('User-Agent', 'Slackbot-LinkExpanding 1.0');

    expect(res.status).toBe(404);
    expect(res.text).toContain('<title data-mention-seo="true">Post not found</title>');
    expect(res.text).toContain(
      '<meta data-mention-seo="true" name="robots" content="noindex,nofollow">',
    );
    expect(res.text).toContain('<div id="root"></div>');
    expect(res.text).not.toContain('data-mention-seo-fallback="true"');
  });

  it("sends a published catalog film's post to its page, and answers a draft's as no post at all", async () => {
    stubPublicAuthor();
    const postId = await seedOgPost({
      type: PostType.FILM,
      visibility: PostVisibility.CATALOG,
      status: 'published',
      content: {
        variants: [{ tag: 'en', source: 'author', text: 'A test film' }],
        media: [
          {
            id: '0193a1b2c3d47e5f8a9b0c1d2e3f4a5b',
            type: 'video',
            hlsReadyAt: '2026-12-01T12:00:00.000Z',
            width: 1920,
            height: 1080,
            durationSec: 600,
          },
        ],
      },
    });
    const slug = `test-film-${ABSENT_POST_ID.slice(-4)}`;
    await getDb()
      .insert(postFilms)
      .values({
        postId,
        slug,
        kind: 'short',
        title: 'A test film',
        synopsis: [{ language: 'en', text: 'A test.' }],
        year: 2026,
        runtimeMinutes: 10,
        director: 'Someone',
        videoFileId: '0193a1b2c3d47e5f8a9b0c1d2e3f4a5b',
        licenseName: 'CC BY 4.0',
        licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
        attribution: 'Credit',
        rightsSourceUrl: 'https://example.org/film',
        rightsLicensor: 'Licensor',
        rightsLicense: 'CC BY 4.0',
        catalogStatus: 'draft',
      });

    // Every address naming the post by its id: its page, its video's pages, and its author's profile.
    const host = new URL(config.web.origin).hostname;
    const addresses = [
      `/p/${postId}`,
      `/watch/${postId}`,
      `/clips/${postId}`,
      `/@mention/posts/${postId}`,
    ];
    // Its page is its id's (`/watch/<id>`), so the others are sent there and it needs no redirect.
    const redirected = addresses.filter((path) => path !== `/watch/${postId}`);
    const get = (path: string) =>
      request(makeApp())
        .get(path)
        .set('Host', host)
        .set('User-Agent', 'Slackbot-LinkExpanding 1.0');

    // A draft: nothing there, and nothing names its slug.
    for (const path of addresses) {
      const draft = await get(path);
      expect(draft.status, path).toBe(404);
      expect(draft.headers.location).toBeUndefined();
      expect(draft.text).not.toContain(slug);
    }
    expect((await get(`/p/${postId}`)).text).toContain(
      '<title data-mention-seo="true">Post not found</title>',
    );

    await getDb()
      .update(postFilms)
      .set({ catalogStatus: 'published' })
      .where(eq(postFilms.postId, postId));
    // Published, but its ladder is only partly stored: its page does not show, so no address sends there
    // (a redirect would only lead to a 404), and none of them is a page of its own.
    ladder.finished = false;
    try {
      for (const path of addresses) {
        const encoding = await get(path);
        expect(encoding.status, path).toBe(404);
        expect(encoding.headers.location).toBeUndefined();
      }
    } finally {
      ladder.finished = true;
    }
    for (const path of redirected) {
      const published = await get(path);
      expect(published.status, path).toBe(301);
      expect(published.headers.location).toBe(`/watch/${postId}`);
    }
    // Its slug is sent to its id whatever its stream: the id's page then answers.
    expect((await get(`/watch/${slug}`)).headers.location).toBe(`/watch/${postId}`);
  });

  describe("a catalog film's pages", () => {
    const FILM_VIDEO = '0193a1b2c3d47e5f8a9b0c1d2e3f4a5b';
    const FILM_STILL = '0193a1b2c3d47e5f8a9b0c1d2e3f4a5c';
    const FILM_LOGO = '0193a1b2c3d47e5f8a9b0c1d2e3f4a5d';
    const slug = `id-film-${ABSENT_POST_ID.slice(-4)}`;
    let filmId = '';
    const host = new URL(config.web.origin).hostname;
    const get = (path: string) =>
      request(makeApp())
        .get(path)
        .set('Host', host)
        .set('User-Agent', 'Slackbot-LinkExpanding 1.0');

    beforeEach(async () => {
      stubPublicAuthor();
      filmId = await seedOgPost({
        type: PostType.FILM,
        visibility: PostVisibility.CATALOG,
        status: 'published',
        content: {
          variants: [{ tag: 'en', source: 'author', text: 'An id film' }],
          media: [
            {
              id: FILM_VIDEO,
              type: 'video',
              hlsReadyAt: '2026-12-01T12:00:00.000Z',
              width: 1920,
              height: 1080,
              durationSec: 600,
            },
            { id: FILM_STILL, type: 'image', width: 1672, height: 941 },
            { id: FILM_LOGO, type: 'image', width: 600, height: 120 },
          ],
        },
      });
      await getDb()
        .insert(postFilms)
        .values({
          postId: filmId,
          backdropFileId: FILM_STILL,
          titleLogoFileId: FILM_LOGO,
          titleLogos: [
            {
              language: 'en',
              fileId: FILM_LOGO,
              title: 'An id film',
              alt: 'An id film',
              source: 'adapted',
            },
          ],
          slug,
          kind: 'short',
          title: 'An id film',
          synopsis: [{ language: 'en', text: 'A film named by its id.' }],
          year: 2026,
          runtimeMinutes: 10,
          director: 'Someone',
          videoFileId: FILM_VIDEO,
          licenseName: 'CC BY 4.0',
          licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
          attribution: 'Credit',
          rightsSourceUrl: 'https://example.org/film',
          rightsLicensor: 'Licensor',
          rightsLicense: 'CC BY 4.0',
          catalogStatus: 'published',
          allowsDerivatives: true,
          subtitles: [
            {
              language: 'en',
              label: 'English',
              vtt: 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello\n',
              credit: 'Someone',
              creditUrl: 'https://example.org/subtitles',
              licenseName: 'CC BY 4.0',
              licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
            },
          ],
        });
    });

    it('is served at its id with the id as its canonical, og:url and JSON-LD address', async () => {
      const page = `${config.web.origin}/watch/${filmId}`;
      const res = await get(`/watch/${filmId}`);
      expect(res.status).toBe(200);
      expect(res.text).toContain(`rel="canonical" href="${page}"`);
      expect(res.text).toContain(`property="og:url" content="${page}"`);
      expect(res.text).toContain(`"@id":"${page}#movie"`);
      expect(res.text).toContain('content="index,follow"');
      // Nothing of the page names its slug: its address is its id's alone.
      expect(res.text).not.toContain(slug);
    });

    it('sends every address under its slug to the same one under its id, the query kept', async () => {
      const cases: [string, string][] = [
        [`/watch/${slug}`, `/watch/${filmId}`],
        [`/watch/${slug}?hl=es`, `/watch/${filmId}?hl=es`],
        [`/watch/${slug}?t=192&list=abc`, `/watch/${filmId}?t=192&list=abc`],
        [`/watch/${slug}/share.jpg`, `/watch/${filmId}/share.jpg`],
        [`/watch/${slug}/share.jpg?v=2`, `/watch/${filmId}/share.jpg?v=2`],
        [`/watch/${slug}/subtitles/en.vtt`, `/watch/${filmId}/subtitles/en.vtt`],
        [`/watch/${slug}/anything/else`, `/watch/${filmId}/anything/else`],
      ];
      for (const [from, to] of cases) {
        const res = await get(from);
        expect(res.status, from).toBe(301);
        expect(res.headers.location, from).toBe(to);
      }
    });

    it('serves its subtitles at its id, and answers a slug that names no film as it always did', async () => {
      const vtt = await get(`/watch/${filmId}/subtitles/en.vtt`);
      expect(vtt.status).toBe(200);
      expect(vtt.headers['content-type']).toContain('text/vtt');
      expect(vtt.text).toContain('Hello');
      expect((await get(`/watch/${filmId}/subtitles/fr.vtt`)).status).toBe(404);
      for (const path of [
        '/watch/no-such-film',
        '/watch/no-such-film/share.jpg',
        '/watch/no-such-film/subtitles/en.vtt',
      ]) {
        const res = await get(path);
        expect(res.status, path).toBe(404);
        expect(res.headers.location, path).toBeUndefined();
      }
    });

    it('keeps a NoDerivatives film’s original artwork at its id’s share address, and at its slug’s through the id', async () => {
      await getDb()
        .update(postFilms)
        .set({
          licenseName: 'CC BY-ND 4.0',
          licenseUrl: 'https://creativecommons.org/licenses/by-nd/4.0/',
          allowsDerivatives: false,
        })
        .where(eq(postFilms.postId, filmId));
      const share = await get(`/watch/${filmId}/share.jpg`);
      expect(share.status).toBe(302);
      expect(share.headers.location).toContain(FILM_STILL);
      // The page names that file, not a drawn card.
      const page = await get(`/watch/${filmId}`);
      expect(page.text).toContain(FILM_STILL);
      expect(page.text).not.toContain(`/watch/${filmId}/share.jpg`);
      // The old address: one permanent hop to the id's, which answers as above.
      const old = await get(`/watch/${slug}/share.jpg`);
      expect(old.status).toBe(301);
      expect(old.headers.location).toBe(`/watch/${filmId}/share.jpg`);
    });

    it('is listed in the sitemap at its id, never at its slug', async () => {
      const res = await get('/sitemaps/static.xml');
      expect(res.status).toBe(200);
      expect(res.text).toContain(`<loc>${config.web.origin}/watch/${filmId}</loc>`);
      expect(res.text).not.toContain(slug);
    });

    describe('shown in some countries only', () => {
      beforeEach(async () => {
        await getDb()
          .update(postFilms)
          .set({ allowedCountries: ['US', 'CA'] })
          .where(eq(postFilms.postId, filmId));
      });

      const inCountry = (path: string, country?: string) => {
        const call = get(path);
        return country ? call.set('CF-IPCountry', country) : call;
      };

      it('serves its subtitles only where it is shown, never from a cache another country shares, and names nothing elsewhere', async () => {
        for (const country of ['US', 'ca']) {
          const res = await inCountry(`/watch/${filmId}/subtitles/en.vtt`, country);
          expect(res.status, country).toBe(200);
          expect(res.text).toContain('Hello');
          expect(res.headers['cache-control']).toBe('private, no-store');
        }
        // Another country, an unknown one (no header, `XX`, Tor's `T1`): the answer of a film with no such track.
        for (const country of ['ES', 'XX', 'T1', undefined]) {
          const res = await inCountry(`/watch/${filmId}/subtitles/en.vtt`, country);
          expect(res.status, String(country)).toBe(404);
          expect(res.text, String(country)).not.toContain('Hello');
          expect(res.headers['cache-control'], String(country)).toBe('no-store');
        }
      });

      it('answers its share image 451 outside its countries, and names its title logo to no reader there', async () => {
        // A film whose license allows no derivatives shares its original artwork: the answer inside is a redirect.
        await getDb()
          .update(postFilms)
          .set({
            licenseName: 'CC BY-ND 4.0',
            licenseUrl: 'https://creativecommons.org/licenses/by-nd/4.0/',
            allowsDerivatives: false,
          })
          .where(eq(postFilms.postId, filmId));
        const shown = await inCountry(`/watch/${filmId}/share.jpg`, 'US');
        expect(shown.status).toBe(302);
        expect(shown.headers['cache-control']).toBe('private, max-age=3600');
        for (const country of ['ES', 'XX', 'T1', undefined]) {
          const res = await inCountry(`/watch/${filmId}/share.jpg`, country);
          expect(res.status, String(country)).toBe(451);
          expect(res.headers['cache-control'], String(country)).toBe('private, no-store');
          expect(res.headers.vary ?? '', String(country)).toContain('CF-IPCountry');
          expect(res.headers.location, String(country)).toBeUndefined();
          expect(res.text, String(country)).not.toContain(FILM_STILL);
          expect(res.text, String(country)).not.toContain(FILM_LOGO);
        }
        // Its old address under the slug is sent to the id's first, whatever the reader's country.
        expect((await inCountry(`/watch/${slug}/share.jpg`, 'ES')).status).toBe(301);
      });

      it('names its artwork and title logo to nobody outside its countries, in its page or its head', async () => {
        for (const country of ['ES', 'XX', undefined]) {
          const hidden = await inCountry(`/watch/${filmId}`, country);
          expect(hidden.text, String(country)).not.toContain(FILM_LOGO);
          expect(hidden.text, String(country)).not.toContain(FILM_STILL);
          expect(hidden.text, String(country)).not.toContain('share.jpg');
          expect(hidden.text, String(country)).toContain('property="og:image" content="');
        }
        const shown = await inCountry(`/watch/${filmId}`, 'US');
        expect(shown.text).toContain('share.jpg');
      });

      it('is a page of its own to each reader, indexed only where it is shown, naming no film elsewhere', async () => {
        const shown = await inCountry(`/watch/${filmId}`, 'US');
        expect(shown.status).toBe(200);
        expect(shown.text).toContain('content="index,follow"');
        expect(shown.headers['cache-control']).toBe('private, no-store');
        for (const country of ['ES', 'XX', undefined]) {
          const hidden = await inCountry(`/watch/${filmId}`, country);
          expect(hidden.text, String(country)).toContain('content="noindex,follow"');
          expect(hidden.text, String(country)).not.toContain('A film named by its id.');
          expect(hidden.text, String(country)).not.toContain('VideoObject');
          expect(hidden.headers['cache-control'], String(country)).toBe('private, no-store');
        }
      });
    });

    it('treats an empty list of countries as worldwide', async () => {
      await getDb()
        .update(postFilms)
        .set({ allowedCountries: [] })
        .where(eq(postFilms.postId, filmId));
      const res = await get(`/watch/${filmId}/subtitles/en.vtt`);
      expect(res.status).toBe(200);
      expect(res.headers['cache-control']).not.toBe('private, no-store');
    });

    it('names no page for a draft, at its id or its slug', async () => {
      await getDb()
        .update(postFilms)
        .set({ catalogStatus: 'draft' })
        .where(eq(postFilms.postId, filmId));
      try {
        for (const path of [`/watch/${filmId}`, `/watch/${slug}`, `/watch/${slug}/share.jpg`]) {
          const res = await get(path);
          expect(res.status, path).toBe(404);
          expect(res.headers.location, path).toBeUndefined();
        }
      } finally {
        await getDb()
          .update(postFilms)
          .set({ catalogStatus: 'published' })
          .where(eq(postFilms.postId, filmId));
      }
    });
  });

  it("leaves a post that is no film to its author's profile, and answers a missing one there as a 404", async () => {
    const host = new URL(config.web.origin).hostname;
    stubPublicAuthor();
    const postId = await seedOgPost({});
    const kept = await request(makeApp()).get(`/@nate/posts/${postId}`).set('Host', host);
    expect(kept.status).not.toBe(301);
    expect(kept.status).not.toBe(404);
    const missing = await request(makeApp())
      .get(`/@nate/posts/${ABSENT_POST_ID}`)
      .set('Host', host);
    expect(missing.status).toBe(404);
  });
});

/**
 * An unfurl renders at full size for everyone in a Slack/Discord/iMessage thread,
 * with no content warning and nobody having opted in — so a post that is only safe
 * behind a warning must contribute NO image and none of its body text.
 *
 * These assert on the rendered HTML rather than an internal flag: the `<meta>` tag is
 * the thing that leaks.
 */
describe('webShell post OG sensitivity gate', () => {
  const SENSITIVE_BODY = 'graphic body text nobody in the chat asked to see';

  /** A real post carrying `raw`, plus the DTO whose image and text the gate withholds. */
  async function seedGatedPost(
    raw: Partial<PostRecordInput>,
    text = SENSITIVE_BODY,
  ): Promise<string> {
    const postId = await seedOgPost(raw);
    mockHydrated(postId, {
      content: { text, media: [{ url: 'https://cdn/sensitive.jpg' }] },
    } as unknown as Partial<HydratedPost>);
    return postId;
  }

  async function crawl(postId: string) {
    return request(makeApp()).get(`/p/${postId}`).set('User-Agent', 'facebookexternalhit/1.1');
  }

  beforeEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    stubPublicAuthor();
  });

  it('emits NO og:image for a post flagged sensitive by the classifier', async () => {
    const postId = await seedGatedPost({
      postClassification: { sensitive: true, status: 'classified' },
    });

    const res = await crawl(postId);

    expectOnlyBrandImage(res.text);
    expect(res.text).not.toContain('https://cdn/sensitive.jpg');
    // Attribution and the link still go out — neither reveals what the warning covers.
    expect(res.text).toContain(
      '<meta data-mention-seo="true" property="og:title" content="Nate on Mention">',
    );
    expect(res.text).toContain(
      `<meta data-mention-seo="true" property="og:url" content="https://mention.earth/p/${postId}">`,
    );
    expect(res.text).toContain(
      '<meta data-mention-seo="true" name="robots" content="noindex,nofollow">',
    );
  });

  it('gates a post nobody flagged whose own words say it is adult', async () => {
    const postId = await seedGatedPost({
      content: { variants: [{ source: 'author', text: 'an NSFW animation' }] },
    });

    const res = await crawl(postId);

    expectOnlyBrandImage(res.text);
    expect(res.text).toContain(
      '<meta data-mention-seo="true" name="robots" content="noindex,nofollow">',
    );
    expect(res.text).not.toContain('application/ld+json');
    expect(res.text).not.toContain(SENSITIVE_BODY);
  });

  it('emits NO og:image for the legacy metadata.isSensitive flag', async () => {
    const postId = await seedGatedPost({ metadata: { isSensitive: true } });

    const res = await crawl(postId);

    expectOnlyBrandImage(res.text);
    expect(res.text).not.toContain('https://cdn/sensitive.jpg');
  });

  it('emits NO og:image for a federated post whose origin flagged it', async () => {
    const postId = await seedGatedPost({
      federation: { activityId: `https://${scope.name}.test/a/1`, sensitive: true },
    });

    expectOnlyBrandImage((await crawl(postId)).text);
  });

  describe("a federated post's indexing", () => {
    const origin = 'https://origin.example/@someone/110000000000000001';
    const actorUri = `https://origin.example/users/${AUTHOR}`;

    async function serveRemotePost(
      actor: Partial<typeof federatedActors.$inferInsert> | null,
      post: Partial<PostRecordInput> = {},
    ) {
      if (actor) {
        await getDb()
          .insert(federatedActors)
          .values({
            uri: actorUri,
            username: AUTHOR,
            domain: 'origin.example',
            acct: `${AUTHOR}@origin.example`,
            oxyUserId: AUTHOR,
            discoverable: true,
            indexable: true,
            lastFetchedAt: new Date(),
            ...actor,
          });
      }
      const postId = await seedOgPost({
        federation: {
          activityId: `https://origin.example/activities/${scope.name}-1`,
          url: origin,
        },
        content: { variants: [{ source: 'author', text: SUBSTANTIAL_TEXT, tag: 'en' }] },
        ...post,
      });
      mockHydrated(postId);
      return { postId, res: await crawl(postId) };
    }

    afterEach(async () => {
      await getDb().delete(federatedActors).where(eq(federatedActors.uri, actorUri));
    });

    it('is indexed with a self-canonical, linking its origin visibly', async () => {
      const { postId, res } = await serveRemotePost({});

      expect(res.status).toBe(200);
      expect(res.text).toContain(
        '<meta data-mention-seo="true" name="robots" content="index,follow">',
      );
      const self = `https://mention.earth/p/${postId}`;
      expect(res.text).toContain(`<link data-mention-seo="true" rel="canonical" href="${self}">`);
      expect(res.text).not.toContain(`rel="canonical" href="${origin}"`);
    });

    it('stays noindex when it is thin', async () => {
      const { res } = await serveRemotePost({}, { content: { variants: [] } });

      expect(res.text).toContain(
        '<meta data-mention-seo="true" name="robots" content="noindex,follow">',
      );
    });

    it('is indexed when thin but its origin counted replies Mention does not hold', async () => {
      const { postId, res } = await serveRemotePost({}, { content: { variants: [] } });
      expect(res.text).toContain('name="robots" content="noindex,follow"');

      await getDb()
        .insert(postOriginEngagement)
        .values({ postId, source: 'activitypub', replies: 67, observedAt: new Date() });
      mockHydrated(postId);
      const again = await crawl(postId);

      expect(again.text).toContain(
        '<meta data-mention-seo="true" name="robots" content="index,follow">',
      );
    });

    it.each([
      ['its author opted out at the origin', { indexable: false }],
      ['its author is not discoverable', { discoverable: false }],
      ['Mention holds no actor for its author', null],
    ])('stays noindex when %s', async (_label, actor) => {
      const { res } = await serveRemotePost(actor);

      expect(res.text).toContain(
        '<meta data-mention-seo="true" name="robots" content="noindex,follow">',
      );
    });

    it('stays noindex behind a content warning', async () => {
      const { res } = await serveRemotePost(
        {},
        {
          federation: {
            activityId: `https://origin.example/activities/${scope.name}-cw`,
            spoilerText: 'spoilers',
          },
        },
      );

      expect(res.text).toContain(
        '<meta data-mention-seo="true" name="robots" content="noindex,nofollow">',
      );
    });
  });

  it("still indexes Mention's own post", async () => {
    const postId = await seedOgPost();
    mockHydrated(postId);

    const res = await crawl(postId);

    expect(res.text).toContain(
      '<meta data-mention-seo="true" name="robots" content="index,follow">',
    );
  });

  it('serves an ungated public post with its first frame, and a gated one without', async () => {
    const open = await seedOgPost();
    mockHydrated(open, { content: { text: 'plain words for everyone' } } as Partial<HydratedPost>);
    const page = await crawl(open);
    expect(page.text).toContain('<div id="mention-prerender" data-mention-prerender>');
    expect(page.text).toContain('plain words for everyone');
    // A browser that runs scripts never paints it (a style, no inline script).
    expect(page.text).toContain('<style id="seo-prerender-hide">');
    expect(page.text).not.toContain('data-mention-frame-gate');
    expect(page.text.indexOf('id="mention-prerender"')).toBeLessThan(
      page.text.indexOf('id="root"'),
    );

    const gated = await seedGatedPost({ metadata: { isSensitive: true } });
    const gatedPage = await crawl(gated);
    expect(gatedPage.text).not.toContain('mention-prerender');
    expect(gatedPage.text).not.toContain(SENSITIVE_BODY);
  });

  it('serves no first frame for a post that is not public', async () => {
    const postId = await seedOgPost({ visibility: PostVisibility.PRIVATE });
    mockHydrated(postId);
    const res = await crawl(postId);
    expect(res.text).not.toContain('mention-prerender');
    expect(res.text).not.toContain('hi there');
  });

  it('emits NO og:image for a post tagged with an NSFW hashtag', async () => {
    const postId = await seedGatedPost({ hashtags: ['nsfw'] });

    expectOnlyBrandImage((await crawl(postId)).text);
  });

  it('never unfurls the body text of a gated post', async () => {
    const postId = await seedGatedPost({ metadata: { isSensitive: true } });

    const res = await crawl(postId);

    expect(res.text).not.toContain(SENSITIVE_BODY);
    expect(res.text).toContain('This post is marked sensitive.');
  });

  it('unfurls the author’s own content warning as the description', async () => {
    const postId = await seedGatedPost({
      federation: { activityId: `https://${scope.name}.test/a/2`, spoilerText: 'CW: eye contact' },
    });

    const res = await crawl(postId);

    expect(res.text).toContain(
      '<meta data-mention-seo="true" property="og:description" content="CW: eye contact">',
    );
    expect(res.text).not.toContain(SENSITIVE_BODY);
    expectOnlyBrandImage(res.text);
  });

  it('gates a boost whose ORIGINAL is sensitive, even though the boost row is clean', async () => {
    // A boost has an empty body and draws its description from the boosted
    // original, so a clean boost row is not enough to clear the original for
    // unfurling. This is the case that needs a SECOND real lookup: the gate must
    // load `boostOf` and judge that row too.
    const originalId = await seedOgPost({
      metadata: { isSensitive: true },
      content: { variants: [{ source: 'author', text: SENSITIVE_BODY, tag: 'en' }] },
    });
    const repostId = await seedOgPost({
      type: PostType.REPOST,
      boostOf: originalId,
      content: { variants: [{ source: 'author', text: '', tag: 'en' }] },
    });
    mockHydrated(repostId, {
      content: { text: '' },
      originalPost: { content: { text: SENSITIVE_BODY } },
    } as unknown as Partial<HydratedPost>);

    const res = await crawl(repostId);

    expect(res.text).not.toContain(SENSITIVE_BODY);
    expectOnlyBrandImage(res.text);
  });

  it('still unfurls a boost whose original is CLEAN', async () => {
    // The vacuity floor for the case above: the boost path has to be able to
    // produce a card at all, or "no image" proves nothing about the gate.
    const originalId = await seedOgPost({
      content: { variants: [{ source: 'author', text: 'an ordinary original', tag: 'en' }] },
    });
    const repostId = await seedOgPost({
      type: PostType.REPOST,
      boostOf: originalId,
      content: { variants: [{ source: 'author', text: '', tag: 'en' }] },
    });
    mockHydrated(repostId, {
      content: { text: '', media: [{ url: 'https://cdn/ordinary.jpg' }] },
      originalPost: { content: { text: 'an ordinary original' } },
    } as unknown as Partial<HydratedPost>);

    const res = await crawl(repostId);

    expect(res.text).toContain(
      '<meta data-mention-seo="true" property="og:image" content="https://cdn/ordinary.jpg">',
    );
    expect(res.text).toContain(
      '<meta data-mention-seo="true" property="og:description" content="an ordinary original">',
    );
  });

  it.each([{ visibility: 'private' }, { status: 'draft' }] as const)(
    'withholds a boost original that became unavailable: %j',
    async (patch) => {
      const originalId = await seedOgPost();
      const repostId = await seedOgPost({ type: PostType.REPOST, boostOf: originalId });
      mockHydrated(repostId, {
        originalPost: { content: { text: SENSITIVE_BODY } },
      } as unknown as Partial<HydratedPost>);
      await updatePostRecord(originalId, patch);
      const response = await crawl(repostId);
      expect(response.text).not.toContain(SENSITIVE_BODY);
      expect(response.text).not.toContain('data-mention-seo-fallback');
      expect(response.text).toContain('content="noindex,nofollow"');
      expect(postHydrationService.hydratePosts).not.toHaveBeenCalled();
    },
  );

  describe('an author who opted out of search engines', () => {
    const OPTED_OUT = scope.user('search-opt-out');

    beforeEach(async () => {
      await getDb()
        .insert(userSettings)
        .values({ oxyUserId: OPTED_OUT, privacySearchEngineIndexing: false });
    });
    afterEach(async () => {
      await getDb().delete(userSettings).where(eq(userSettings.oxyUserId, OPTED_OUT));
    });

    it('keeps their profile public, but noindex', async () => {
      stubFetch({
        ok: true,
        body: {
          data: {
            id: OPTED_OUT,
            username: 'quiet',
            name: { displayName: 'Quiet' },
            bio: 'still public',
          },
        },
      });

      const res = await request(makeApp()).get('/@quiet');

      expect(res.status).toBe(200);
      expect(res.text).toContain(
        '<meta data-mention-seo="true" name="robots" content="noindex,follow">',
      );
      // An opt-out from search results, not from people: the card still unfurls.
      expect(res.text).toContain(
        '<meta data-mention-seo="true" property="og:description" content="still public">',
      );
    });

    it('keeps their posts public, but noindex', async () => {
      const postId = await seedOgPost({
        oxyUserId: OPTED_OUT,
        authorship: [{ oxyUserId: OPTED_OUT, role: 'owner', status: 'accepted' }],
      });
      mockHydrated(postId);

      const res = await crawl(postId);

      expect(res.status).toBe(200);
      expect(res.text).toContain('content="noindex,follow"');
      expect(res.text).toContain(
        '<meta data-mention-seo="true" property="og:description" content="hi there">',
      );
    });

    it('carries their choice to a boost of their post', async () => {
      const originalId = await seedOgPost({
        oxyUserId: OPTED_OUT,
        authorship: [{ oxyUserId: OPTED_OUT, role: 'owner', status: 'accepted' }],
      });
      const repostId = await seedOgPost({ type: PostType.REPOST, boostOf: originalId });
      mockHydrated(repostId, {
        originalPost: { content: { text: 'their words' } },
      } as unknown as Partial<HydratedPost>);

      const res = await crawl(repostId);

      expect(res.text).toContain('content="noindex,follow"');
    });

    it('leaves everyone else indexed', async () => {
      const postId = await seedOgPost();
      mockHydrated(postId);

      expect((await crawl(postId)).text).toContain('content="index,follow"');
    });

    it("lists a post's public replies as its comments, never a gated one or theirs", async () => {
      const postId = await seedOgPost();
      const shown = await seedOgPost({ parentPostId: postId });
      const gated = await seedOgPost({ parentPostId: postId, metadata: { isSensitive: true } });
      const quiet = await seedOgPost({
        parentPostId: postId,
        oxyUserId: OPTED_OUT,
        authorship: [{ oxyUserId: OPTED_OUT, role: 'owner', status: 'accepted' }],
      });
      vi.mocked(postHydrationService.hydratePosts).mockImplementation(async (rows) =>
        (rows as { id: string }[]).map(
          (row) =>
            ({
              id: row.id,
              user: { id: AUTHOR, username: 'nate', name: { displayName: 'Nate' } },
              content: { text: `words of ${row.id}` },
              metadata: { createdAt: '2026-12-01T10:00:00.000Z' },
            }) as unknown as HydratedPost,
        ),
      );

      const res = await crawl(postId);

      const comment = (profileJsonLd(res.text).comment ?? []) as Record<string, unknown>[];
      expect(comment.map((c) => c.url)).toEqual([`https://mention.earth/p/${shown}`]);
      expect(comment[0]).toMatchObject({ '@type': 'Comment', text: `words of ${shown}` });
      // The same replies, readable in the first frame and linked to their pages.
      expect(res.text).toContain('<h2 class="mp-heading">Replies</h2>');
      expect(res.text).toContain(`<a href="/p/${shown}">`);
      expect(res.text).not.toContain(gated);
      expect(res.text).not.toContain(quiet);
    });

    it('links a reply whose own page is noindex (thin) with rel=nofollow, and the rest as links', async () => {
      const actorUri = `https://origin.example/users/${AUTHOR}`;
      await getDb()
        .insert(federatedActors)
        .values({
          protocol: 'activitypub',
          uri: actorUri,
          username: AUTHOR,
          domain: 'origin.example',
          acct: `${AUTHOR}@origin.example`,
          oxyUserId: AUTHOR,
          discoverable: true,
          indexable: true,
          lastFetchedAt: new Date(),
        });
      const postId = await seedOgPost();
      const local = await seedOgPost({ parentPostId: postId });
      const thin = await seedOgPost({
        parentPostId: postId,
        federation: {
          activityId: `https://origin.example/activities/${scope.name}-thin-reply`,
          actorUri,
        },
        content: { variants: [{ source: 'author', text: 'too short', tag: 'en' }] },
      });
      vi.mocked(postHydrationService.hydratePosts).mockImplementation(async (rows) =>
        (rows as { id: string }[]).map(
          (row) =>
            ({
              id: row.id,
              user: { id: AUTHOR, username: 'nate', name: { displayName: 'Nate' } },
              content: { text: `words of ${row.id}` },
              metadata: { createdAt: '2026-12-01T10:00:00.000Z' },
            }) as unknown as HydratedPost,
        ),
      );

      const res = await crawl(postId);

      await getDb().delete(federatedActors).where(eq(federatedActors.uri, actorUri));
      expect(res.text).toContain(`<a href="/p/${local}">`);
      expect(res.text).toContain(`<a href="/p/${thin}" rel="nofollow">`);
    });

    /** Every row hydrates to a reply with words of its own. */
    function hydrateRepliesAsWords() {
      vi.mocked(postHydrationService.hydratePosts).mockImplementation(async (rows) =>
        (rows as { id: string }[]).map(
          (row) =>
            ({
              id: row.id,
              user: { id: AUTHOR, username: 'nate', name: { displayName: 'Nate' } },
              content: { text: `words of ${row.id}` },
              metadata: { createdAt: '2026-12-01T10:00:00.000Z' },
              engagement: { likes: 1, reposts: 0, replies: 12 },
            }) as unknown as HydratedPost,
        ),
      );
    }

    /** The CommentAction counter of a card's JSON-LD. */
    function commentActionCount(jsonLd: Record<string, unknown>): unknown {
      const stats = (jsonLd.interactionStatistic ?? []) as Record<string, unknown>[];
      return stats.find((counter) => String(counter.interactionType).endsWith('/CommentAction'))
        ?.userInteractionCount;
    }

    it('lists the first ten replies in thread order and counts all of them, as the page shows them', async () => {
      const postId = await seedOgPost();
      // Seeded newest first: the order on the page is the thread's, not the table's.
      const replies: string[] = [];
      for (let index = 11; index >= 0; index -= 1) {
        replies[index] = await seedOgPost({
          parentPostId: postId,
          createdAt: new Date(Date.UTC(2026, 11, 1, 10, 0, index)),
        });
      }
      hydrateRepliesAsWords();

      const res = await crawl(postId);

      const jsonLd = profileJsonLd(res.text);
      const comment = (jsonLd.comment ?? []) as Record<string, unknown>[];
      expect(comment.map((c) => c.url)).toEqual(
        replies.slice(0, 10).map((id) => `https://mention.earth/p/${id}`),
      );
      expect(jsonLd.commentCount).toBe(12);
      expect(commentActionCount(jsonLd)).toBe(12);
      // Server-rendered: the same ten, in the same order, in the HTML a crawler without JS reads.
      const listed = [
        ...res.text.matchAll(
          /<article class="mp-item"[^>]*><p class="mp-item-by">.*?<a href="(\/p\/[^"]+)"/g,
        ),
      ].map((match) => match[1]);
      expect(listed).toEqual(replies.slice(0, 10).map((id) => `/p/${id}`));
      expect(res.text).not.toContain(`/p/${replies[10]}`);
      expect(res.text).toContain('<b>12</b> replies');
    });

    it('quotes the direct replies of a nested thread, and an answer on the reply’s own page', async () => {
      const postId = await seedOgPost();
      const reply = await seedOgPost({ parentPostId: postId });
      const answer = await seedOgPost({ parentPostId: reply });
      hydrateRepliesAsWords();

      const root = profileJsonLd((await crawl(postId)).text);
      const nested = profileJsonLd((await crawl(reply)).text);

      const urls = (jsonLd: Record<string, unknown>) =>
        ((jsonLd.comment ?? []) as Record<string, unknown>[]).map((c) => c.url);
      expect(urls(root)).toEqual([`https://mention.earth/p/${reply}`]);
      expect(root.commentCount).toBe(1);
      expect(urls(nested)).toEqual([`https://mention.earth/p/${answer}`]);
      expect(nested.commentCount).toBe(1);
    });

    describe('when the replies cannot be read', () => {
      const FLAKY = scope.user('flaky-replier');

      /** The post's card says 12 replies; {@link FLAKY} is a reply author Oxy fails to serve. */
      async function crawlWithFailingAuthor(postId: string) {
        const lookup = getUsersByIds.getMockImplementation();
        const profile = byUsernameInScope.getMockImplementation();
        if (!lookup || !profile) throw new Error('the Oxy stand-ins have no implementation');
        getUsersByIds.mockImplementation(async (ids) =>
          ids.map((id) => {
            const username = id === FLAKY ? 'flaky' : 'nate';
            return { id, username, name: { displayName: username } };
          }),
        );
        byUsernameInScope.mockImplementation(async (handle, options) => {
          if (handle === 'flaky') throw new Error('Request timed out after 5000ms');
          return profile(handle, options);
        });
        try {
          return await crawl(postId);
        } finally {
          getUsersByIds.mockImplementation(lookup);
          byUsernameInScope.mockImplementation(profile);
        }
      }

      const flakyReply = (parentPostId: string) => ({
        parentPostId,
        oxyUserId: FLAKY,
        authorship: [{ oxyUserId: FLAKY, role: 'owner' as const, status: 'accepted' as const }],
      });

      /** The page says nothing about replies: not in its JSON-LD, not in its frame. */
      function expectNoReplyClaims(res: { status: number; text: string }) {
        expect(res.status).toBe(200);
        const jsonLd = profileJsonLd(res.text);
        expect(jsonLd).not.toHaveProperty('comment');
        expect(jsonLd).not.toHaveProperty('commentCount');
        expect(commentActionCount(jsonLd)).toBeUndefined();
        expect(res.text).not.toContain('<h2 class="mp-heading">Replies</h2>');
        expect(res.text).not.toMatch(/<\/b> repl(y|ies)</);
        expect(res.text).toContain('<b>1</b> like<');
      }

      it('states no reply count when choosing them fails, and keeps the page briefly', async () => {
        const warn = vi.spyOn(logger, 'warn');
        const postId = await seedOgPost();
        await seedOgPost(flakyReply(postId));
        hydrateRepliesAsWords();

        const res = await crawlWithFailingAuthor(postId);

        expectNoReplyClaims(res);
        expect(res.headers['cache-control']).toBe('public, max-age=60, s-maxage=60');
        expect(warn).toHaveBeenCalledWith(
          '[webShell] Post replies for structured data failed',
          expect.objectContaining({ postId, reason: 'Request timed out after 5000ms' }),
        );
      });

      it('lists and counts the replies it could read when only some fail', async () => {
        const postId = await seedOgPost();
        const read = await seedOgPost({ parentPostId: postId });
        await seedOgPost(flakyReply(postId));
        hydrateRepliesAsWords();

        const res = await crawlWithFailingAuthor(postId);

        const jsonLd = profileJsonLd(res.text);
        const comment = (jsonLd.comment ?? []) as Record<string, unknown>[];
        expect(comment.map((c) => c.url)).toEqual([`https://mention.earth/p/${read}`]);
        expect(jsonLd.commentCount).toBe(1);
        expect(commentActionCount(jsonLd)).toBe(1);
        expect(res.text).toContain('<b>1</b> reply<');
        expect(res.headers['cache-control']).toBe('public, max-age=60, s-maxage=60');
      });

      it('states no reply count when hydrating them fails', async () => {
        const postId = await seedOgPost();
        await seedOgPost({ parentPostId: postId });
        hydrateRepliesAsWords();
        const asWords = vi.mocked(postHydrationService.hydratePosts).getMockImplementation();
        vi.mocked(postHydrationService.hydratePosts).mockImplementation(async (rows, options) => {
          if ((rows as { id: string }[])[0]?.id !== postId)
            throw new Error('HTTP 502: Bad Gateway');
          return asWords?.(rows, options) ?? [];
        });

        const res = await crawl(postId);

        expectNoReplyClaims(res);
      });
    });

    it('counts only the replies search engines may see: all hidden is 0 with no comment', async () => {
      const postId = await seedOgPost();
      // The one reply is public, but its author kept it out of search engines.
      await seedOgPost({
        parentPostId: postId,
        oxyUserId: OPTED_OUT,
        authorship: [{ oxyUserId: OPTED_OUT, role: 'owner', status: 'accepted' }],
      });
      hydrateRepliesAsWords();

      const res = await crawl(postId);

      const jsonLd = profileJsonLd(res.text);
      expect(jsonLd).not.toHaveProperty('comment');
      expect(jsonLd.commentCount).toBe(0);
      expect(commentActionCount(jsonLd)).toBe(0);
      expect(res.text).not.toContain('<h2 class="mp-heading">Replies</h2>');
      expect(res.text).toContain('<b>0</b> replies');
    });

    it('counts every eligible reply beyond the ten listed, and none of the hidden ones', async () => {
      const postId = await seedOgPost();
      const shown: string[] = [];
      for (let index = 0; index < 13; index += 1) {
        shown.push(
          await seedOgPost({
            parentPostId: postId,
            createdAt: new Date(Date.UTC(2026, 11, 1, 10, 0, index)),
          }),
        );
      }
      for (let index = 0; index < 2; index += 1) {
        await seedOgPost({
          parentPostId: postId,
          oxyUserId: OPTED_OUT,
          authorship: [{ oxyUserId: OPTED_OUT, role: 'owner', status: 'accepted' }],
        });
      }
      hydrateRepliesAsWords();

      const res = await crawl(postId);

      const jsonLd = profileJsonLd(res.text);
      const comment = (jsonLd.comment ?? []) as Record<string, unknown>[];
      expect(comment.map((c) => c.url)).toEqual(
        shown.slice(0, 10).map((id) => `https://mention.earth/p/${id}`),
      );
      // 15 replies, 2 of them hidden: 13 eligible, 10 of them listed.
      expect(jsonLd.commentCount).toBe(13);
      expect(commentActionCount(jsonLd)).toBe(13);
      expect(res.text).toContain('<b>13</b> replies');
    });

    it('quotes a reply that is only emoji', async () => {
      const postId = await seedOgPost();
      const emoji = await seedOgPost({
        parentPostId: postId,
        content: { variants: [{ source: 'author', text: '✨✨', tag: 'en' }] },
      });
      vi.mocked(postHydrationService.hydratePosts).mockImplementation(async (rows) =>
        (rows as { id: string }[]).map(
          (row) =>
            ({
              id: row.id,
              user: { id: AUTHOR, username: 'nate', name: { displayName: 'Nate' } },
              content: { text: '✨✨' },
              metadata: { createdAt: '2026-12-01T10:00:00.000Z' },
            }) as unknown as HydratedPost,
        ),
      );

      const res = await crawl(postId);

      const comment = (profileJsonLd(res.text).comment ?? []) as Record<string, unknown>[];
      expect(comment).toEqual([
        expect.objectContaining({ url: `https://mention.earth/p/${emoji}`, text: '✨✨' }),
      ]);
      expect(res.text).toContain('✨✨');
    });

    it('invents nothing for a post nobody answered: no comment, and a CommentAction of 0', async () => {
      const postId = await seedOgPost();
      mockHydrated(postId, {
        engagement: { likes: 1, reposts: 0, replies: 0 },
      } as Partial<HydratedPost>);

      const res = await crawl(postId);

      const jsonLd = profileJsonLd(res.text);
      expect(jsonLd).not.toHaveProperty('comment');
      expect(jsonLd.commentCount).toBe(0);
      expect(commentActionCount(jsonLd)).toBe(0);
      expect(res.text).not.toContain('<h2 class="mp-heading">Replies</h2>');
      expect(res.text).toContain('<b>0</b> replies');
    });
  });

  it('never caches a card whose author failed to resolve for this request', async () => {
    const postId = await seedOgPost();
    mockHydrated(postId, {
      user: { id: AUTHOR, username: '', name: { displayName: 'Unknown user' } },
    } as unknown as Partial<HydratedPost>);

    const degraded = await crawl(postId);
    expect(degraded.status).toBe(503);
    expect(degraded.text).not.toContain('Unknown user');

    mockHydrated(postId);
    const recovered = await crawl(postId);
    expect(recovered.status).toBe(200);
    expect(recovered.text).toContain('Nate on Mention');
  });

  it('withholds a boost whose original author is no longer publicly resolvable', async () => {
    const originalId = await seedOgPost({ oxyUserId: scope.user('hidden-original') });
    const repostId = await seedOgPost({ type: PostType.REPOST, boostOf: originalId });
    getUsersByIds.mockImplementationOnce(async (ids) =>
      ids.map((id) => ({ id, username: 'nate', name: { displayName: 'Nate' } })),
    );
    getUsersByIds.mockResolvedValueOnce([]);
    const response = await crawl(repostId);
    expect(response.text).not.toContain('data-mention-seo-fallback');
    expect(response.text).toContain('content="noindex,nofollow"');
    expect(postHydrationService.hydratePosts).not.toHaveBeenCalled();
  });

  it('does not trust a cached handle that now names another account', async () => {
    const postId = await seedGatedPost({}, 'an ordinary post');
    cachedUserSummaries.mockResolvedValueOnce(new Map([[AUTHOR, { user: { username: 'nate' } }]]));
    stubFetch({
      ok: true,
      body: { data: { id: 'someone-else', username: 'nate', name: { displayName: 'Nate' } } },
    });
    getUsersByIds.mockResolvedValueOnce([]);

    const response = await crawl(postId);

    expect(response.text).toContain('content="noindex,nofollow"');
    expect(response.text).not.toContain('an ordinary post');
    expect(postHydrationService.hydratePosts).not.toHaveBeenCalled();
  });

  it('bypasses cached public text after the raw sensitivity flag changes', async () => {
    const postId = await seedGatedPost({}, SENSITIVE_BODY);
    const stale = mapPostOg(
      { user: { username: 'nate' }, content: { text: SENSITIVE_BODY } } as unknown as HydratedPost,
      postId,
      { requiresWarning: false },
    );
    const cache = vi.spyOn(shellCache, 'getShellCached').mockResolvedValue(stale);
    try {
      await updatePostRecord(postId, { metadata: { isSensitive: true } });
      const response = await crawl(postId);
      expect(response.text).not.toContain(SENSITIVE_BODY);
      expect(response.text).not.toContain('data-mention-seo-fallback');
      expect(response.text).toContain('content="noindex,nofollow"');
      expect(cache).not.toHaveBeenCalled();
    } finally {
      cache.mockRestore();
    }
  });

  it('asks Oxy about an author once while the answer is cached, until Oxy says they changed', async () => {
    const postId = await seedGatedPost(
      { postClassification: { status: 'baseline' } },
      'an ordinary post',
    );
    const oxyCalls = () => ({
      users: getUsersByIds.mock.calls.length,
      profiles: vi
        .mocked(globalThis.fetch)
        .mock.calls.filter(([url]) => String(url).includes('/profiles/username/')).length,
    });

    expect((await crawl(postId)).status).toBe(200);
    expect(oxyCalls()).toEqual({ users: 1, profiles: 1 });
    expect((await crawl(postId)).status).toBe(200);
    expect(oxyCalls()).toEqual({ users: 1, profiles: 1 });

    await invalidateOxyAuthorVisibility([AUTHOR]);
    expect((await crawl(postId)).status).toBe(200);
    expect(oxyCalls()).toEqual({ users: 2, profiles: 2 });
  });

  it('still unfurls an ordinary post with its image and text', async () => {
    const postId = await seedGatedPost(
      { postClassification: { status: 'baseline' } },
      'an ordinary post',
    );

    const res = await crawl(postId);

    expect(res.text).toContain(
      '<meta data-mention-seo="true" property="og:image" content="https://cdn/sensitive.jpg">',
    );
    expect(res.text).toContain(
      '<meta data-mention-seo="true" property="og:description" content="an ordinary post">',
    );
    expect(res.text).toContain(
      '<meta data-mention-seo="true" name="twitter:card" content="summary_large_image">',
    );
  });
});

/**
 * `/p/<id>` content negotiation. Pasting a Mention post link into another
 * server's search (Mastodon's `ResolveURLService`) fetches the link with an
 * ActivityPub `Accept`; it used to get the HTML page and found nothing. It now
 * gets one 302 to the post's object, whose id stays on mention.earth on both web
 * hosts, while browsers and crawlers keep the page.
 */
describe('webShell post ActivityPub negotiation', () => {
  /** What Mastodon 4.x sends when it resolves a pasted URL. */
  const MASTODON_SEARCH = {
    Accept:
      'application/activity+json, application/ld+json; profile="https://www.w3.org/ns/activitystreams", text/html;q=0.1',
    'User-Agent': 'http.rb/5.2.0 (Mastodon/4.5.0; +https://mastodon.example/)',
  };

  function fetchAs(postId: string, host: string, headers: Record<string, string>) {
    return request(makeApp()).get(`/p/${postId}`).set('Host', host).set(headers);
  }

  beforeEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
    stubPublicAuthor();
  });

  it.each(['mention.org', 'mention.earth'])(
    'resolves a Mastodon search fetch on %s to the Note id on mention.earth',
    async (host) => {
      const postId = await seedOgPost();

      const res = await fetchAs(postId, host, MASTODON_SEARCH);

      expect(res.status).toBe(302);
      expect(res.headers.location).toBe(`https://mention.earth/ap/users/nate/posts/${postId}`);
      expect(res.headers.vary).toContain('Accept');
      // Never stored by an edge or a client cache under the page's URL.
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.text).not.toContain('<div id="root">');
      expect(postHydrationService.hydratePosts).not.toHaveBeenCalled();
    },
  );

  it('negotiates on a bare profiled ld+json Accept too', async () => {
    const postId = await seedOgPost();
    const res = await fetchAs(postId, 'mention.org', {
      Accept: 'application/ld+json; profile="https://www.w3.org/ns/activitystreams"',
    });
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`https://mention.earth/ap/users/nate/posts/${postId}`);
  });

  it('still serves the page to a browser and a crawler, varying on Accept', async () => {
    const postId = await seedOgPost();
    mockHydrated(postId);
    for (const headers of [
      {
        Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/125 Safari/537.36',
      },
      { 'User-Agent': 'Googlebot/2.1 (+http://www.google.com/bot.html)' },
    ]) {
      const res = await fetchAs(postId, new URL(config.web.origin).hostname, headers);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toContain('text/html');
      expect(res.headers.location).toBeUndefined();
      expect(res.headers.vary).toContain('Accept');
    }
  });

  it('sends a repost to the object it reposts', async () => {
    const originalId = await seedOgPost();
    const repostId = await seedOgPost({ type: PostType.REPOST, boostOf: originalId });
    const res = await fetchAs(repostId, 'mention.org', MASTODON_SEARCH);
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(`https://mention.earth/ap/users/nate/posts/${originalId}`);
  });

  it('sends a copy of a remote post to the remote object, never a Mention id', async () => {
    const remote = `https://origin.example/users/someone/statuses/${scope.name}-1`;
    const postId = await seedOgPost({
      federation: { activityId: remote, url: 'https://origin.example/@someone/1' },
    });
    const res = await fetchAs(postId, 'mention.org', MASTODON_SEARCH);
    expect(res.status).toBe(302);
    expect(res.headers.location).toBe(remote);
  });

  it('answers 404, naming no author, for a post the page would not show', async () => {
    const privateId = await seedOgPost({ visibility: PostVisibility.PRIVATE });
    const draftId = await seedOgPost({ status: 'draft' });
    const hiddenAuthorId = await seedOgPost({ oxyUserId: scope.user('hidden') });
    getUsersByIds.mockImplementation(async (ids) =>
      ids.filter((id) => id !== scope.user('hidden')).map((id) => ({ id, username: 'nate' })),
    );
    for (const postId of [privateId, draftId, hiddenAuthorId, ABSENT_POST_ID]) {
      const res = await fetchAs(postId, 'mention.org', MASTODON_SEARCH);
      expect(res.status).toBe(404);
      expect(res.headers.location).toBeUndefined();
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.text).not.toContain('nate');
    }
  });

  describe('oxy.so redirects (/trust.php)', () => {
    const apexHost = new URL(config.web.origin).hostname;
    const apiHost = new URL(config.web.apiOrigin).hostname;
    const TRUST_REDIRECT = 'https://oxy.so/transparency/';

    it.each([['/trust.php'], ['/trust.php?utm_source=x'], ['/Trust.php']])(
      'redirects %s to the Transparency Center',
      async (path) => {
        const res = await request(makeApp()).get(path).set('Host', apexHost);

        expect(res.status).toBe(301);
        expect(res.headers.location).toBe(TRUST_REDIRECT);
        expect(res.headers['cache-control']).toBe('public, max-age=3600');
      },
    );

    it('redirects HEAD requests too', async () => {
      const head = await request(makeApp()).head('/trust.php').set('Host', apexHost);
      expect(head.status).toBe(301);
      expect(head.headers.location).toBe(TRUST_REDIRECT);
    });

    it('does not redirect POST', async () => {
      const res = await request(makeApp()).post('/trust.php').set('Host', apexHost);
      expect(res.status).toBe(404);
      expect(res.headers.location).toBeUndefined();
    });

    it('does not redirect on the API host', async () => {
      const res = await request(makeApp()).get('/trust.php').set('Host', apiHost);
      expect(res.status).toBe(404);
      expect(res.headers.location).toBeUndefined();
    });

    it('does not redirect when ActivityPub is requested', async () => {
      const res = await request(makeApp())
        .get('/trust.php')
        .set('Host', apexHost)
        .set('Accept', 'application/activity+json');
      expect(res.status).toBe(404);
      expect(res.headers.location).toBeUndefined();
    });

    // Legal pages live on oxy.so and Mention links them directly: it has no route for them.
    it.each([['/terms'], ['/privacy'], ['/health-privacy']])(
      'does not redirect %s',
      async (path) => {
        const res = await request(makeApp()).get(path).set('Host', apexHost);
        expect(res.status).not.toBe(301);
        expect(res.status).not.toBe(302);
        expect(res.headers.location).toBeUndefined();
      },
    );
  });
});

/**
 * The Bloom document origin (`X-Bloom-Document: parts`, docs/seo.md): Bloom's
 * edge Worker asks for a page's document parts and merges them into the shell
 * of its own release. The verdicts are the HTML document's; only the envelope
 * differs, and the shell is never fetched.
 */
describe('webShell document parts for the Bloom Worker', () => {
  const PARTS_TYPE = 'application/vnd.bloom.document+json; charset=utf-8';
  const OPTED_OUT = scope.user('parts-opt-out');

  interface Parts {
    document: string;
    head: string;
    body: string;
    noscript?: string;
    lang?: string;
  }

  function parts(path: string) {
    return request(makeApp())
      .get(path)
      .set('X-Bloom-Document', 'parts')
      .set('X-Forwarded-Host', new URL(config.web.origin).hostname)
      .set(
        'User-Agent',
        'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)',
      );
  }

  /** Whether any fetch went to the shell origin (anything that is not Oxy's profile read). */
  function fetchedShell(): boolean {
    return vi
      .mocked(globalThis.fetch)
      .mock.calls.some(([url]) => !String(url).includes('/profiles/username/'));
  }

  function jsonLdOf(head: string): Array<Record<string, unknown>> {
    return [
      ...head.matchAll(/<script[^>]*type="application\/ld\+json">([\s\S]*?)<\/script\s*>/gi),
    ].map((match) => JSON.parse(match[1]) as Record<string, unknown>);
  }

  beforeEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('names the interface language `?hl=` explicitly asks for on any page, apart from the content language', async () => {
    for (const [path, lang, interfaceLang] of [
      ['/explore?hl=es', undefined, 'es'],
      ['/explore?hl=ca', undefined, 'ca'],
      ['/explore?hl=en', undefined, 'en'],
      ['/explore?hl=fr', undefined, 'fr'],
      ['/explore?hl=de', undefined, 'de'],
      ['/explore?hl=ja', undefined, 'ja'],
      ['/explore?hl=ar', undefined, 'ar'],
      ['/explore?hl=pt-BR', undefined, 'pt'],
      ['/explore?hl=xx', undefined, undefined],
      ['/explore', undefined, undefined],
      // The homepage's own variant is written in the language it is asked for: its content and its interface are both that.
      ['/?hl=es', 'es', 'es'],
      ['/', undefined, undefined],
    ] as const) {
      const res = await parts(path);
      expect(res.status).toBe(200);
      const body = JSON.parse(res.text) as Parts & { interfaceLang?: string };
      expect(body.lang).toBe(lang);
      expect(body.interfaceLang).toBe(interfaceLang);
    }
  });

  it("answers a public post's head and first frame as JSON, with no shell fetch", async () => {
    stubPublicAuthor();
    const postId = await seedOgPost();
    mockHydrated(postId, {
      content: { text: 'plain words for everyone' },
    } as Partial<HydratedPost>);

    const res = await parts(`/p/${postId}`);

    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe(PARTS_TYPE);
    expect(res.headers.vary).toContain('X-Bloom-Document');
    expect(res.headers['cache-control']).toBe(
      'public, max-age=60, s-maxage=300, stale-while-revalidate=3600, stale-if-error=86400',
    );
    const body = JSON.parse(res.text) as Parts;
    expect(body.document).toBe('page');
    expect(body.head).toContain(
      '<title data-mention-seo="true" data-bloom-head="server">Nate on Mention: &quot;plain words for everyone&quot;</title>',
    );
    expect(body.head).toContain(
      `<link data-mention-seo="true" data-bloom-head="server" rel="canonical" href="${config.web.origin}/p/${postId}">`,
    );
    expect(body.head).toContain(
      '<meta data-mention-seo="true" data-bloom-head="server" name="robots" content="index,follow">',
    );
    const [posting] = jsonLdOf(body.head);
    expect(posting['@type']).toBe('SocialMediaPosting');
    // The frame is hidden by a style; the origin's head carries no script that runs (a strict CSP blocks it).
    expect(body.head).toContain('<style id="seo-prerender-hide">');
    expect(body.head).not.toMatch(/<script(?![^>]*type="application\/(?:ld\+)?json")[^>]*>/);
    expect(body.body).toContain('<div id="mention-prerender" data-mention-prerender>');
    expect(body.body).toContain('plain words for everyone');
    expect(res.text).not.toContain('<div id="root">');
    expect(fetchedShell()).toBe(false);
  });

  // Owner's rule (2026-12-12): a reader sees the app itself, never this frame. It stays hidden from every browser that runs
  // scripts, whatever the Worker says it can show (Bloom's withdrawn `X-Bloom-First-Frame`): an older Worker asked for it shown.
  it('never names a first frame for readers: it is for crawlers and readers without JavaScript only', async () => {
    stubPublicAuthor();
    const postId = await seedOgPost();
    mockHydrated(postId, {
      content: { text: 'crawlers only' },
    } as Partial<HydratedPost>);

    for (const path of [`/p/${postId}`, '/']) {
      const res = await parts(path).set('X-Bloom-First-Frame', 'shown');
      expect(res.status).toBe(200);
      const body = JSON.parse(res.text) as Parts & { firstFrame?: string };
      expect(body.firstFrame).toBeUndefined();
      expect(body.head).toContain('<style id="seo-prerender-hide">');
    }
  });

  it('answers a sensitive post noindex,nofollow with no structured data and no frame', async () => {
    stubPublicAuthor();
    const postId = await seedOgPost({
      postClassification: { sensitive: true, status: 'classified' },
    });
    mockHydrated(postId, {
      content: { text: 'graphic words', media: [{ url: 'https://cdn/sensitive.jpg' }] },
    } as unknown as Partial<HydratedPost>);

    const res = await parts(`/p/${postId}`);

    expect(res.status).toBe(200);
    const body = JSON.parse(res.text) as Parts;
    expect(body.head).toContain(
      '<meta data-mention-seo="true" data-bloom-head="server" name="robots" content="noindex,nofollow">',
    );
    expect(jsonLdOf(body.head)).toEqual([]);
    expect(body.body).toBe('');
    expect(res.text).not.toContain('graphic words');
    expect(res.text).not.toContain('https://cdn/sensitive.jpg');
  });

  it('answers a missing post with a real 404 that is not cached', async () => {
    stubPublicAuthor();

    const res = await parts(`/p/${ABSENT_POST_ID}`);

    expect(res.status).toBe(404);
    expect(res.headers['content-type']).toBe(PARTS_TYPE);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = JSON.parse(res.text) as Parts;
    expect(body.document).toBe('page');
    expect(body.head).toContain(
      '<title data-mention-seo="true" data-bloom-head="server">Post not found</title>',
    );
    expect(body.head).toContain('name="robots" content="noindex,nofollow"');
    expect(body.body).toBe('');
  });

  describe('an author who opted out of search engines', () => {
    beforeEach(async () => {
      await getDb()
        .insert(userSettings)
        .values({ oxyUserId: OPTED_OUT, privacySearchEngineIndexing: false });
    });
    afterEach(async () => {
      await getDb().delete(userSettings).where(eq(userSettings.oxyUserId, OPTED_OUT));
    });

    it('answers their profile noindex,follow, still described', async () => {
      stubFetch({
        ok: true,
        body: {
          data: {
            id: OPTED_OUT,
            username: 'quietparts',
            name: { displayName: 'Quiet' },
            bio: 'still public',
          },
        },
      });

      const res = await parts('/@quietparts');

      expect(res.status).toBe(200);
      expect(res.headers.vary).toContain('Accept');
      expect(res.headers.vary).toContain('X-Bloom-Document');
      const body = JSON.parse(res.text) as Parts;
      expect(body.head).toContain(
        '<meta data-mention-seo="true" data-bloom-head="server" name="robots" content="noindex,follow">',
      );
      expect(body.head).toContain('property="og:description" content="still public"');
      // The profile bootstrap the app reads is in the head, as in the HTML document.
      expect(body.head).toContain('<script type="application/json" id="mention-bootstrap">');
      expect(fetchedShell()).toBe(false);
    });
  });

  it('answers the homepage without a shell, where the HTML document would 502', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 503 })),
    );

    const res = await parts('/');

    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-cache');
    const body = JSON.parse(res.text) as Parts;
    expect(body.head).toContain(
      `<link data-mention-seo="true" data-bloom-head="server" rel="canonical" href="${config.web.origin}/">`,
    );
    expect(jsonLdOf(body.head).length).toBeGreaterThan(0);
  });

  it('leaves redirects and robots.txt as they are', async () => {
    stubFetch({ ok: true });
    const redirect = await parts('/explore/?utm_source=x');
    expect(redirect.status).toBe(301);
    expect(redirect.headers.location).toBe('/explore');

    const robots = await parts('/robots.txt');
    expect(robots.status).toBe(200);
    expect(robots.headers['content-type']).toContain('text/plain');
    expect(robots.text).toContain('Sitemap:');
  });
});

/**
 * Every public page links back to the homepage in the language the address asks for, and Watch to Explore; a post and a Watch page carry
 * a short breadcrumb. In the raw HTML a crawler reads, whichever way the document ships the first frame.
 */
describe('links back to the Mention homepage', () => {
  const apex = new URL(config.web.origin).hostname;
  const origin = config.web.origin;
  /** English, Spanish and Catalan: the address, the homepage and Explore it names, and the words of the breadcrumbs. */
  const LANGUAGES = [
    { query: '', home: `${origin}/`, explore: '/explore', films: 'Films', post: 'Post' },
    {
      query: '?hl=es',
      home: `${origin}/?hl=es`,
      explore: '/explore?hl=es',
      films: 'Películas',
      post: 'Publicación',
    },
    {
      query: '?hl=ca',
      home: `${origin}/?hl=ca`,
      explore: '/explore?hl=ca',
      films: 'Pel·lícules',
      post: 'Publicació',
    },
  ] as const;

  const homeAnchor = (home: string) => `<a href="${home}">Mention</a>`;
  /** The page's breadcrumb trail: the list inside its `mp-crumbs` navigation. */
  const crumbsOf = (html: string) =>
    /<nav class="mp-crumbs"[^>]*>(<ol>[\s\S]*?<\/ol>)<\/nav>/.exec(html)?.[1] ?? '';
  /** The page's footer, where its links back to the site are. */
  const footerOf = (html: string) =>
    /<footer class="mp-footer"[\s\S]*?<\/footer>/.exec(html)?.[0] ?? '';

  beforeEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('keeps the homepage’s first frame hidden from browsers, and links @mention from it', async () => {
    stubFetch({ ok: true });
    const res = await request(makeApp()).get('/').set('Host', apex);
    expect(res.text).toContain(
      '<style id="seo-prerender-hide">#mention-prerender{display:none!important}</style>',
    );
    expect(res.text).toContain(`<a href="${origin}/@mention">@mention</a>`);
    // The homepage is where the links lead: it has none back to itself.
    expect(res.text).not.toContain(homeAnchor(`${origin}/`));
  });

  it('puts the localized title, description and grouped links on Explore', async () => {
    stubFetch({ ok: true });
    for (const [query, title, description] of [
      [
        '',
        'Explore Fediverse and Bluesky conversations on Mention',
        'Explore shows the newest public posts on Mention',
      ],
      [
        '?hl=es',
        'Explora conversaciones del Fediverso y Bluesky en Mention',
        'Explorar muestra las publicaciones públicas más recientes de Mention',
      ],
      [
        '?hl=ca',
        'Explora converses del Fedivers i Bluesky a Mention',
        'Explora mostra les publicacions públiques més recents de Mention',
      ],
    ]) {
      const res = await request(makeApp()).get(`/explore${query}`).set('Host', apex);
      expect(res.status).toBe(200);
      expect(res.text).toContain(`<title data-mention-seo="true">${title}</title>`);
      expect(res.text).toContain(`<h1 class="mp-title">${title}</h1>`);
      expect(res.text).toContain(`<p class="mp-lead">${description}`);
      // Every language is the one canonical page, which `?hl=` only localizes.
      expect(res.text).toContain(`rel="canonical" href="${origin}/explore"`);
      expect(res.text).not.toContain('hreflang');
    }
    for (const { query, home } of LANGUAGES) {
      const res = await request(makeApp()).get(`/explore${query}`).set('Host', apex);
      expect(res.text).toContain(homeAnchor(home));
    }
  });

  it('links a Watch page to the homepage and to Explore, under a breadcrumb', async () => {
    stubFetch({ ok: true });
    for (const { query, home, explore, films } of LANGUAGES) {
      const all = await request(makeApp()).get(`/watch${query}`).set('Host', apex);
      expect(all.status).toBe(200);
      expect(footerOf(all.text)).toContain(homeAnchor(home));
      expect(footerOf(all.text)).toContain(`<a href="${explore}">`);
      // The front page of Watch: Mention, then the page itself.
      expect(crumbsOf(all.text)).toBe(
        `<ol><li>${homeAnchor(home)}</li><li><span aria-current="page">Mention Watch</span></li></ol>`,
      );

      const tab = await request(makeApp()).get(`/watch/films${query}`).set('Host', apex);
      expect(tab.status).toBe(200);
      expect(footerOf(tab.text)).toContain(homeAnchor(home));
      expect(footerOf(tab.text)).toContain(`<a href="${explore}">`);
      // A tab: Mention, Watch, the tab.
      expect(tab.text).toContain(
        `<li><a href="/watch">Mention Watch</a></li><li><span aria-current="page">${films}</span></li></ol>`,
      );
    }
  });

  it('links a hashtag page and a local profile to the homepage', async () => {
    stubPublicAuthor();
    const tag = `homelink${Date.now()}`;
    const first = await seedOgPost({ hashtags: [tag] });
    await seedOgPost({ hashtags: [tag] });
    await seedOgPost({ hashtags: [tag] });
    vi.mocked(postHydrationService.hydratePosts).mockImplementation(async (rows) =>
      (rows as { id: string }[]).map(
        (row) =>
          ({
            id: row.id,
            user: { id: AUTHOR, username: 'nate', name: { displayName: 'Nate' } },
            content: { text: `words of ${row.id}` },
          }) as unknown as HydratedPost,
      ),
    );
    for (const { query, home } of LANGUAGES) {
      const hashtag = await request(makeApp()).get(`/hashtag/${tag}${query}`).set('Host', apex);
      expect(hashtag.text).toContain(`words of ${first}`);
      expect(hashtag.text).toContain(homeAnchor(home));

      // Styled frame (no colour), and the plain one (a colour seed the server cannot paint).
      const styled = await request(makeApp()).get(`/@nate${query}`);
      expect(styled.text).toContain('mp-pf-name');
      expect(styled.text).toContain(homeAnchor(home));

      stubFetch({
        ok: true,
        body: {
          data: { id: AUTHOR, username: 'nate2', name: { displayName: 'Nate' }, color: '#ff0088' },
        },
      });
      const plain = await request(makeApp()).get(`/@nate2${query}`);
      expect(plain.text).not.toContain('mp-pf-name');
      expect(plain.text).toContain(homeAnchor(home));
      stubPublicAuthor();
    }
  });

  it('links a remote profile to the homepage, beside its link to its own server', async () => {
    const actorUri = `https://origin.example/users/${AUTHOR}`;
    const handle = `${AUTHOR}@origin.example`;
    await getDb().insert(federatedActors).values({
      protocol: 'activitypub',
      uri: actorUri,
      username: AUTHOR,
      domain: 'origin.example',
      acct: handle,
      networkAcct: handle,
      type: 'Person',
      oxyUserId: AUTHOR,
      discoverable: true,
      indexable: true,
      lastFetchedAt: new Date(),
    });
    try {
      stubFetch({
        ok: true,
        body: {
          data: {
            id: AUTHOR,
            username: handle,
            name: { displayName: 'Origin Person' },
            type: 'federated',
            isFederated: true,
            federation: { actorUri, domain: 'origin.example' },
          },
        },
      });
      for (const { query, home } of LANGUAGES) {
        const res = await request(makeApp()).get(`/@${handle}${query}`);
        expect(res.status).toBe(200);
        expect(res.text).toContain('View on origin.example');
        expect(res.text).toContain(homeAnchor(home));
      }
    } finally {
      await getDb().delete(federatedActors).where(eq(federatedActors.uri, actorUri));
    }
  });

  it('links a post to the homepage and breadcrumbs it under its author, keeping its links to them', async () => {
    stubPublicAuthor();
    const postId = await seedOgPost();
    mockHydrated(postId, {
      content: { text: 'plain words for everyone' },
    } as Partial<HydratedPost>);
    for (const { query, home, post } of LANGUAGES) {
      const res = await request(makeApp())
        .get(`/p/${postId}${query}`)
        .set('User-Agent', 'facebookexternalhit/1.1');
      expect(res.status).toBe(200);
      expect(footerOf(res.text)).toContain(homeAnchor(home));
      expect(crumbsOf(res.text)).toBe(
        `<ol><li>${homeAnchor(home)}</li><li><a href="/@nate">Nate</a></li><li><span aria-current="page">${post}</span></li></ol>`,
      );
      // The post still links its author, as it did.
      expect(res.text).toContain('<h1 class="mp-name"><a href="/@nate">Nate</a></h1>');
      expect(res.text).toContain(`<a href="/p/${postId}">`);
    }
  });
});
