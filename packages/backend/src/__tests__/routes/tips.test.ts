/**
 * Creator tips against real rows: opt-in, onboarding link, tip checkout, settlement and the creator's notice.
 *
 * Peable is a fake that holds exactly what the tip service reads (`helpers/fakeTipGateway.ts`); everything else
 * is the real thing, the service, the repository, the notification writer and Postgres, because a spy proves
 * only that a route called something.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, inArray } from 'drizzle-orm';
import express from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { TIP_MAX_FAIR_BASE_UNITS, TIP_MIN_FAIR_BASE_UNITS } from '@mention/shared-types/tips';
import { lookupManyOf } from '../helpers/oxyLookup';
import { adultSafetyFixture } from '../helpers/adultSafety';
import { createFakePeable, type FakePeable } from '../helpers/fakeTipGateway';
import { clearPostScope, postScope, seedPost } from '../helpers/postFixtures';

const mocks = vi.hoisted(() => ({
  getUsersByIds: vi.fn(),
  getUserById: vi.fn(),
  sendPushToTokens: vi.fn(),
  formatPushForNotification: vi.fn(),
  blockedEitherWay: vi.fn(),
  canRequestReadPost: vi.fn(),
}));

vi.mock('../../utils/oxyHelpers', async () => ({
  getServiceOxyClient: () => ({
    users: {
      getMany: mocks.getUsersByIds,
      lookupMany: lookupManyOf((ids: string[]) => mocks.getUsersByIds(ids)),
      get: mocks.getUserById,
    },
    safety: adultSafetyFixture(),
  }),
  ...(await import('../helpers/accountAccess')).rosterMocks(() => undefined),
  createScopedOxyClient: () => ({}),
}));
vi.mock('../../utils/privacyHelpers', () => ({
  blockedEitherWay: (...args: unknown[]) => mocks.blockedEitherWay(...args),
  separatedByRetainedBlock: async (pairs: readonly unknown[]) => pairs.map(() => false),
}));
vi.mock('../../utils/safetyRequester', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/safetyRequester')>()),
  safetyRequesterFor: () => ({ actingForAccountId: 'requester' }),
}));
vi.mock('../../services/posts/access/postReadAccess', () => ({
  canRequestReadPost: (...args: unknown[]) => mocks.canRequestReadPost(...args),
}));
vi.mock('../../utils/push', () => ({
  loadPushTargets: vi.fn(
    async (ids: readonly string[]) => new Map(ids.map((id) => [id, ['token']])),
  ),
  sendPushToTokens: mocks.sendPushToTokens,
  formatPushForNotification: mocks.formatPushForNotification,
}));
vi.mock('../../runtime/socketServer', () => ({ getRuntimeSocketServer: () => undefined }));

import { closePostgres, connectPostgres, type Database } from '../../db/postgres';
import { notifications } from '../../db/schema/discovery';
import { creatorTipAccounts, tips } from '../../db/schema/tips';
import { createPublicTipsRouter, createTipsRouter } from '../../routes/tips.routes';
import { resetTipEligibility } from '../../services/tips/tipEligibility';
import { createTipService, notifyTipCreator, postAuthorOf } from '../../services/tips/tipService';

const scope = postScope('tips-route');
let db: Database;
let peable: FakePeable;
const createdUserIds: string[] = [];

function account(label: string): string {
  const id = `oxy-${label}-${randomUUID()}`;
  createdUserIds.push(id);
  return id;
}

function oxyUser(id: string) {
  return { id, username: `user-${id.slice(-4)}`, name: { displayName: 'Someone' }, avatar: 'f' };
}

function makeService() {
  return createTipService({
    gateway: peable.gateway,
    settingsUrl: () => 'https://mention.test/settings/tips',
    notifyCreator: notifyTipCreator,
    postAuthorOf,
    people: async (ids) =>
      new Map(
        ids.map((id) => [id, { id, username: `user-${id.slice(-4)}`, displayName: 'Someone' }]),
      ),
    now: () => new Date(),
  });
}

function makeApp(viewer: string | undefined, options: { serviceApp?: boolean } = {}) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (viewer) {
      const authed = req as typeof req & { user: { id: string }; accessToken: string };
      authed.user = { id: viewer };
      authed.accessToken = `bearer-${viewer}`;
      if (options.serviceApp) (req as { serviceApp?: boolean }).serviceApp = true;
    }
    next();
  });
  app.use('/', createTipsRouter(makeService()));
  return app;
}

/** A creator whose wallet is confirmed and who receives tips. */
async function receivingCreator(label = 'creator') {
  const creator = account(label);
  const app = makeApp(creator);
  await request(app).post('/settings/link').expect(200);
  const [row] = await db
    .select()
    .from(creatorTipAccounts)
    .where(eq(creatorTipAccounts.oxyUserId, creator));
  peable.confirm(row.peableAccountId);
  await request(app).post('/settings/sync').expect(200);
  return { creator, peableAccountId: row.peableAccountId };
}

