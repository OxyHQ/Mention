/**
 * How many Oxy round trips ONE cold `GET /notifications/` waits for one after
 * another, and which of them it asks together.
 *
 * The same harness as `webShellPostPageOxyStages.integration.test.ts`: every
 * Oxy call waits at a gate, and once the route has asked nothing new for
 * {@link QUIET_MS} every held call is released together as one stage. Calls the
 * route makes together land in one stage; a call that needed an earlier answer
 * lands in a later one. Real hydration and real Postgres; every cache is cold
 * (the user-summary cache never hits), so this is the worst case.
 *
 * Measured 2026-11-30, the route's own calls already run together: the two-way
 * block check and the actor profiles are asked beside hydration's viewer reads.
 * What stays serial is dependent: the inbox's operated channels choose the
 * rows, the rows name the actors and posts, and hydration resolves authors only
 * for the posts its content decision admitted. A change that adds a stage here
 * changes the number, with a reason.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { adultSafetyFixture } from '../helpers/adultSafety';
import { lookupManyOf } from '../helpers/oxyLookup';

const { gate, delayed } = vi.hoisted(() => {
  const state = { held: [] as (() => void)[], seen: [] as string[] };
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

vi.mock('../../middleware/rateLimiter', () => ({
  apiRateLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../../services/moderation/crowdSourceClient', () => ({
  getCrowdSourceClient: () => ({ communityNotes: { shown: async () => [] } }),
}));
vi.mock('../../services/accounts/userSummaryCache', () => ({
  mget: vi.fn(async () => new Map()),
  mset: vi.fn(async () => undefined),
}));
vi.mock('../../utils/push', () => ({
  loadPushTargets: vi.fn(async () => new Map()),
  sendPushToTokens: vi.fn(),
  sendPushToUser: vi.fn(),
  formatPushForNotification: vi.fn(),
}));
const users = (ids: string[]) =>
  ids.map((id) => ({ id, username: id, name: { displayName: id }, badges: [], verified: false }));
vi.mock('../../runtime/oxyClient', () => ({
  getRuntimeOxyClient: () => ({
    users: { get: delayed('runtime.users.get', async (id: string) => users([id])[0]) },
    follows: {
      following: delayed('runtime.follows.following', async () => []),
      followers: delayed('runtime.follows.followers', async () => []),
    },
  }),
}));
vi.mock('../../utils/oxyHelpers', () => ({
  createScopedOxyClient: () => ({
    privacy: {
      blocked: delayed('privacy.blocked', async () => []),
      restricted: delayed('privacy.restricted', async () => []),
    },
    follows: {
      following: delayed('follows.following', async () => ({ following: [] })),
      followers: delayed('follows.followers', async () => ({ followers: [] })),
    },
    users: { me: delayed('users.me', async () => ({ id: 'viewer', locale: 'en' })) },
  }),
  callerOxyUser: () => ({ accounts: { list: delayed('accounts.list', async () => []) } }),
  callerAccountAccess: () => undefined,
  getServiceOxyClient: () => ({
    safety: delayedSafety(),
    users: {
      getMany: delayed('users.getMany', async (ids: string[]) => users(ids)),
      lookupMany: delayed(
        'users.lookupMany',
        lookupManyOf(async (ids: string[]) => users(ids)),
      ),
    },
    assets: {
      publicUrl: (id: string) => `https://cdn.test/${id}`,
    },
    getClarityDocuments: vi.fn(async () => ({})),
  }),
}));

import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import { uuidv7 } from '@oxy.so/db';
import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { notifications } from '../../db/schema/discovery';
import { clearPostScope, postScope, seedPost } from '../helpers/postFixtures';
import notificationsRouter from '../../routes/notifications';

const scope = postScope('notifications-oxy-stages');
const ACTOR = scope.user('actor');
const viewers: string[] = [];

beforeAll(async () => {
  await connectPostgres();
});
afterAll(async () => {
  await closePostgres();
});
afterEach(async () => {
  await getDb().delete(notifications).where(inArray(notifications.recipientId, viewers));
  await clearPostScope(scope);
});

/** How long the route must ask nothing new before the held calls are one stage. */
const QUIET_MS = 250;

async function listCold(viewer: string) {
  const app = express();
  app.use((req, _res, next) => {
    (req as typeof req & { user: { id: string } }).user = { id: viewer };
    (req as { accessToken?: string }).accessToken = 'test-viewer-session';
    next();
  });
  app.use('/', notificationsRouter);
  gate.held.length = 0;
  gate.seen.length = 0;
  let done = false;
  const response = request(app)
    .get('/')
    .then((res) => {
      done = true;
      return res;
    });
  const stages: string[][] = [];
  while (!done) {
    const seenBefore = gate.seen.length;
    await new Promise((resolve) => setTimeout(resolve, QUIET_MS));
    if (done || gate.seen.length !== seenBefore || gate.held.length === 0) continue;
    stages.push(gate.seen.slice(stages.flat().length));
    for (const release of gate.held.splice(0)) release();
  }
  return { res: await response, stages, calls: [...gate.seen] };
}

describe('GET /notifications/ serial Oxy stages, cold', () => {
  it('asks the block check and the actor profiles beside hydration, not after it', async () => {
    const viewer = `oxy-notif-stage-viewer-${randomUUID()}`;
    viewers.push(viewer);
    const post = await seedPost(scope, {
      oxyUserId: viewer,
      authorship: [{ oxyUserId: viewer, role: 'owner', status: 'accepted' }],
      content: { variants: [{ source: 'author', text: 'my post', tag: 'en' }] },
    });
    const reply = await seedPost(scope, {
      oxyUserId: ACTOR,
      authorship: [{ oxyUserId: ACTOR, role: 'owner', status: 'accepted' }],
      parentPostId: post.id,
      content: { variants: [{ source: 'author', text: 'a reply', tag: 'en' }] },
    });
    await getDb()
      .insert(notifications)
      .values([
        {
          id: uuidv7(),
          recipientId: viewer,
          actorId: ACTOR,
          type: 'like',
          entityType: 'post',
          entityId: post.id,
        },
        {
          id: uuidv7(),
          recipientId: viewer,
          actorId: ACTOR,
          type: 'reply',
          entityType: 'reply',
          entityId: reply.id,
        },
      ]);

    const { res, stages, calls } = await listCold(viewer);

    expect(res.status).toBe(200);
    expect(res.body.notifications).toHaveLength(2);
    // 1. the inbox's operated channels (they choose the rows);
    // 2. the two-way block check and the actor profiles, BESIDE hydration's
    //    viewer reads (languages, blocks, restrictions, follow graph): each
    //    starts before any of the others has answered;
    // 3. hydration's content decision; 4. the admitted posts' authors.
    expect(stages).toHaveLength(4);
    expect(stages[0]).toEqual(['accounts.list']);
    expect(stages[1]).toEqual(
      expect.arrayContaining([
        'safety.profileAccessBatch',
        'users.lookupMany',
        'privacy.blocked',
        'privacy.restricted',
      ]),
    );
    expect(stages[2]).toEqual(['safety.contentAccessBatch']);
    expect(stages[3]).toEqual(['users.lookupMany']);
    expect(calls).toHaveLength(10);
  });
});
