/**
 * How many Oxy round trips ONE cold `/p/:id` page waits for one after another.
 *
 * Every Oxy call is a real network wait in production (20-70 ms each since
 * oxy-api moved to PlanetScale, 2026-11-29), so a page's latency is set by its
 * SERIAL Oxy stages, not by how many calls it makes. The doubles hold every
 * call until the test releases a stage (`crawlCold`). Real hydration and real
 * Postgres, cold, as a crawler's first visit is.
 *
 * A budget, like `webShellPostPageStatements.integration.test.ts`: a change that
 * adds a stage to this path changes the number here, with a reason.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { adultSafetyFixture } from './helpers/adultSafety';
import { lookupManyOf } from './helpers/oxyLookup';

const { gate, delayed } = vi.hoisted(() => {
  /** Calls held at the gate, and every call seen since the last reset. */
  const state = { held: [] as (() => void)[], seen: [] as string[] };
  /** An Oxy call that waits at the gate until the test releases its stage. */
  const wrap =
    <A extends unknown[], R>(name: string, fn: (...args: A) => Promise<R> | R) =>
    async (...args: A): Promise<R> => {
      state.seen.push(name);
      await new Promise<void>((release) => state.held.push(release));
      return fn(...args);
    };
  return { gate: state, delayed: wrap };
});

function delayedSafety() {
  const safety = adultSafetyFixture() as unknown as Record<string, unknown>;
  for (const key of Object.keys(safety)) {
    const fn = safety[key];
    if (typeof fn === 'function') safety[key] = delayed(`safety.${key}`, fn as () => unknown);
  }
  return safety;
}

vi.mock('../services/moderation/crowdSourceClient', () => ({
  getCrowdSourceClient: () => ({ communityNotes: { shown: async () => [] } }),
}));

const { getUsersByIds, byUsernameInScope } = vi.hoisted(() => ({
  getUsersByIds: vi.fn(),
  byUsernameInScope: vi.fn(),
}));

vi.mock('../runtime/oxyClient', () => ({
  getRuntimeOxyClient: () => ({
    users: { get: vi.fn() },
    follows: { following: vi.fn(async () => []), followers: vi.fn(async () => []) },
  }),
}));

vi.mock('../utils/oxyHelpers', () => ({
  // What the real ones answer for an anonymous request.
  createScopedOxyClient: () => undefined,
  callerOxyUser: () => undefined,
  getServiceOxyClient: () => ({
    safety: delayedSafety(),
    users: {
      getMany: delayed('users.getMany', (ids: string[]) => getUsersByIds(ids)),
      lookupMany: delayed(
        'users.lookupMany',
        lookupManyOf((ids: string[]) => getUsersByIds(ids)),
      ),
      byUsername: delayed('users.byUsername', (h: string) => byUsernameInScope(h)),
    },
    assets: { publicUrl: (id: string) => `https://cdn.test/${id}` },
    getClarityDocuments: vi.fn(async () => ({})),
    withCallOptions: () => ({
      users: { byUsername: delayed('users.byUsername', (h: string) => byUsernameInScope(h)) },
    }),
  }),
}));

vi.mock('../utils/privacyHelpers', () => ({
  // An anonymous viewer has no privacy or graph context to resolve.
  resolveViewerPrivacyAndGraph: vi.fn(async () => undefined),
  getBlockedUserIds: vi.fn(async () => []),
  getRestrictedUserIds: vi.fn(async () => []),
  extractFollowingIds: vi.fn(() => []),
  extractFollowersIds: vi.fn(() => []),
}));

import express from 'express';
import request from 'supertest';
import { inArray } from 'drizzle-orm';
import { closePostgres, connectPostgres, getDb } from '../db/postgres';
import { userSettings } from '../db/schema/userProfile';
import webShellRoutes from '../routes/webShell.routes';
import { feedController } from '../controllers/feed.controller';
import {
  contentAccessScope,
  runWithContentAccessScope,
} from '../services/moderation/contentAccessBatcher';
import { clearPostScope, postScope, seedPost } from './helpers/postFixtures';

const scope = postScope('p-page-statements');
const AUTHOR = scope.user('author');
const REPLIER_A = scope.user('replier-a');
const REPLIER_B = scope.user('replier-b');
const PEOPLE = [AUTHOR, REPLIER_A, REPLIER_B];

const SHELL =
  '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Mention</title></head>' +
  '<body><div id="root"></div></body></html>';

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

beforeEach(async () => {
  getUsersByIds.mockReset();
  getUsersByIds.mockImplementation(async (ids: string[]) =>
    ids.map((id) => ({ id, username: id, name: { displayName: id }, badges: [], verified: false })),
  );
  byUsernameInScope.mockReset();
  byUsernameInScope.mockImplementation(async (handle: string) => ({
    id: handle,
    username: handle,
    name: { displayName: handle },
  }));
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ ok: true, text: async () => SHELL }) as unknown as Response),
  );
  await getDb()
    .insert(userSettings)
    .values(PEOPLE.map((oxyUserId) => ({ oxyUserId, privacyProfileVisibility: 'public' as const })))
    .onConflictDoNothing();
});

afterEach(async () => {
  vi.unstubAllGlobals();
  await clearPostScope(scope);
  await getDb().delete(userSettings).where(inArray(userSettings.oxyUserId, PEOPLE));
});