const tipBody = (creatorId: string, overrides: Record<string, unknown> = {}) => ({
  creatorId,
  amountFairBaseUnits: 500_000_000,
  idempotencyKey: randomUUID(),
  ...overrides,
});

beforeAll(async () => {
  db = await connectPostgres();
});

beforeEach(() => {
  vi.clearAllMocks();
  peable = createFakePeable();
  resetTipEligibility();
  mocks.getUsersByIds.mockImplementation(async (ids: string[]) => ids.map(oxyUser));
  mocks.getUserById.mockImplementation(async (id: string) => oxyUser(id));
  mocks.formatPushForNotification.mockResolvedValue({ title: 't', body: 'b', data: {} });
  mocks.blockedEitherWay.mockResolvedValue(new Set());
  mocks.canRequestReadPost.mockResolvedValue(true);
});

afterEach(async () => {
  if (createdUserIds.length > 0) {
    await db.delete(notifications).where(inArray(notifications.recipientId, createdUserIds));
    await db.delete(tips).where(inArray(tips.creatorOxyUserId, createdUserIds));
    await db
      .delete(creatorTipAccounts)
      .where(inArray(creatorTipAccounts.oxyUserId, createdUserIds));
    createdUserIds.length = 0;
  }
  await clearPostScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

describe('a creator opts in', () => {
  it('starts not linked, with nothing received', async () => {
    const creator = account('creator');
    const settings = await request(makeApp(creator)).get('/settings').expect(200);
    expect(settings.body).toMatchObject({
      status: 'not_linked',
      enabled: false,
      receiving: false,
      network: null,
      received: { count: 0, fairBaseUnits: 0, recent: [] },
    });
  });

  it("opens the creator's own Peable FairCoin account and answers Peable's confirmation page", async () => {
    const creator = account('creator');
    const app = makeApp(creator);

    const link = await request(app).post('/settings/link').expect(200);
    expect(link.body.url).toMatch(/^https:\/\/peable\.test\/connect\/ca_/);
    expect(new Date(link.body.expiresAt).getTime()).toBeGreaterThan(Date.now());

    // The account names the creator's OWN Oxy account as the receiver, on the merchant's network.
    expect(peable.gateway.openAccount).toHaveBeenCalledWith(creator, 'testnet');
    expect(peable.gateway.accountLink).toHaveBeenCalledWith(
      creator,
      expect.stringMatching(/^ca_/),
      {
        returnUrl: 'https://mention.test/settings/tips?peable=return',
        refreshUrl: 'https://mention.test/settings/tips?peable=refresh',
      },
    );
    const settings = await request(app).get('/settings').expect(200);
    expect(settings.body).toMatchObject({
      status: 'pending',
      receiving: false,
      network: 'testnet',
    });
  });

  it('opens one account however often the link is asked for, and mints a fresh link each time', async () => {
    const creator = account('creator');
    const app = makeApp(creator);
    const first = await request(app).post('/settings/link').expect(200);
    const second = await request(app).post('/settings/link').expect(200);
    expect(first.body.url).toBe(second.body.url);
    const rows = await db
      .select()
      .from(creatorTipAccounts)
      .where(eq(creatorTipAccounts.oxyUserId, creator));
    expect(rows).toHaveLength(1);
    expect(peable.gateway.accountLink).toHaveBeenCalledTimes(2);
  });

  it('is active only once Peable says the creator confirmed, and then the link is refused', async () => {
    const { creator } = await receivingCreator();
    const app = makeApp(creator);
    const settings = await request(app).get('/settings').expect(200);
    expect(settings.body).toMatchObject({ status: 'active', enabled: true, receiving: true });
    expect(settings.body.confirmedAt).toEqual(expect.any(String));
    await request(app).post('/settings/link').expect(409, { code: 'already-linked' });
  });

  it('stays pending when the creator has not confirmed on Peable', async () => {
    const creator = account('creator');
    const app = makeApp(creator);
    await request(app).post('/settings/link').expect(200);
    const synced = await request(app).post('/settings/sync').expect(200);
    expect(synced.body).toMatchObject({ status: 'pending', receiving: false });
  });

  it('refuses an account Peable answers for someone else', async () => {
    const creator = account('creator');
    const app = makeApp(creator);
    await request(app).post('/settings/link').expect(200);
    const [row] = await db
      .select()
      .from(creatorTipAccounts)
      .where(eq(creatorTipAccounts.oxyUserId, creator));
    const stored = peable.accounts.get(row.peableAccountId);
    if (!stored?.faircoin) throw new Error('missing fake account');
    stored.faircoin = { ...stored.faircoin, status: 'active', oxy_user_id: 'someone-else' };
    await request(app).post('/settings/sync').expect(503, { code: 'tips-unavailable' });
    const after = await request(app).get('/settings').expect(200);
    expect(after.body.status).toBe('pending');
  });

  it('switches tips off and on without a second confirmation', async () => {
    const { creator } = await receivingCreator();
    const app = makeApp(creator);
    const off = await request(app).patch('/settings').send({ enabled: false }).expect(200);
    expect(off.body).toMatchObject({ status: 'active', enabled: false, receiving: false });
    const on = await request(app).patch('/settings').send({ enabled: true }).expect(200);
    expect(on.body).toMatchObject({ status: 'active', enabled: true, receiving: true });
    expect(peable.gateway.accountLink).toHaveBeenCalledTimes(1);
  });

  it('cannot switch tips on before linking, and takes only a boolean', async () => {
    const creator = account('creator');
    const app = makeApp(creator);
    await request(app).patch('/settings').send({ enabled: true }).expect(409);
    await request(app).patch('/settings').send({ enabled: 'yes' }).expect(400);
    await request(app).patch('/settings').send({ enabled: true, extra: 1 }).expect(400);
  });

  it('is the signed-in person themselves, never a service acting for them', async () => {
    const creator = account('creator');
    await request(makeApp(undefined)).get('/settings').expect(401);
    await request(makeApp(creator, { serviceApp: true }))
      .get('/settings')
      .expect(401);
    await request(makeApp(creator, { serviceApp: true }))
      .post('/settings/link')
      .expect(401);
    expect(peable.gateway.openAccount).not.toHaveBeenCalled();
  });
});

describe('POST / (start a tip)', () => {
  it('opens a FAIR checkout paid straight to the creator, with no fee', async () => {
    const { creator, peableAccountId } = await receivingCreator();
    const tipper = account('tipper');
    const key = randomUUID();
    const res = await request(makeApp(tipper))
      .post('/')
      .send(tipBody(creator, { idempotencyKey: key }))
      .expect(201);

    expect(res.body.clientSecret).toMatch(/^cs_test\d+_secret_/);
    expect(res.body.tip).toMatchObject({
      status: 'pending',
      amountFairBaseUnits: 500_000_000,
      creatorId: creator,
      postId: null,
      settledAt: null,
    });
    expect(peable.created).toEqual([
      {
        tipId: res.body.tip.id,
        tipperId: tipper,
        peableAccountId,
        amountFairBaseUnits: 500_000_000,
      },
    ]);
    const [row] = await db.select().from(tips).where(eq(tips.id, res.body.tip.id));
    expect(row).toMatchObject({
      tipperOxyUserId: tipper,
      creatorOxyUserId: creator,
      network: 'testnet',
      status: 'pending',
      idempotencyKey: key,
    });
    expect(row.peableSessionId).toMatch(/^cs_test/);
  });

  it('records the post a tip is sent from, when it is the creator’s', async () => {
    const { creator } = await receivingCreator();
    const post = await seedPost(scope, { oxyUserId: creator });
    const res = await request(makeApp(account('tipper')))
      .post('/')
      .send(tipBody(creator, { postId: post.id }))
      .expect(201);
    expect(res.body.tip.postId).toBe(post.id);
  });

  it('refuses a post that is not the creator’s or that the tipper cannot read', async () => {
    const { creator } = await receivingCreator();
    const other = await seedPost(scope, { oxyUserId: account('someone') });
    const tipper = makeApp(account('tipper'));
    await request(tipper)
      .post('/')
      .send(tipBody(creator, { postId: other.id }))
      .expect(404, { code: 'not-found' });
    const mine = await seedPost(scope, { oxyUserId: creator });
    mocks.canRequestReadPost.mockResolvedValueOnce(false);
    await request(tipper)
      .post('/')
      .send(tipBody(creator, { postId: mine.id }))
      .expect(404, { code: 'not-found' });
    expect(peable.created).toHaveLength(0);
  });

  it('refuses a tip to yourself', async () => {
    const { creator } = await receivingCreator();
    await request(makeApp(creator))
      .post('/')
      .send(tipBody(creator))
      .expect(403, { code: 'self-tip' });
    expect(peable.created).toHaveLength(0);
  });

  it('refuses a creator who never opted in, has not confirmed, or switched tips off', async () => {
    const tipper = makeApp(account('tipper'));
    const never = account('never');
    await request(tipper)
      .post('/')
      .send(tipBody(never))
      .expect(409, { code: 'creator-not-receiving' });

    const pending = account('pending');
    await request(makeApp(pending)).post('/settings/link').expect(200);
    await request(tipper)
      .post('/')
      .send(tipBody(pending))
      .expect(409, { code: 'creator-not-receiving' });

    const { creator } = await receivingCreator('switched-off');
    await request(makeApp(creator)).patch('/settings').send({ enabled: false }).expect(200);
    await request(tipper)
      .post('/')
      .send(tipBody(creator))
      .expect(409, { code: 'creator-not-receiving' });
    expect(peable.created).toHaveLength(0);
  });

  it('refuses amounts outside FAIR base units in the tip range', async () => {
    const { creator } = await receivingCreator();
    const tipper = makeApp(account('tipper'));
    for (const amountFairBaseUnits of [
      0,
      -5,
      1.5,
      TIP_MIN_FAIR_BASE_UNITS - 1,
      TIP_MAX_FAIR_BASE_UNITS + 1,
      '500000000',
      null,
    ]) {
      await request(tipper)
        .post('/')
        .send(tipBody(creator, { amountFairBaseUnits }))
        .expect(422, { code: 'invalid-amount' });
    }
    await request(tipper)
      .post('/')
      .send({ creatorId: creator, amountFairBaseUnits: 500_000_000 })
      .expect(422);
    await request(tipper)
      .post('/')
      .send(tipBody(creator, { idempotencyKey: 'not-a-uuid' }))
      .expect(422);
    await request(tipper)
      .post('/')
      .send(tipBody(creator, { applicationFee: 5 }))
      .expect(422);
    expect(peable.created).toHaveLength(0);
  });

  it('refuses a tip across a block in either direction', async () => {
    const { creator } = await receivingCreator();
    mocks.blockedEitherWay.mockResolvedValueOnce(new Set([creator]));
    await request(makeApp(account('tipper')))
      .post('/')
      .send(tipBody(creator))
      .expect(403, { code: 'blocked' });
    expect(peable.created).toHaveLength(0);
  });

  it('answers a retried request with the same tip and the same checkout', async () => {
    const { creator } = await receivingCreator();
    const tipper = makeApp(account('tipper'));
    const body = tipBody(creator);
    const first = await request(tipper).post('/').send(body).expect(201);
    const second = await request(tipper).post('/').send(body).expect(201);
    expect(second.body.tip.id).toBe(first.body.tip.id);
    expect(second.body.clientSecret).toBe(first.body.clientSecret);
    expect(peable.created).toHaveLength(1);
    expect(await db.select().from(tips).where(eq(tips.creatorOxyUserId, creator))).toHaveLength(1);
  });

  it('refuses a key reused for a different tip', async () => {
    const { creator } = await receivingCreator();
    const tipper = makeApp(account('tipper'));
    const body = tipBody(creator);
    await request(tipper).post('/').send(body).expect(201);
    await request(tipper)
      .post('/')
      .send({ ...body, amountFairBaseUnits: 600_000_000 })
      .expect(409, { code: 'idempotency-conflict' });
  });

  it('is unavailable, and says nothing of Peable, when the checkout cannot be opened', async () => {
    const { creator } = await receivingCreator();
    vi.mocked(peable.gateway.createSession).mockRejectedValueOnce(
      new Error('cs_live_secret in a message'),
    );
    const res = await request(makeApp(account('tipper')))
      .post('/')
      .send(tipBody(creator));
    expect(res.status).toBe(503);
    expect(JSON.stringify(res.body)).toBe('{"code":"tips-unavailable"}');
  });

  it('is the tipper themselves, never a service acting for them', async () => {
    const { creator } = await receivingCreator();
    await request(makeApp(undefined)).post('/').send(tipBody(creator)).expect(401);
    await request(makeApp(account('tipper'), { serviceApp: true }))
      .post('/')
      .send(tipBody(creator))
      .expect(401);
    expect(peable.created).toHaveLength(0);
  });
});

describe('settlement', () => {
  async function openTip(amountFairBaseUnits = 500_000_000) {
    const { creator } = await receivingCreator();
    const tipper = account('tipper');
    const res = await request(makeApp(tipper))
      .post('/')
      .send(tipBody(creator, { amountFairBaseUnits }))
      .expect(201);
    const sessionId = (await db.select().from(tips).where(eq(tips.id, res.body.tip.id)))[0]
      .peableSessionId as string;
    return { creator, tipper, tipId: res.body.tip.id as string, sessionId };
  }
  const notified = (creator: string) =>
    db
      .select()
      .from(notifications)
      .where(and(eq(notifications.recipientId, creator), eq(notifications.type, 'tip')));

  it('stays pending while the payment is broadcast but unconfirmed', async () => {
    const { tipper, tipId, creator } = await openTip();
    const read = await request(makeApp(tipper)).get(`/${tipId}`).expect(200);
    expect(read.body).toMatchObject({ id: tipId, status: 'pending', settledAt: null });
    expect(await notified(creator)).toHaveLength(0);
  });

  it('settles once Peable says it was paid, and tells the creator exactly once', async () => {
    const { creator, tipper, tipId, sessionId } = await openTip();
    peable.pay(sessionId);

    const read = await request(makeApp(tipper)).get(`/${tipId}`).expect(200);
    expect(read.body).toMatchObject({ status: 'settled', amountFairBaseUnits: 500_000_000 });
    expect(read.body.settledAt).toEqual(expect.any(String));

    const [row] = await db.select().from(tips).where(eq(tips.id, tipId));
    expect(row).toMatchObject({ status: 'settled' });
    expect(row.peablePaymentIntentId).toMatch(/^pi_test/);

    // The creator's notification: the tipper is the actor and the tip is the entity.
    const rows = await notified(creator);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorId: tipper,
      entityId: tipId,
      entityType: 'tip',
      read: false,
    });
    expect(mocks.sendPushToTokens).toHaveBeenCalledTimes(1);

    // Reading again, as either person, settles and notifies nothing more.
    await request(makeApp(creator)).get(`/${tipId}`).expect(200);
    await request(makeApp(tipper)).get(`/${tipId}`).expect(200);
    expect(await notified(creator)).toHaveLength(1);
    expect(mocks.sendPushToTokens).toHaveBeenCalledTimes(1);
  });

  it('shows the creator the tip in their received summary', async () => {
    const { creator, tipper, sessionId } = await openTip(250_000_000);
    peable.pay(sessionId);
    const app = makeApp(creator);
    const settings = await request(app).post('/settings/sync').expect(200);
    expect(settings.body.received).toMatchObject({ count: 1, fairBaseUnits: 250_000_000 });
    expect(settings.body.received.recent[0]).toMatchObject({
      amountFairBaseUnits: 250_000_000,
      tipper: { id: tipper },
    });
    expect(await notified(creator)).toHaveLength(1);
  });

  it('delivers a lost notification when the settled tip is seen again', async () => {
    const { creator, tipId, sessionId } = await openTip();
    peable.pay(sessionId);
    await db
      .update(tips)
      .set({ status: 'settled', settledAt: new Date() })
      .where(eq(tips.id, tipId));
    expect(await notified(creator)).toHaveLength(0);
    const [row] = await db.select().from(tips).where(eq(tips.id, tipId));
    const service = makeService();
    await service.reconcileTip(row);
    await service.reconcileTip(row);
    expect(await notified(creator)).toHaveLength(1);
  });

  it('does not move the notice, or ring again, when a settled tip is seen again', async () => {
    const { creator, tipId, sessionId } = await openTip();
    peable.pay(sessionId);
    const service = makeService();
    await service.handleSessionEvent(sessionId);
    const [first] = await notified(creator);
    await db
      .update(notifications)
      .set({ read: true, createdAt: new Date('2027-01-01T00:00:00Z') })
      .where(eq(notifications.id, first.id));

    await service.handleSessionEvent(sessionId);
    await service.reconcileTip((await db.select().from(tips).where(eq(tips.id, tipId)))[0]);

    const [after] = await notified(creator);
    expect(after).toMatchObject({ id: first.id, read: true });
    expect(after.createdAt.toISOString()).toBe('2027-01-01T00:00:00.000Z');
    expect(mocks.sendPushToTokens).toHaveBeenCalledTimes(1);
  });

  it('fails an underpaid tip, and the creator hears nothing', async () => {
    const { creator, tipper, tipId, sessionId } = await openTip();
    peable.underpay(sessionId);
    const read = await request(makeApp(tipper)).get(`/${tipId}`).expect(200);
    expect(read.body).toMatchObject({ status: 'failed', settledAt: null });
    expect(await notified(creator)).toHaveLength(0);
  });

  it('expires a tip whose checkout ran out, and allows a fresh one', async () => {
    const { creator, tipper, tipId, sessionId } = await openTip();
    peable.expire(sessionId);
    const read = await request(makeApp(tipper)).get(`/${tipId}`).expect(200);
    expect(read.body).toMatchObject({ status: 'expired' });
    const again = await request(makeApp(tipper)).post('/').send(tipBody(creator)).expect(201);
    expect(again.body.tip.id).not.toBe(tipId);
    expect(await notified(creator)).toHaveLength(0);
  });

  it('never settles on a session that is not this tip’s order', async () => {
    const tamper = async (change: (session: Record<string, unknown>) => void) => {
      const { creator, tipper, tipId, sessionId } = await openTip();
      peable.pay(sessionId);
      change(peable.sessions.get(sessionId) as unknown as Record<string, unknown>);
      const read = await request(makeApp(tipper)).get(`/${tipId}`).expect(200);
      expect(read.body.status).toBe('pending');
      expect(await notified(creator)).toHaveLength(0);
    };
    await tamper((session) => {
      session.amount_total = '100000000';
    });
    await tamper((session) => {
      session.currency = 'EUR';
    });
    await tamper((session) => {
      session.connected_account = 'ca_someoneelse';
    });
    await tamper((session) => {
      session.payment_method_types = ['card', 'faircoin'];
    });
    await tamper((session) => {
      session.livemode = true;
    });
    await tamper((session) => {
      session.client_reference_id = 'mention-tip:another';
    });
  });

  it('never settles a paid session whose payment is not a matching succeeded FairCoin payment', async () => {
    const tamper = async (change: (payment: Record<string, unknown>) => void) => {
      const { creator, tipper, tipId, sessionId } = await openTip();
      peable.pay(sessionId);
      const session = peable.sessions.get(sessionId) as unknown as {
        payment_intent: Record<string, unknown>;
      };
      change(session.payment_intent);
      const read = await request(makeApp(tipper)).get(`/${tipId}`).expect(200);
      expect(read.body.status).toBe('pending');
      expect(await notified(creator)).toHaveLength(0);
    };
    await tamper((payment) => {
      payment.status = 'processing';
    });
    await tamper((payment) => {
      payment.application_fee_amount = '100';
    });
    await tamper((payment) => {
      payment.amount = '1';
    });
    await tamper((payment) => {
      payment.rail = 'card';
    });
  });

  it('shows a tip only to the two people it is between', async () => {
    const { creator, tipper, tipId } = await openTip();
    await request(makeApp(creator)).get(`/${tipId}`).expect(200);
    await request(makeApp(tipper)).get(`/${tipId}`).expect(200);
    await request(makeApp(account('stranger')))
      .get(`/${tipId}`)
      .expect(404);
    await request(makeApp(tipper)).get('/missing-tip').expect(404);
  });
});

