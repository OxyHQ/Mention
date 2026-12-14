import express from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';

/**
 * `PUT /profile/settings/interests` and the `interests.tags` of
 * `PUT /profile/settings`, through the real router against real rows.
 *
 * Health is not kept as an interest (`services/topics/excludedUserTopics`): the
 * chip endpoint answers 400 for it, the whole-list save drops it and keeps the
 * rest, and turning one off still works so a stale chip can be cleared. The
 * module mocks are the same circular-import stubs the sibling route suites use.
 */

const TEST_USER = `interests-route-${process.pid}`;

vi.mock('@oxy.so/core/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@oxy.so/core/server')>()),
  requireOxyAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
    (req as express.Request & { user?: { id: string } }).user = { id: TEST_USER };
    next();
  },
  getRequiredOxyUserId: () => TEST_USER,
}));
vi.mock('../../utils/userSettings', () => ({
  ensureUserSettings: vi.fn(),
  buildSettingsResponseForViewer: vi.fn(),
}));
vi.mock('../../utils/oxyHelpers', () => ({
  ensureProfileMediaPublic: vi.fn().mockResolvedValue(undefined),
  callerAccountAccess: vi.fn(),
}));
vi.mock('../../utils/syraPodcast', () => ({ syraClient: {} }));

import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { userSettings } from '../../db/schema/userProfile';
import profileSettingsRoutes from '../../routes/profileSettings';

const app = express();
app.use(express.json());
app.use('/profile', profileSettingsRoutes);

async function storedTags(): Promise<string[] | null> {
  const [row] = await getDb()
    .select({ interestTags: userSettings.interestTags })
    .from(userSettings)
    .where(eq(userSettings.oxyUserId, TEST_USER));
  return row?.interestTags ?? null;
}

beforeAll(async () => {
  await connectPostgres();
});

afterEach(async () => {
  await getDb().delete(userSettings).where(eq(userSettings.oxyUserId, TEST_USER));
});

afterAll(async () => {
  await closePostgres();
});

describe('PUT /profile/settings/interests', () => {
  it('selects an ordinary topic', async () => {
    await request(app)
      .put('/profile/settings/interests')
      .send({ slug: 'Music', enabled: true })
      .expect(200);
    expect(await storedTags()).toEqual(['music']);
  });

  it.each(['health', 'Fitness', 'mental_health'])('refuses %s, writing nothing', async (slug) => {
    const res = await request(app).put('/profile/settings/interests').send({ slug, enabled: true });

    expect(res.status).toBe(400);
    expect(await storedTags()).toBeNull();
  });

  it('still clears a health chip stored before the rule', async () => {
    await getDb()
      .insert(userSettings)
      .values({ oxyUserId: TEST_USER, interestTags: ['health', 'music'] });

    await request(app)
      .put('/profile/settings/interests')
      .send({ slug: 'health', enabled: false })
      .expect(200);

    expect(await storedTags()).toEqual(['music']);
  });
});

describe('PUT /profile/settings interests.tags', () => {
  it('saves the list without health and does not fail the rest of it', async () => {
    await request(app)
      .put('/profile/settings')
      .send({ interests: { tags: ['music', 'health', 'wellness', 'science'] } })
      .expect(200);

    expect(await storedTags()).toEqual(['music', 'science']);
  });
});
