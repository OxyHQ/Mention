/**
 * Creator tips against real rows: the creator's setting, tip checkout, settlement and the creator's notice.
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
import { TipError } from '../../services/tips/tipError';
import { clearPostScope, postScope, seedPost } from '../helpers/postFixtures';

const mocks = vi.hoisted(() => ({
  getUsersByIds: vi.fn(),
  getUserById: vi.fn(),
  sendPushToTokens: vi.fn(),
  formatPushForNotification: vi.fn(),
  blockedEitherWay: vi.fn(),
  canRequestReadPost: vi.fn(),
  wallet: vi.fn(),
  remote: vi.fn(),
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

vi.mock('../../services/tips/tipWallet', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/tips/tipWallet')>()),
  walletStateOf: async (...args: unknown[]) => (await mocks.wallet(...args)).state,
  walletOf: (...args: unknown[]) => mocks.wallet(...args),
}));

import { closePostgres, connectPostgres, type Database } from '../../db/postgres';
import { notifications } from '../../db/schema/discovery';
import { tips } from '../../db/schema/tips';
import { userSettings } from '../../db/schema/userProfile';
import { createPublicTipsRouter, createTipsRouter } from '../../routes/tips.routes';
import { resetTipEligibility } from '../../services/tips/tipEligibility';
import { resetTipWalletCache } from '../../services/tips/tipWallet';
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
    isRemote: (id) => mocks.remote(id),
    wallet: (id) => mocks.wallet(id),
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

/** A native creator with a wallet. Nothing to link or confirm: Peable's account for them is opened by the first tip. */
async function receivingCreator(label = 'creator') {
  const creator = account(label);
  return { creator, peableAccountId: `ca_${creator.replace(/\W/g, '')}` };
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
  resetTipWalletCache();
  mocks.getUsersByIds.mockImplementation(async (ids: string[]) => ids.map(oxyUser));
  mocks.getUserById.mockImplementation(async (id: string) => oxyUser(id));
  mocks.formatPushForNotification.mockResolvedValue({ title: 't', body: 'b', data: {} });
  mocks.blockedEitherWay.mockResolvedValue(new Set());
  mocks.canRequestReadPost.mockResolvedValue(true);
  mocks.wallet.mockResolvedValue({ state: 'ready', source: 'identity' });
  mocks.remote.mockResolvedValue(false);
});