describe("Peable's events", () => {
  async function openTipFor(creator: string) {
    const res = await request(makeApp(account('tipper')))
      .post('/')
      .send(tipBody(creator))
      .expect(201);
    const [row] = await db.select().from(tips).where(eq(tips.id, res.body.tip.id));
    return row;
  }

  it('activates a creator when Peable says the account changed, reading the account rather than the event', async () => {
    const creator = account('creator');
    await request(makeApp(creator)).post('/settings/link').expect(200);
    const [row] = await db
      .select()
      .from(creatorTipAccounts)
      .where(eq(creatorTipAccounts.oxyUserId, creator));
    const service = makeService();

    await service.handleAccountEvent(row.peableAccountId);
    expect((await service.readSettings(creator)).status).toBe('pending');

    peable.confirm(row.peableAccountId);
    await service.handleAccountEvent(row.peableAccountId);
    expect(await service.readSettings(creator)).toMatchObject({
      status: 'active',
      receiving: true,
    });
    // A second delivery changes nothing.
    await service.handleAccountEvent(row.peableAccountId);
    expect((await service.readSettings(creator)).status).toBe('active');
  });

  it('settles and notifies once however many times settlement events arrive', async () => {
    const { creator } = await receivingCreator();
    const tip = await openTipFor(creator);
    const service = makeService();
    peable.pay(tip.peableSessionId as string);

    await Promise.all([
      service.handleSessionEvent(tip.peableSessionId as string),
      service.handleSessionEvent(tip.peableSessionId as string),
    ]);
    await service.handleSessionEvent(tip.peableSessionId as string);

    const [settled] = await db.select().from(tips).where(eq(tips.id, tip.id));
    expect(settled.status).toBe('settled');
    const rows = await db
      .select()
      .from(notifications)
      .where(and(eq(notifications.recipientId, creator), eq(notifications.type, 'tip')));
    expect(rows).toHaveLength(1);
    expect(mocks.sendPushToTokens).toHaveBeenCalledTimes(1);
  });

  it('does nothing for a session that is not a tip, and lets Peable retry a read that failed', async () => {
    const { creator } = await receivingCreator();
    const tip = await openTipFor(creator);
    const service = makeService();
    vi.mocked(peable.gateway.retrieveSession).mockClear();
    await service.handleSessionEvent('cs_not_a_tip');
    await service.handleAccountEvent('ca_not_a_creator');
    expect(peable.gateway.retrieveSession).not.toHaveBeenCalled();

    vi.mocked(peable.gateway.retrieveSession).mockRejectedValueOnce(new Error('down'));
    await expect(service.handleSessionEvent(tip.peableSessionId as string)).rejects.toThrow();
    peable.pay(tip.peableSessionId as string);
    await service.handleSessionEvent(tip.peableSessionId as string);
    const [settled] = await db.select().from(tips).where(eq(tips.id, tip.id));
    expect(settled.status).toBe('settled');
  });

  it('puts the amount on the creator’s notification when the inbox is read', async () => {
    const { creator } = await receivingCreator();
    const tip = await openTipFor(creator);
    const service = makeService();
    peable.pay(tip.peableSessionId as string);
    await service.handleSessionEvent(tip.peableSessionId as string);

    const { tipNoticesFor } = await import('../../services/tips/tipNotices');
    const notices = await tipNoticesFor([{ entityId: tip.id, recipientId: creator }]);
    expect(notices.get(tip.id)).toEqual({ amountFairBaseUnits: 500_000_000, postId: null });
    // Somebody else's tip id shows nothing, and neither does a tip still pending.
    expect((await tipNoticesFor([{ entityId: tip.id, recipientId: 'someone-else' }])).size).toBe(0);
  });
});