async function seedThread(): Promise<string> {
  const post = await seedPost(scope, {
    oxyUserId: AUTHOR,
    authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
    content: { variants: [{ source: 'author', text: 'the post a crawler reads', tag: 'en' }] },
    stats: { commentsCount: 3 } as never,
  });
  for (const [index, replier] of [REPLIER_A, REPLIER_B, REPLIER_A].entries()) {
    await seedPost(scope, {
      oxyUserId: replier,
      authorship: [{ oxyUserId: replier, role: 'owner', status: 'accepted' }],
      parentPostId: post.id,
      content: { variants: [{ source: 'author', text: `reply number ${index}`, tag: 'en' }] },
    });
  }
  return post.id;
}

async function seedLone(): Promise<string> {
  const post = await seedPost(scope, {
    oxyUserId: AUTHOR,
    authorship: [{ oxyUserId: AUTHOR, role: 'owner', status: 'accepted' }],
    content: { variants: [{ source: 'author', text: 'the post a crawler reads', tag: 'en' }] },
  });
  return post.id;
}

/** How long the page must ask nothing new before the held calls are one stage. */
const QUIET_MS = 250;

/**
 * Crawl a post page cold and count its SERIAL Oxy stages.
 *
 * Every Oxy call waits at a gate. Once the page has asked nothing new for
 * {@link QUIET_MS} (its database reads and CPU between calls are done), every
 * call it is waiting on is released together: one stage. Calls the page could
 * make together are released together; a call that needed an earlier answer
 * arrives only after it, in a later stage. No wall-clock threshold decides the
 * count, so a loaded machine slows the test down but does not change it.
 */
async function crawlCold(postId: string) {
  const app = express();
  // One content-decision scope per request, mounted before the web shell as
  // `app.ts` mounts it.
  app.use(contentAccessScope);
  app.use('/', webShellRoutes);
  gate.held.length = 0;
  gate.seen.length = 0;
  let done = false;
  const response = request(app)
    .get(`/p/${postId}`)
    .set('User-Agent', 'Googlebot/2.1')
    .then((res) => {
      done = true;
      return res;
    });
  let stages = 0;
  while (!done) {
    const seenBefore = gate.seen.length;
    await new Promise((resolve) => setTimeout(resolve, QUIET_MS));
    if (done || gate.seen.length !== seenBefore || gate.held.length === 0) continue;
    stages += 1;
    for (const release of gate.held.splice(0)) release();
  }
  return { res: await response, stages, calls: [...gate.seen] };
}

describe('/p/:id serial Oxy stages, cold', () => {
  it("reads a post's replies beside its card, not after it", async () => {
    const { res, stages, calls } = await crawlCold(await seedThread());

    expect(res.status).toBe(200);
    expect(res.text).toContain('reply number 2');
    // 4, from 8 when the replies waited for the visibility decision AND the
    // card: the author's handle and profile (2), then the card's content
    // decision and authors (2), then the reply authors' handles and profiles
    // (2), then the replies' content decision and authors (2). The reply
    // authors' policies now run beside the author's, and the replies hydrate
    // beside the card. At most the same ten calls: a handle one lookup put in
    // the user-summary cache can spare another its own lookup, depending on
    // which answered first.
    expect(calls.length).toBeLessThanOrEqual(10);
    expect(stages).toBeLessThanOrEqual(4);
  });

  it('keeps a post without replies at its four stages', async () => {
    const { res, stages, calls } = await crawlCold(await seedLone());

    expect(res.status).toBe(200);
    expect(res.text).toContain('the post a crawler reads');
    // The page's decisions (handle, profile) and then its card (content
    // decision, authors): the card is never built before the page is allowed.
    expect(calls).toHaveLength(4);
    expect(stages).toBe(4);
  });

  // The app's first read of the page's post (`GET /feed/item/:id`) is answered
  // by the document for an anonymous reader: the page builds it beside its
  // card, in the same request, so the card's content decision and authors
  // answer it too, and the app does not ask again.
  it("carries the anonymous reader's post in the document at no extra Oxy call", async () => {
    const id = await seedLone();
    const { res, calls } = await crawlCold(id);

    expect(res.status).toBe(200);
    const block =
      /<script type="application\/json" id="mention-bootstrap">([\s\S]*?)<\/script>/.exec(res.text);
    expect(block).not.toBeNull();
    const bootstrap = JSON.parse(block?.[1] ?? '{}') as {
      post?: { id: string; data: { id: string } };
    };
    expect(bootstrap.post?.id).toBe(id);
    expect(String(bootstrap.post?.data.id)).toBe(id);
    expect(calls).toHaveLength(4);

    // What the app's own read of it costs, which it no longer makes.
    gate.seen.length = 0;
    const releasing = setInterval(() => {
      for (const release of gate.held.splice(0)) release();
    }, 5);
    try {
      const answer = await runWithContentAccessScope(() =>
        feedController.loadFeedItem({ params: { id }, headers: {} } as never, id),
      );
      expect(String(answer?.id)).toBe(id);
    } finally {
      clearInterval(releasing);
    }
    expect(gate.seen.length).toBeGreaterThanOrEqual(1);
    process.stdout.write(
      `[post bootstrap] page calls ${calls.length}: ${calls.join(', ')}; ` +
        `separate /feed/item calls ${gate.seen.length}: ${gate.seen.join(', ')}\n`,
    );
  });
});