afterEach(async () => {
  if (createdUserIds.length > 0) {
    await db.delete(notifications).where(inArray(notifications.recipientId, createdUserIds));
    await db.delete(tips).where(inArray(tips.creatorOxyUserId, createdUserIds));
    await db.delete(userSettings).where(inArray(userSettings.oxyUserId, createdUserIds));
    createdUserIds.length = 0;
  }
  await clearPostScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

describe("a creator's setting", () => {
  it('takes tips by default, with nothing to link, and nothing received', async () => {
    const creator = account('creator');
    const settings = await request(makeApp(creator)).get('/settings').expect(200);
    expect(settings.body).toEqual({
      acceptTips: true,
      wallet: 'ready',
      walletSource: 'identity',
      registeredWalletKey: null,
      registeredWalletKeyKnown: true,
      received: { count: 0, fairBaseUnits: 0, recent: [] },
    });
    // Reading it opens no Peable account: that waits for the first tip.
    expect(peable.gateway.openAccount).not.toHaveBeenCalled();
  });

  it('says whether the creator has a wallet yet, read fresh, and never creates one', async () => {
    const creator = account('creator');
    mocks.wallet.mockResolvedValue({ state: 'missing', source: null });
    const settings = await request(makeApp(creator)).get('/settings').expect(200);
    expect(settings.body).toMatchObject({
      acceptTips: true,
      wallet: 'missing',
      walletSource: null,
    });
    expect(peable.gateway.openAccount).not.toHaveBeenCalled();
  });

  it('switches tips off and on, for a creator who never had a settings row', async () => {
    const creator = account('creator');
    const app = makeApp(creator);
    const off = await request(app).patch('/settings').send({ acceptTips: false }).expect(200);
    expect(off.body).toMatchObject({ acceptTips: false });
    const [row] = await db.select().from(userSettings).where(eq(userSettings.oxyUserId, creator));
    expect(row.tipsAccept).toBe(false);
    const on = await request(app).patch('/settings').send({ acceptTips: true }).expect(200);
    expect(on.body).toMatchObject({ acceptTips: true });
  });

  it('takes only a boolean', async () => {
    const app = makeApp(account('creator'));
    await request(app).patch('/settings').send({ acceptTips: 'yes' }).expect(400);
    await request(app).patch('/settings').send({ acceptTips: true, extra: 1 }).expect(400);
    await request(app).patch('/settings').send({ enabled: true }).expect(400);
  });

  it('is the signed-in person themselves, never a service acting for them', async () => {
    const creator = account('creator');
    await request(makeApp(undefined)).get('/settings').expect(401);
    await request(makeApp(creator, { serviceApp: true }))
      .get('/settings')
      .expect(401);
    await request(makeApp(creator, { serviceApp: true }))
      .patch('/settings')
      .send({ acceptTips: false })
      .expect(401);
  });

  it('has no linking or sync routes any more', async () => {
    const app = makeApp(account('creator'));
    await request(app).post('/settings/link').expect(404);
    await request(app).post('/settings/sync').expect(404);
  });
});

describe('POST /wallet (a wallet the creator’s own device made)', () => {
  const KEY = `02${'ab'.repeat(32)}`;
  const OTHER = `03${'cd'.repeat(32)}`;
  const PROOF = 'ef'.repeat(64);

  it('registers only a public key and its proof, for the signed-in person, and then reads as ready', async () => {
    const creator = account('walletless');
    const res = await request(makeApp(creator))
      .post('/wallet')
      .send({ publicKey: KEY, proof: PROOF })
      .expect(200);
    expect(res.body).toEqual({ registeredWalletKey: KEY });
    expect(peable.gateway.registerWalletKey).toHaveBeenCalledWith(creator, {
      publicKey: KEY,
      proof: PROOF,
    });
  });

  it('never accepts a secret: only a compressed public key and a compact signature', async () => {
    const app = makeApp(account('creator'));
    for (const body of [
      { publicKey: KEY },
      { publicKey: KEY, proof: PROOF, mnemonic: 'word word' },
      { publicKey: KEY, proof: PROOF, privateKey: 'ab'.repeat(32) },
      { publicKey: 'ab'.repeat(32), proof: PROOF },
      { publicKey: KEY, proof: 'short' },
    ]) {
      await request(app).post('/wallet').send(body).expect(422, { code: 'wallet-invalid' });
    }
    expect(peable.gateway.registerWalletKey).not.toHaveBeenCalled();
  });

  it('is the signed-in person themselves, never a service acting for them', async () => {
    await request(makeApp(undefined))
      .post('/wallet')
      .send({ publicKey: KEY, proof: PROOF })
      .expect(401);
    await request(makeApp(account('c'), { serviceApp: true }))
      .post('/wallet')
      .send({ publicKey: KEY, proof: PROOF })
      .expect(401);
  });

  it('does not replace a wallet another device registered: it names its public key to adopt', async () => {
    const creator = account('two-devices');
    const app = makeApp(creator);
    await request(app).post('/wallet').send({ publicKey: KEY, proof: PROOF }).expect(200);
    await request(app)
      .post('/wallet')
      .send({ publicKey: OTHER, proof: PROOF })
      .expect(409, { code: 'wallet-exists', registeredWalletKey: KEY });
    // The same key again is the same answer.
    await request(app).post('/wallet').send({ publicKey: KEY, proof: PROOF }).expect(200);
  });

  it('reports the registered public key, and only that, in the creator’s own settings', async () => {
    const creator = account('registered');
    const app = makeApp(creator);
    await request(app).post('/wallet').send({ publicKey: KEY, proof: PROOF }).expect(200);
    mocks.wallet.mockResolvedValue({ state: 'ready', source: 'registered' });
    const settings = await request(app).get('/settings').expect(200);
    expect(settings.body).toMatchObject({
      wallet: 'ready',
      walletSource: 'registered',
      registeredWalletKey: KEY,
    });
  });
});

describe('the registered wallet key in the creator’s settings', () => {
  const KEY = `02${'ab'.repeat(32)}`;
  const PROOF = 'ef'.repeat(64);

  it('is still named after the account gains an Oxy identity key, so the device can recognise its wallet', async () => {
    const creator = account('later-identity');
    const app = makeApp(creator);
    await request(app).post('/wallet').send({ publicKey: KEY, proof: PROOF }).expect(200);
    mocks.wallet.mockResolvedValue({ state: 'ready', source: 'identity' });
    const settings = await request(app).get('/settings').expect(200);
    expect(settings.body).toMatchObject({
      wallet: 'ready',
      walletSource: 'identity',
      registeredWalletKey: KEY,
      registeredWalletKeyKnown: true,
    });
  });

  it('says it could not read the key, rather than that there is none', async () => {
    const creator = account('unreadable');
    const app = makeApp(creator);
    await request(app).post('/wallet').send({ publicKey: KEY, proof: PROOF }).expect(200);
    mocks.wallet.mockResolvedValue({ state: 'ready', source: 'registered' });
    vi.mocked(peable.gateway.registeredWalletKey).mockRejectedValueOnce(
      new TipError(503, 'tips-unavailable'),
    );
    const settings = await request(app).get('/settings').expect(200);
    expect(settings.body).toMatchObject({
      wallet: 'ready',
      registeredWalletKey: null,
      registeredWalletKeyKnown: false,
    });
  });

  it('names no key, but does not say a key is unknown, for an account with no wallet', async () => {
    mocks.wallet.mockResolvedValue({ state: 'missing', source: null });
    const settings = await request(makeApp(account('walletless')))
      .get('/settings')
      .expect(200);
    expect(settings.body).toMatchObject({
      registeredWalletKey: null,
      registeredWalletKeyKnown: true,
    });
  });

  it('answers wallet-exists with a null key when the registered key cannot be read, never a made-up one', async () => {
    const creator = account('exists-unreadable');
    const app = makeApp(creator);
    await request(app).post('/wallet').send({ publicKey: KEY, proof: PROOF }).expect(200);
    vi.mocked(peable.gateway.registeredWalletKey).mockRejectedValueOnce(
      new TipError(503, 'tips-unavailable'),
    );
    await request(app)
      .post('/wallet')
      .send({ publicKey: `03${'cd'.repeat(32)}`, proof: PROOF })
      .expect(409, { code: 'wallet-exists', registeredWalletKey: null });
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

  it('refuses a creator who switched tips off, and a federated account', async () => {
    const tipper = makeApp(account('tipper'));
    const { creator } = await receivingCreator('switched-off');
    await request(makeApp(creator)).patch('/settings').send({ acceptTips: false }).expect(200);
    await request(tipper)
      .post('/')
      .send(tipBody(creator))
      .expect(409, { code: 'creator-not-receiving' });

    const remote = account('remote');
    mocks.remote.mockImplementation(async (id: string) => id === remote);
    await request(tipper)
      .post('/')
      .send(tipBody(remote))
      .expect(409, { code: 'creator-not-receiving' });
    expect(peable.created).toHaveLength(0);
    expect(peable.gateway.openAccount).not.toHaveBeenCalled();
  });

  it('tips a creator who never touched a setting and linked nothing, opening their Peable account on the way', async () => {
    const creator = account('fresh');
    const tipper = account('tipper');
    const res = await request(makeApp(tipper)).post('/').send(tipBody(creator)).expect(201);
    expect(peable.gateway.openAccount).toHaveBeenCalledWith(tipper, creator, 'testnet');
    const [row] = await db.select().from(tips).where(eq(tips.id, res.body.tip.id));
    expect(row.peableAccountId).toBe(`ca_${creator.replace(/\W/g, '')}`);
  });

  it('refuses a creator with no wallet, opens nothing for them and holds nothing', async () => {
    const creator = account('walletless');
    mocks.wallet.mockResolvedValue({ state: 'missing', source: null });
    await request(makeApp(account('tipper')))
      .post('/')
      .send(tipBody(creator))
      .expect(409, { code: 'wallet-missing' });
    expect(peable.gateway.openAccount).not.toHaveBeenCalled();
    expect(peable.created).toHaveLength(0);
    expect(await db.select().from(tips).where(eq(tips.creatorOxyUserId, creator))).toHaveLength(0);
  });

  it('closes a tip Peable refuses for a missing wallet, so the next attempt is a new one', async () => {
    const creator = account('late-wallet');
    const tipper = makeApp(account('tipper'));
    // Oxy's document did not show the wallet's absence yet, but Peable, the authority, refuses the order.
    vi.mocked(peable.gateway.createSession).mockRejectedValueOnce(
      new TipError(409, 'wallet-missing'),
    );
    await request(tipper).post('/').send(tipBody(creator)).expect(409, { code: 'wallet-missing' });
    const [row] = await db.select().from(tips).where(eq(tips.creatorOxyUserId, creator));
    expect(row.status).toBe('failed');
    await request(tipper).post('/').send(tipBody(creator)).expect(201);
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

  it('shows the creator the tip in their received summary, reading a tip still waiting on Peable first', async () => {
    const { creator, tipper, sessionId } = await openTip(250_000_000);
    peable.pay(sessionId);
    const app = makeApp(creator);
    const settings = await request(app).get('/settings').expect(200);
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

  it('says whether a profile shows the Tip action, to anyone: takes tips and has a wallet', async () => {
    // Nobody linked or opted in anything: a native account with a wallet shows it.
    const { creator } = await receivingCreator();
    await request(publicApp()).get(`/${creator}`).expect(200, { tipsEnabled: true });
    await request(publicApp())
      .get(`/${account('nobody')}`)
      .expect(200, { tipsEnabled: true });
  });

  it('is hidden for a creator with no wallet yet, and shows once they have created it', async () => {
    const creator = account('walletless');
    mocks.wallet.mockResolvedValue({ state: 'missing', source: null });
    await request(publicApp()).get(`/${creator}`).expect(200, { tipsEnabled: false });
    mocks.wallet.mockResolvedValue({ state: 'ready', source: 'identity' });
    await request(publicApp()).get(`/${creator}`).expect(200, { tipsEnabled: true });
    // An account Oxy could not be asked about shows nothing, and nothing breaks.
    mocks.wallet.mockResolvedValue({ state: 'unknown', source: null });
    await request(publicApp()).get(`/${creator}`).expect(200, { tipsEnabled: false });
  });

  it('follows the creator’s own switch, and never shows a federated account', async () => {
    const { creator } = await receivingCreator('switch');
    await request(makeApp(creator)).patch('/settings').send({ acceptTips: false }).expect(200);
    await request(publicApp()).get(`/${creator}`).expect(200, { tipsEnabled: false });
    await request(makeApp(creator)).patch('/settings').send({ acceptTips: true }).expect(200);
    await request(publicApp()).get(`/${creator}`).expect(200, { tipsEnabled: true });

    const remote = account('remote');
    const remoteApp = express();
    remoteApp.use(
      '/',
      createPublicTipsRouter(async (id) => id === remote),
    );
    await request(remoteApp).get(`/${remote}`).expect(200, { tipsEnabled: false });
  });

  it('is never cached, and reveals nothing about the wallet', async () => {
    const { creator } = await receivingCreator();
    const res = await request(publicApp()).get(`/${creator}`).expect(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(Object.keys(res.body)).toEqual(['tipsEnabled']);
  });
});