describe('GET /tips/creators/:accountId (public)', () => {
  const publicApp = () => {
    const app = express();
    app.use('/', createPublicTipsRouter());
    return app;
  };

  it('says whether a profile shows the Tip action, to anyone', async () => {
    const { creator } = await receivingCreator();
    await request(publicApp()).get(`/${creator}`).expect(200, { tipsEnabled: true });
    await request(publicApp())
      .get(`/${account('nobody')}`)
      .expect(200, { tipsEnabled: false });
  });

  it('follows the creator’s own switch and a wallet they have not confirmed', async () => {
    const pending = account('pending');
    await request(makeApp(pending)).post('/settings/link').expect(200);
    await request(publicApp()).get(`/${pending}`).expect(200, { tipsEnabled: false });

    const { creator } = await receivingCreator('switch');
    await request(makeApp(creator)).patch('/settings').send({ enabled: false }).expect(200);
    await request(publicApp()).get(`/${creator}`).expect(200, { tipsEnabled: false });
    await request(makeApp(creator)).patch('/settings').send({ enabled: true }).expect(200);
    await request(publicApp()).get(`/${creator}`).expect(200, { tipsEnabled: true });
  });

  it('is never cached, and reveals nothing about the wallet', async () => {
    const { creator } = await receivingCreator();
    const res = await request(publicApp()).get(`/${creator}`).expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(Object.keys(res.body)).toEqual(['tipsEnabled']);
  });
});
