/**
 * How many Oxy round trips ONE cold `/p/:id` page waits for one after another.
 *
 * Every Oxy call is a real network wait in production (20-70 ms each since
 * oxy-api moved to PlanetScale, 2026-11-29), so a page's latency is set by its
 * SERIAL Oxy stages, not by how many calls it makes. Each double here answers
 * after a fixed delay and records when it ran; the stages are the longest chain
 * of calls that each waited for the one before. Real hydration and real
 * Postgres, cold, as a crawler's first visit is.
 *
 * A budget, like `webShellPostPageStatements.integration.test.ts`: a change that
 * adds a stage to this path changes the number here, with a reason.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { adultSafetyFixture } from './helpers/adultSafety';
import { lookupManyOf } from './helpers/oxyLookup';

const { calls, clock, delayed } = vi.hoisted(() => {
  const OXY_DELAY_MS = 40;
  const recorded: { name: string; start: number; end: number }[] = [];
  const origin = { at: 0 };
  /** An Oxy call that answers after OXY_DELAY_MS and records when it ran. */
  const wrap =
    <A extends unknown[], R>(name: string, fn: (...args: A) => Promise<R> | R) =>
    async (...args: A): Promise<R> => {
      const start = performance.now() - origin.at;
      await new Promise((resolve) => setTimeout(resolve, OXY_DELAY_MS));
      const out = await fn(...args);
      recorded.push({ name, start, end: performance.now() - origin.at });
      return out;
    };
  return { calls: recorded, clock: origin, delayed: wrap };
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

/**
 * The longest chain of calls each of which started only after the one before it
 * answered: the Oxy round trips the page waited for one after another.
 */
function serialStages(recorded: readonly { start: number; end: number }[]): number {
  const ordered = [...recorded].sort((a, b) => a.start - b.start);
  const depth: number[] = [];
  ordered.forEach((call, index) => {
    let before = 0;
    for (let prior = 0; prior < index; prior++) {
      if (ordered[prior].end <= call.start) before = Math.max(before, depth[prior]);
    }
    depth.push(before + 1);
  });
  return Math.max(0, ...depth);
}

async function crawlCold(postId: string) {
  const app = express();
  app.use('/', webShellRoutes);
  calls.length = 0;
  clock.at = performance.now();
  return request(app).get(`/p/${postId}`).set('User-Agent', 'Googlebot/2.1');
}

describe('/p/:id serial Oxy stages, cold', () => {
  it("reads a post's replies beside its card, not after it", async () => {
    const res = await crawlCold(await seedThread());

    expect(res.status).toBe(200);
    expect(res.text).toContain('reply number 2');
    // 4, from 8 when the replies waited for the visibility decision AND the
    // card: the author's handle and profile (2), then the card's content
    // decision and authors (2), then the reply authors' handles and profiles
    // (2), then the replies' content decision and authors (2). The reply
    // authors' policies now run beside the author's, and the replies hydrate
    // beside the card. The calls themselves are the same ten.
    expect(calls).toHaveLength(10);
    expect(serialStages(calls)).toBe(4);
  });

  it('keeps a post without replies at its four stages', async () => {
    const res = await crawlCold(await seedLone());

    expect(res.status).toBe(200);
    expect(res.text).toContain('the post a crawler reads');
    // The page's decisions (handle, profile) and then its card (content
    // decision, authors): the card is never built before the page is allowed.
    expect(calls).toHaveLength(4);
    expect(serialStages(calls)).toBe(4);
  });
});
