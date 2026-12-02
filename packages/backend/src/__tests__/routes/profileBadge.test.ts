import express from 'express';
import request from 'supertest';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../../config';
import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { userSettings } from '../../db/schema/userProfile';
import profileBadgeRoutes from '../../routes/profileBadge';
import profileSettingsRoutes from '../../routes/profileSettings';

const accountId = 'gold-badge-route-person';
const { getUser, hasPlus } = vi.hoisted(() => ({ getUser: vi.fn(), hasPlus: vi.fn() }));
vi.mock('../../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({ users: { get: getUser } }),
}));
vi.mock('../../services/accounts/mentionPlusAccess', () => ({ hasMentionPlus: hasPlus }));
vi.mock('../../utils/syraPodcast', () => ({ syraClient: {} }));
vi.mock('@oxy.so/core/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@oxy.so/core/server')>()),
  getRequiredOxyUserId: () => accountId,
}));

const app = express();
app.use(express.json());
app.use('/badges', profileBadgeRoutes);
app.use(
  '/private-profile',
  (req, _res, next) => {
    Object.assign(req, { user: { id: accountId }, accessToken: 'test-token' });
    next();
  },
  profileSettingsRoutes,
);

async function publicGold() {
  const response = await request(app).get(`/badges/${accountId}`).expect(200);
  return response.body.data.gold;
}

async function setGold(goldReputationCheck: boolean) {
  await request(app)
    .put('/private-profile/settings')
    .send({ appearance: { goldReputationCheck } })
    .expect(200);
}

describe('public reputation check appearance', () => {
  beforeAll(connectPostgres);
  afterAll(closePostgres);
  beforeEach(async () => {
    config.goldReputationCheckEnabled = true;
    await getDb().delete(userSettings).where(eq(userSettings.oxyUserId, accountId));
    getUser.mockReset().mockResolvedValue({ id: accountId, trustScore: 100 });
    hasPlus.mockReset().mockResolvedValue(true);
  });

  it('leaves the badge and setting off without checking entitlement during the hold', async () => {
    config.goldReputationCheckEnabled = false;
    const response = await request(app).get(`/badges/${accountId}`).expect(200);
    expect(response.body.data).toEqual({ enabled: false, gold: false });
    expect(getUser).not.toHaveBeenCalled();
    expect(hasPlus).not.toHaveBeenCalled();
  });

  it('defaults to gold for an eligible account and applies the saved opt-out for other viewers', async () => {
    expect(await publicGold()).toBe(true);
    await setGold(false);
    expect(await publicGold()).toBe(false);
    await setGold(true);
    expect(await publicGold()).toBe(true);
  });

  it('keeps the existing blue check when the account loses Plus', async () => {
    await setGold(true);
    hasPlus.mockResolvedValue(false);
    expect(await publicGold()).toBe(false);
  });

  it('does not style an account without a reputation check even if Plus is active', async () => {
    getUser.mockResolvedValue({ id: accountId, trustScore: 40 });
    await setGold(true);
    expect(await publicGold()).toBe(false);
    expect(hasPlus).not.toHaveBeenCalled();
  });
});
