import { and, eq, inArray } from 'drizzle-orm';
import express from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { HydratedPost } from '@mention/shared-types';

vi.mock('../../services/posts/access/postReadAccess', () => ({
  canRequestReadPost: vi.fn(async () => true),
}));
vi.mock('../../utils/privacyHelpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/privacyHelpers')>()),
  getBlockedUserIds: vi.fn(async () => []),
}));
vi.mock('../../utils/oxyHelpers', async (importOriginal) => {
  const { adultSafetyFixture } = await import('../helpers/adultSafety');
  const safety = adultSafetyFixture();
  return {
    ...(await importOriginal<typeof import('../../utils/oxyHelpers')>()),
    createScopedOxyClient: vi.fn(),
    getServiceOxyClient: () => ({
      users: { lookupMany, getMany: async (ids: string[]) => (await lookupMany(ids)).found },
      assets: { publicUrl: (id: string) => id },
      safety,
    }),
  };
});

vi.mock('../../runtime/oxyClient', () => ({
  getRuntimeOxyClient: () => ({
    users: { get: async (id: string) => ({ id, username: id }) },
    follows: { following: async () => [], followers: async () => [] },
  }),
}));

const { lookupMany } = vi.hoisted(() => ({
  lookupMany: vi.fn(async (ids: string[]) => ({
    found: ids.map((id) => ({ id, username: id, name: { displayName: id } })),
  })),
}));

import { updateUserSettings } from '../../db/userProfile/userSettingsRepository';
import { gatherPromotionWeights } from '../../mtn/feed/engine/sources/promotionSource';
import {
  markRankedPromotions,
  recordPromotionImpressions,
  sealPromotionDelivery,
} from '../../services/monetization/promotion/impressions';
import { getRedisClient } from '../../utils/redis';
import { MtnConfig } from '@mention/shared-types';
import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import {
  applyPayment,
  getPotBalances,
  listDeliverablePots,
  recordBoostImpression,
} from '../../db/promotions/potRepository';
import {
  postBoostAds,
  postBoostContributions,
  postBoostDecisions,
  syraRoomLicenses,
} from '../../db/schema/promotions';
import { reports } from '../../db/schema/moderation';
import { posts } from '../../db/schema/posts';
import { postFilms } from '../../db/schema/films';
import { filmBlock } from '../helpers/filmFixtures';
import { userSettings } from '../../db/schema/userProfile';
import { createPostBoostRouter, transparencyBoostRoutes } from '../../routes/postBoost.routes';
import {
  acceptBoostCheckoutEvent,
  acceptBoostRefundEvent,
  retryBoostWithdrawalRequests,
} from '../../services/monetization/promotion/boostPayments';
import { clearRuntimeSocketServer, setRuntimeSocketServer } from '../../runtime/socketServer';
import { attachPromotionBalances } from '../../services/monetization/promotion/boostPot';
import {
  BoostCheckoutError,
  type BoostCheckoutGateway,
} from '../../services/monetization/promotion/checkoutGateway';
import { listTransparencyBoosts } from '../../services/monetization/promotion/transparency';
import {
  type DisclosedPost,
  discloseBoosts,
} from '../../services/monetization/promotion/disclosure';
import { allowsPaidPromotion } from '../../services/monetization/promotion/eligibility';
import { postHydrationService } from '../../services/posts/PostHydrationService';
import { createOptionalAuth } from '../../middleware/optionalAuth';
import { createPayerAge } from '../../middleware/payerAge';
import { oxyWithSession } from '../helpers/oxySession';
import { clearPostScope, postScope, seedPost } from '../helpers/postFixtures';
import { classifyPostBaseline } from '../../services/posts/PostCreationService';
import { loadPostRecord, storeMachineVariant } from '../../db/posts/postRepository';

const scope = postScope('paid-boost');
const author = scope.user('author');
const payer = scope.user('payer');
const viewer = scope.user('viewer');

const gateway: BoostCheckoutGateway = {
  readReview: vi.fn(async () => ({
    termsVersion: 'test-terms',
    currency: 'EUR',
    minAmountMinorUnits: 500,
    maxAmountMinorUnits: 50_000,
  })),
  start: vi.fn(async (accountId, input) => ({
    state: 'pending',
    operationKey: input.idempotencyKey,
    intentId: `test-${input.idempotencyKey}`,
    checkout: {
      clientSecret: 'cs_test_secret_fixture',
      checkoutAmountMinorUnits: input.review.amountMinorUnits,
      currency: input.currency,
      livemode: false,
    },
    accountId,
    postId: input.postId,
    amount: input.amount,
    currency: input.currency,
  })),
  read: vi.fn(async () => {
    throw new Error('test gateway has no network');
  }),
  withdraw: vi.fn(async (_account, input) => ({
    ...input,
    refundAmountMinorUnits: Math.floor((input.undeliveredAmountMicros + 5_000) / 10_000),
    currency: 'EUR',
    state: 'pending',
  })),
};
const unavailableGateway: BoostCheckoutGateway = {
  ...gateway,
  async readReview() {
    throw new BoostCheckoutError();
  },
};
const anonymousCheckout = { currency: 'EUR', amount: 5, immediateStartAcknowledged: true };
const checkout = { ...anonymousCheckout, political: false, termsVersion: 'test-terms' };

function client(
  account = payer,
  ageBand: 'adult' | 'teen' | 'under13' | 'unknown' = 'adult',
  payments: BoostCheckoutGateway = unavailableGateway,
  personalSession = true,
) {
  const app = express();
  app.use(express.json(), (req, _res, next) => {
    Object.assign(req, {
      user: { id: account, ...(ageBand === 'unknown' ? {} : { ageBand }) },
      ...(personalSession
        ? { accessToken: 'fixture-session' }
        : { mcp: { activeUserId: account } }),
    });
    next();
  });
  // `req.user` above already carries the band; "the buyer's age, from Oxy" below loads it for real.
  app.use(
    '/posts',
    createPostBoostRouter(payments, (_req, _res, next) => next()),
  );
  app.use('/transparency', transparencyBoostRoutes);
  return request(app);
}

async function startPaidContribution(postId: string) {
  const response = await client(payer, 'adult', gateway)
    .post(`/posts/${postId}/boost/contributions`)
    .send(checkout);
  expect(response.status, JSON.stringify(response.body)).toBe(201);
  expect(response.body.checkout).toMatchObject({
    clientSecret: 'cs_test_secret_fixture',
    checkoutAmountMinorUnits: 500,
  });
  const id = response.body.contribution.id as string;
  const [contribution] = await getDb()
    .select()
    .from(postBoostContributions)
    .where(eq(postBoostContributions.id, id));
  if (!contribution.operationKey) throw new Error('Pending checkout did not save its key');
  expect(contribution.consentAt).toBeInstanceOf(Date);
  expect(contribution.immediateStartAcknowledged).toBe(true);
  expect(contribution.termsVersion).toBe('test-terms');
  const now = Date.now();
  const confirmation = {
    state: 'fulfilled',
    intentId: `test-${contribution.checkoutKey}`,
    operationKey: contribution.operationKey,
    accountId: payer,
    postId,
    amount: 5,
    currency: 'EUR',
    paidAt: new Date(now).toISOString(),
    withdrawalDeadline: new Date(now + 14 * 86_400_000).toISOString(),
  } as const;
  expect(await applyPayment(id, { ...confirmation, accountId: viewer })).toBe(false);
  expect(await applyPayment(id, confirmation)).toBe(true);
  expect(await applyPayment(id, confirmation)).toBe(false);
  return id;
}

beforeAll(async () => {
  await connectPostgres();
});
afterAll(async () => {
  const db = getDb();
  await Promise.all([
    db.delete(postBoostAds).where(eq(postBoostAds.payerOxyUserId, payer)),
    db.delete(postBoostContributions).where(eq(postBoostContributions.contributorOxyUserId, payer)),
    db
      .delete(postBoostDecisions)
      .where(inArray(postBoostDecisions.requesterOxyUserId, [payer, viewer])),
    db.delete(reports).where(eq(reports.reporter, viewer)),
    db.delete(userSettings).where(eq(userSettings.oxyUserId, author)),
  ]);
  await getDb().delete(userSettings).where(eq(userSettings.oxyUserId, viewer));
  await clearPostScope(scope);
  await closePostgres();
});

describe('Paid Boost', () => {
  it('publishes the disclosure repository without a switch to turn Boost off', async () => {
    expect(MtnConfig.promotion).not.toHaveProperty('enabled');
    expect((await client().get('/transparency/boosts')).status).toBe(200);
  });

  it('requires explicit consent and rejects political content, minors, and unknown age', async () => {
    const post = await seedPost(scope, { postClassification: { status: 'baseline' } });
    const purchase = `/posts/${post.id}/boost/contributions`;
    const missing = await client().post(purchase).send(anonymousCheckout);
    expect(missing.status).toBe(422);
    expect(missing.body.details).toMatchObject({
      reasons: ['political-declaration-required'],
      decisionId: expect.any(String),
    });
    const noAcknowledgement = await client()
      .post(purchase)
      .send({ ...checkout, immediateStartAcknowledged: false });
    expect(noAcknowledgement.body.code).toBe('immediate-start-acknowledgement-required');
    for (const age of ['teen', 'under13', 'unknown'] as const) {
      expect(allowsPaidPromotion(age === 'unknown' ? undefined : age)).toBe(false);
      const response = await client(payer, age).post(purchase).send(checkout);
      expect(response.status, JSON.stringify(response.body)).toBe(422);
      expect(response.body.details.reasons).toContain('buyer-protected');
    }
    const political = await seedPost(scope, {
      postClassification: { status: 'baseline', topics: ['politics'] },
    });
    const rejected = await client()
      .post(`/posts/${political.id}/boost/contributions`)
      .send(checkout);
    expect(rejected.body.details.reasons).toContain('political-content');
    const unavailable = await client().post(purchase).send(checkout);
    expect(unavailable.status, JSON.stringify(unavailable.body)).toBe(503);
    expect(unavailable.body.code).toBe('payment_unavailable');
  });

  // The defect: every other fixture here puts the band on the request by hand, and the session
  // check in front of these routes never did, so Boost refused every adult.
  describe("the buyer's age, from Oxy", () => {
    async function boostAs(age: Parameters<typeof oxyWithSession>[1]) {
      const post = await seedPost(scope, { postClassification: { status: 'baseline' } });
      const session = await oxyWithSession(payer, age);
      try {
        const app = express();
        app.use(express.json(), createOptionalAuth(session.oxy));
        app.use('/posts', createPostBoostRouter(gateway, createPayerAge(session.oxy)));
        const path = `/posts/${post.id}/boost`;
        const as = { authorization: session.authorization };
        return {
          view: await request(app).get(path).set(as),
          purchase: await request(app).post(`${path}/contributions`).set(as).send(checkout),
          safetyActions: session.safetyActions,
        };
      } finally {
        await session.close();
      }
    }

    it('lets an adult reach the payment', async () => {
      const { view, purchase, safetyActions } = await boostAs({ ageBand: 'adult' });
      expect(view.body).toMatchObject({ eligible: true, ineligibleReasons: [] });
      expect(purchase.status, JSON.stringify(purchase.body)).toBe(201);
      expect(safetyActions).toEqual(['purchases', 'purchases']);
    });

    it.each([{ ageBand: 'teen' }, { ageBand: 'under13' }, {}] as const)(
      'still refuses %o',
      async (age) => {
        const { view, purchase } = await boostAs(age);
        expect(view.body).toMatchObject({
          eligible: false,
          ineligibleReasons: ['buyer-protected'],
        });
        expect(purchase.status).toBe(422);
        expect(purchase.body.details.reasons).toEqual(['buyer-protected']);
      },
    );

    it('still refuses a supervised account before its age is read', async () => {
      const { view, purchase, safetyActions } = await boostAs({
        ageBand: 'adult',
        supervised: true,
      });
      expect([view.status, purchase.status]).toEqual([401, 401]);
      expect(safetyActions).toEqual([]);
    });
  });

  // The defect: every fixture here said `baseline`, and no writer ever did.
  it('takes a post as the create path classifies it up to the payment, also after a translation, and still refuses politics', async () => {
    const written = async (text: string) => {
      const content = { variants: [{ source: 'author' as const, tag: 'en', text }] };
      const baseline = await classifyPostBaseline({ oxyUserId: author, content }, text);
      return seedPost(scope, { content, postClassification: baseline.postClassification });
    };
    const attempt = (id: string) =>
      client().post(`/posts/${id}/boost/contributions`).send(checkout);

    const post = await written('A quiet afternoon repairing the old bicycle in the garden.');
    expect((await attempt(post.id)).body.code).toBe('payment_unavailable');

    await storeMachineVariant(
      post.id,
      { source: 'machine', tag: 'es', text: 'Una tarde tranquila arreglando la bicicleta.' },
      { force: false, sourceMatches: () => true },
    );
    expect((await loadPostRecord(post.id))?.postClassification.status).toBe('baseline');
    expect((await attempt(post.id)).body.code).toBe('payment_unavailable');

    const political = await written(
      'Vote for our candidate in the presidential election. #politics',
    );
    expect((await attempt(political.id)).body.details.reasons).toContain('political-content');

    const unjudged = await seedPost(scope);
    expect((await attempt(unjudged.id)).body.details.reasons).toContain('not-classified');
  });

  it('never boosts a film whose license allows no promotion, whatever the client asks, and still takes one that does', async () => {
    const [nc, ncLocked, open] = await Promise.all(
      ['nc-sa-3.0', 'pdm-locked', 'by-4.0'].map(() =>
        seedPost(scope, { postClassification: { status: 'baseline' } }),
      ),
    );
    for (const film of [nc, ncLocked, open]) await startPaidContribution(film.id);
    await getDb()
      .insert(postFilms)
      .values([
        filmBlock(nc.id, 'boost-nc-film', 'CC-BY-NC-SA-3.0', { nonMonetizedLock: true }),
        filmBlock(ncLocked.id, 'boost-locked-film', 'PDM', { nonMonetizedLock: true }),
        filmBlock(open.id, 'boost-open-film', 'CC-BY-4.0'),
      ]);
    for (const film of [nc, ncLocked]) {
      const refused = await client().post(`/posts/${film.id}/boost/contributions`).send(checkout);
      expect(refused.status, JSON.stringify(refused.body)).toBe(422);
      expect(refused.body.code).toBe('film-license');
      expect(refused.body.details.reasons[0]).toBe('film-license');
      const status = await client().get(`/posts/${film.id}/boost`);
      expect(status.body).toMatchObject({ eligible: false });
      expect(status.body.ineligibleReasons[0]).toBe('film-license');
    }
    // The rule is in the SQL every ranking, delivery and sweep reads, not only in the purchase route.
    expect([...(await getPotBalances([nc.id, ncLocked.id, open.id])).keys()]).toEqual([open.id]);
    // A film that allows it passes the eligibility rules and reaches the payment gateway (unavailable here).
    const allowed = await client().post(`/posts/${open.id}/boost/contributions`).send(checkout);
    expect(allowed.body.code).toBe('payment_unavailable');
    expect((await client().get(`/posts/${open.id}/boost`)).body).toMatchObject({ eligible: true });
  });

  describe('a post with a live room', () => {
    const allowed = { name: 'CC BY-SA 4.0', url: 'https://station.example/licence' };
    // What Radio Tirso Libertaria states: its link is its own page, so the name is what says NC.
    const noncommercial = { name: 'CC BY-NC-SA 4.0', url: 'https://rtl.sovmadrid.org/' };
    const syra = new Map<string, { licence?: typeof allowed } | null | 'down'>();
    const asked: string[] = [];

    beforeEach(() => {
      asked.length = 0;
      vi.stubGlobal('fetch', async (input: URL) => {
        const id = input.pathname.replace('/api/rooms/', '');
        asked.push(id);
        const radio = syra.get(id);
        if (radio === 'down' || radio === undefined) return new Response(null, { status: 503 });
        return Response.json({ room: { id, title: 'A room', radio } });
      });
    });
    afterEach(async () => {
      vi.unstubAllGlobals();
      await getDb()
        .delete(syraRoomLicenses)
        .where(inArray(syraRoomLicenses.roomId, [...syra.keys()]));
      syra.clear();
    });

    async function postWithRoom(radio: { licence?: typeof allowed } | null | 'down') {
      const roomId = `room-${syra.size}-${Date.now()}`;
      syra.set(roomId, radio);
      const post = await seedPost(scope, {
        postClassification: { status: 'baseline' },
        content: {
          variants: [{ source: 'author', text: 'Listen with me', tag: 'en' }],
          room: { roomId, title: 'A room' },
        },
      });
      return { post, roomId };
    }
    const shown = async (postId: string, roomId: string) => {
      const dto = { id: postId, attachments: { room: { roomId } } } as HydratedPost;
      await discloseBoosts([dto]);
      attachPromotionBalances([dto]);
      return dto;
    };

    it('is never boosted when the licence is noncommercial or cannot be confirmed', async () => {
      for (const radio of [{ licence: noncommercial }, 'down'] as const) {
        const { post, roomId } = await postWithRoom(radio);
        const refused = await client(payer, 'adult', gateway)
          .post(`/posts/${post.id}/boost/contributions`)
          .send(checkout);
        expect(refused.status, JSON.stringify(refused.body)).toBe(422);
        expect(refused.body.code).toBe('room-license');
        const status = await client().get(`/posts/${post.id}/boost`);
        expect(status.body).toMatchObject({ eligible: false, ineligibleReasons: ['room-license'] });
        // No button: the app reads the mark, and an installed one needs an amount to draw it.
        const dto = await shown(post.id, roomId);
        expect(dto.promotionBarred).toBe(true);
        expect(dto.promotionBalance).toBeUndefined();
      }
    });

    it('can be boosted for a room with no radio, or one whose licence allows it', async () => {
      for (const radio of [null, {}, { licence: allowed }]) {
        const { post, roomId } = await postWithRoom(radio);
        expect((await client().get(`/posts/${post.id}/boost`)).body).toMatchObject({
          eligible: true,
        });
        const dto = await shown(post.id, roomId);
        expect(dto.promotionBarred).toBeUndefined();
        expect(dto.promotionBalance).toEqual({ currency: 'EUR', amount: 0 });
      }
    });

    it('stops a Boost already paid for once the station turns noncommercial', async () => {
      const { post, roomId } = await postWithRoom({ licence: allowed });
      const id = await startPaidContribution(post.id);
      const record = await loadPostRecord(post.id);
      if (!record) throw new Error('the post is gone');
      const now = new Date();
      expect(await listDeliverablePots([record], viewer, now)).toMatchObject([{ id }]);

      syra.set(roomId, { licence: noncommercial });
      // Anyone opening the sheet asks Syra again, and the answer is what delivery reads.
      await client().get(`/posts/${post.id}/boost`);
      expect(await listDeliverablePots([record], viewer, now)).toEqual([]);
      expect(await recordBoostImpression({ adId: id, postId: post.id, viewer, now })).toBe(false);
      expect((await getPotBalances([post.id])).size).toBe(0);
      const dto = await shown(post.id, roomId);
      expect(dto).toMatchObject({ promotionBarred: true });
      expect(dto.paidPromotion).toBeUndefined();
      expect(dto.promotionBalance).toBeUndefined();
    });

    it('has no button until Syra has answered, and asks once in the background', async () => {
      const { post, roomId } = await postWithRoom(null);
      expect((await shown(post.id, roomId)).promotionBarred).toBe(true);
      await vi.waitFor(async () =>
        expect((await shown(post.id, roomId)).promotionBarred).toBeUndefined(),
      );
      expect(asked).toEqual([roomId]);
    });
  });

  it('returns the unified Boost terms and admits only the payer’s direct session to checkout', async () => {
    const post = await seedPost(scope, { postClassification: { status: 'baseline' } });
    const direct = client(payer, 'adult', gateway);
    const delegated = client(payer, 'adult', gateway, false);
    const path = `/posts/${post.id}/boost`;
    expect((await direct.get(`${path}/checkout`)).body.termsUrl).toBe(
      'https://oxy.so/transparency/legal/terms/#section-24-heading-6',
    );
    expect((await delegated.get(`${path}/checkout`)).status).toBe(401);
    expect((await delegated.post(`${path}/contributions`).send(checkout)).status).toBe(401);
    expect((await delegated.get('/posts/boost/contributions/withdrawable')).status).toBe(401);
    expect((await delegated.post('/posts/boost/contributions/unknown-id/withdrawal')).status).toBe(
      401,
    );
  });

  it('replays a fully funded request without opening or consuming another checkout', async () => {
    const post = await seedPost(scope, { postClassification: { status: 'baseline' } });
    const path = `/posts/${post.id}/boost/contributions`;
    const request = {
      ...checkout,
      requestId: '0399f1e8-55ea-4c7f-9f62-02b9be0ddc55',
    };
    const paidAt = Date.now();
    vi.mocked(gateway.start).mockImplementationOnce(async (accountId, input) => ({
      state: 'fulfilled',
      operationKey: input.idempotencyKey,
      intentId: `boost-credit:${input.idempotencyKey}`,
      accountId,
      postId: input.postId,
      amount: input.amount,
      currency: input.currency,
      paidAt: new Date(paidAt).toISOString(),
      withdrawalDeadline: new Date(paidAt + 14 * 86_400_000).toISOString(),
    }));
    const first = await client(payer, 'adult', gateway).post(path).send(request);
    expect(first.status).toBe(201);
    expect(first.body.contribution.status).toBe('paid');
    const starts = vi.mocked(gateway.start).mock.calls.length;
    const retry = await client(payer, 'adult', gateway).post(path).send(request);
    expect(retry.status).toBe(201);
    expect(retry.body).toEqual(first.body);
    expect(gateway.start).toHaveBeenCalledTimes(starts);
  });

  it('settles a replayed Peable event once and pushes only to the payer', async () => {
    const post = await seedPost(scope, { postClassification: { status: 'baseline' } });
    vi.mocked(gateway.start).mockRejectedValueOnce(new BoostCheckoutError());
    const response = await client(payer, 'adult', gateway)
      .post(`/posts/${post.id}/boost/contributions`)
      .send(checkout);
    expect(response.status).toBe(503);
    const [contribution] = await getDb()
      .select()
      .from(postBoostContributions)
      .where(eq(postBoostContributions.postId, post.id));
    if (!contribution.checkoutKey) throw new Error('Pending checkout did not save its key');
    expect(contribution.operationKey).toBeNull();
    const now = Date.now();
    vi.mocked(gateway.read).mockResolvedValueOnce({
      state: 'fulfilled',
      intentId: `test-${contribution.checkoutKey}`,
      operationKey: contribution.checkoutKey,
      accountId: payer,
      postId: post.id,
      amount: 5,
      currency: 'EUR',
      paidAt: new Date(now).toISOString(),
      withdrawalDeadline: new Date(now + 14 * 86_400_000).toISOString(),
    });
    const dispatches = vi.mocked(gateway.start).mock.calls.length;
    const emit = vi.fn();
    const to = vi.fn(() => ({ emit }));
    const of = vi.fn(() => ({ to }));
    const socket = { of } as unknown as Parameters<typeof setRuntimeSocketServer>[0];
    setRuntimeSocketServer(socket);
    try {
      await acceptBoostCheckoutEvent(gateway, contribution.checkoutKey, 'cs_test', true);
      await acceptBoostCheckoutEvent(gateway, contribution.checkoutKey, 'cs_test', true);
    } finally {
      clearRuntimeSocketServer(socket);
    }
    expect(gateway.read).toHaveBeenLastCalledWith(payer, contribution.checkoutKey, 'cs_test');
    expect(of).toHaveBeenCalledWith('/notifications');
    expect(to).toHaveBeenCalledWith(`user:${payer}`);
    expect(emit).toHaveBeenCalledExactlyOnceWith('boost:checkout', {
      postId: post.id,
      contributionId: contribution.id,
      status: 'paid',
    });
    expect(gateway.start).toHaveBeenCalledTimes(dispatches);
    const ads = await getDb().select().from(postBoostAds).where(eq(postBoostAds.postId, post.id));
    expect(ads).toMatchObject([{ id: contribution.id, amountMinor: 500, payerOxyUserId: payer }]);
  });

  it('credits a third-party top-up once and counts only eligible non-author views', async () => {
    const post = await seedPost(scope, {
      oxyUserId: author,
      postClassification: { status: 'baseline' },
    });
    const id = await startPaidContribution(post.id);
    const now = new Date();
    expect(await listDeliverablePots([post], author, now)).toEqual([]);
    expect(await listDeliverablePots([post], viewer, now)).toMatchObject([{ id, postId: post.id }]);
    expect(await recordBoostImpression({ adId: id, postId: post.id, viewer: author, now })).toBe(
      false,
    );
    const duplicate = () => recordBoostImpression({ adId: id, postId: post.id, viewer, now });
    expect((await Promise.all([duplicate(), duplicate()])).sort()).toEqual([false, true]);

    const [ad] = await getDb().select().from(postBoostAds).where(eq(postBoostAds.id, id));
    expect(ad).toMatchObject({
      postId: post.id,
      authorOxyUserId: author,
      payerOxyUserId: payer,
      amountMinor: 500,
      currency: 'EUR',
      political: false,
      impressions: 1,
      reach: 1,
      impressionsByDay: { [now.toISOString().slice(0, 10)]: 1 },
    });
    const dto = { id: post.id } as HydratedPost;
    // A reply cannot be boosted and still gets an amount: the sheet says why, the button stays.
    const reply = await seedPost(scope, { isReply: true });
    const replyDto = { id: reply.id } as HydratedPost;
    await discloseBoosts([dto, replyDto]);
    attachPromotionBalances([dto, replyDto]);
    // One impression is spent: what the post received does not fall, what is left does.
    expect(dto.promotionBalance).toEqual({ currency: 'EUR', amount: 5 });
    expect(replyDto.promotionBalance).toEqual({ currency: 'EUR', amount: 0 });
    expect(replyDto.paidPromotion).toBeUndefined();
    const options = await client().get(`/posts/${post.id}/boost?currency=EUR`);
    expect(options.status, JSON.stringify(options.body)).toBe(200);
    expect(options.body.received).toEqual({ currency: 'EUR', amount: 5 });
    expect(options.body.remaining).toEqual({ currency: 'EUR', amount: 4.998 });
    expect(options.body.boosters).toEqual([
      { oxyUserId: payer, handle: payer, displayName: payer, contributedAt: expect.any(String) },
    ]);
    expect(options.body.withdrawableContributions).toMatchObject([{ id }]);
    const published = await client().get('/transparency/boosts');
    expect(published.status).toBe(200);
    expect(published.body.boosts).toContainEqual(
      expect.objectContaining({ adId: id, postId: post.id, payer }),
    );

    const blocked = await client(viewer).post(`/posts/${post.id}/boost/remove`);
    expect(blocked.status).toBe(404);
    expect((await client(author).post(`/posts/${post.id}/boost/remove`)).status).toBe(204);
    expect(await listDeliverablePots([post], viewer, now)).toEqual([]);

    await getDb().delete(posts).where(eq(posts.id, post.id));
    const retained = (await listTransparencyBoosts()).boosts.find((boost) => boost.adId === id);
    expect(retained).toMatchObject({ status: 'removed_by_author', impressions: 1, payer });
    expect(
      (await client().get('/posts/boost/contributions/withdrawable')).body
        .withdrawableContributions,
    ).toContainEqual(expect.objectContaining({ id }));
    const makeReceipt = (
      input: Parameters<BoostCheckoutGateway['withdraw']>[1],
      state: 'manual_review' | 'refunded',
    ) => ({
      ...input,
      currency: 'EUR' as const,
      refundAmountMinorUnits: 500,
      state,
    });
    vi.mocked(gateway.withdraw).mockImplementationOnce(async (_account, input) =>
      makeReceipt(input, 'manual_review'),
    );
    const withdrawal = await client(payer, 'adult', gateway).post(
      `/posts/boost/contributions/${id}/withdrawal`,
    );
    expect(withdrawal.status, JSON.stringify(withdrawal.body)).toBe(202);
    expect(gateway.withdraw).toHaveBeenLastCalledWith(
      payer,
      expect.objectContaining({
        undeliveredAmountMicros: 4_998_000,
        withdrawalId: withdrawal.body.withdrawalId,
      }),
      undefined,
    );
    const request = vi.mocked(gateway.withdraw).mock.lastCall?.[1];
    vi.mocked(gateway.withdraw).mockImplementationOnce(async (_account, input) =>
      makeReceipt(input, 'refunded'),
    );
    await retryBoostWithdrawalRequests(gateway);
    expect(gateway.withdraw).toHaveBeenLastCalledWith(payer, request, undefined);
    await acceptBoostRefundEvent(gateway, withdrawal.body.withdrawalId, 're_test');
    expect(gateway.withdraw).toHaveBeenLastCalledWith(payer, request, 're_test');
    const [refunded] = await getDb().select().from(postBoostAds).where(eq(postBoostAds.id, id));
    expect(refunded.withdrawalState).toBe('refunded');
    // The payer got the unspent part back, so the post received only what was spent.
    const withdrawn: DisclosedPost = { id: post.id };
    await discloseBoosts([withdrawn]);
    expect(withdrawn).toEqual({
      id: post.id,
      promotionBalance: { currency: 'EUR', amount: 0.002 },
    });
  });

  it('honors the viewer preference and requires a paid delivery receipt for impressions', async () => {
    const post = await seedPost(scope, { postClassification: { status: 'baseline' } });
    const adId = await startPaidContribution(post.id);
    const receipts = new Map<string, string>();
    const multi = {
      set: vi.fn((key: string, value: string) => {
        receipts.set(key, value);
      }),
      execAsPipeline: vi.fn(async () => []),
    };
    vi.mocked(getRedisClient).mockReturnValueOnce({ isReady: true } as ReturnType<
      typeof getRedisClient
    >);
    const candidate = { ...post, _discovery: true };
    const context = {
      currentUserId: viewer,
      rendersBoostAmount: true,
      allowsPaidPromotion: true,
      hideBoostedPosts: false,
    };
    // A boost that cannot be labelled gets no paid weight: a client that does not
    // draw the label, a payer Oxy cannot name, or a lookup that fails.
    expect(
      await gatherPromotionWeights([candidate], { ...context, rendersBoostAmount: false }),
    ).toEqual(new Map());
    const ready = { isReady: true } as ReturnType<typeof getRedisClient>;
    vi.mocked(getRedisClient).mockReturnValueOnce(ready);
    lookupMany.mockResolvedValueOnce({ found: [] });
    expect(await gatherPromotionWeights([candidate], context)).toEqual(new Map());
    vi.mocked(getRedisClient).mockReturnValueOnce(ready);
    lookupMany.mockRejectedValueOnce(new Error('Oxy unavailable'));
    expect(await gatherPromotionWeights([candidate], context)).toEqual(new Map());
    vi.mocked(getRedisClient).mockReturnValueOnce(ready);
    const promotions = await gatherPromotionWeights([candidate], context);
    expect(promotions.get(post.id)).toMatchObject({ id: adId, multiplier: 3 });
    expect(
      await gatherPromotionWeights([candidate], { ...context, allowsPaidPromotion: false }),
    ).toEqual(new Map());
    expect(
      await gatherPromotionWeights([candidate], { ...context, hideBoostedPosts: true }),
    ).toEqual(new Map());

    const redis = {
      isReady: true,
      mGet: async (keys: string[]) => keys.map((key) => receipts.get(key) ?? null),
      get: async (key: string) => receipts.get(key) ?? null,
      multi: () => multi,
    } as unknown as ReturnType<typeof getRedisClient>;
    vi.mocked(getRedisClient).mockReturnValueOnce(redis);
    await recordPromotionImpressions(viewer, [post.id], new Date());
    const dto = { id: post.id } as HydratedPost;
    const disclosed = {
      paidPromotion: {
        adId,
        payer: { oxyUserId: payer, handle: payer, displayName: payer },
        isDonation: post.oxyUserId !== payer,
      },
      promotionBalance: { currency: 'EUR', amount: 5 },
    };
    // Disclosed as soon as it is ranked, before and without any receipt, even
    // where it is not the post its slice is billed for.
    const unbilled = { id: post.id } as HydratedPost;
    markRankedPromotions([unbilled], promotions, new Set());
    expect(unbilled).toMatchObject(disclosed);
    markRankedPromotions([dto], promotions, new Set([post.id]));
    expect(dto).toMatchObject(disclosed);
    vi.mocked(getRedisClient).mockReturnValueOnce(redis);
    await sealPromotionDelivery([dto], viewer);
    expect(receipts.size).toBe(1);
    vi.mocked(getRedisClient).mockReturnValueOnce(redis);
    const why = await client(viewer).get(`/posts/${post.id}/promotion/why`);
    expect(why.status, JSON.stringify(why.body)).toBe(200);
    expect(why.body).toMatchObject({
      payer: { handle: payer },
      parameters: { personalTargeting: false, usesSensitiveData: false },
      policyUrl: expect.any(String),
    });

    try {
      const settings = await updateUserSettings(viewer, {
        set: { 'privacy.hideBoostedPosts': true, 'privacy.allowBoostsFromOthers': false },
      });
      expect(settings.privacy.hideBoostedPosts).toBe(true);
      expect(settings.privacy.allowBoostsFromOthers).toBe(false);
      vi.mocked(getRedisClient).mockReturnValueOnce(redis);
      await recordPromotionImpressions(viewer, [post.id], new Date());
      const [ad] = await getDb().select().from(postBoostAds).where(eq(postBoostAds.id, adId));
      expect(ad.impressions).toBe(0);
    } finally {
      await getDb().delete(userSettings).where(eq(userSettings.oxyUserId, viewer));
    }
    vi.mocked(getRedisClient).mockReturnValueOnce(redis);
    await recordPromotionImpressions(viewer, [post.id], new Date());
    const [ad] = await getDb().select().from(postBoostAds).where(eq(postBoostAds.id, adId));
    expect(ad.impressions).toBe(1);
  });

  it('discloses the money behind a funded post to a signed-out reader, by link and from cache', async () => {
    const post = await seedPost(scope, { postClassification: { status: 'baseline' } });
    const read = async () => {
      const [hydrated] = await postHydrationService.hydratePosts([post], {
        safetyRequester: { accessToken: null },
        includeCommunityNotes: false,
        includeLinkMetadata: false,
      });
      return hydrated;
    };
    expect((await read()).paidPromotion).toBeUndefined();

    const adId = await startPaidContribution(post.id);
    const disclosed = {
      paidPromotion: { adId, payer: { handle: payer } },
      promotionBalance: { currency: 'EUR', amount: 5 },
    };
    expect(await read()).toMatchObject(disclosed);

    // A page kept from before is disclosed again as it is served.
    const kept = [{ id: post.id } as HydratedPost];
    await discloseBoosts(kept);
    expect(kept[0]).toMatchObject(disclosed);

    // An unnamed payer keeps the amount.
    lookupMany.mockRejectedValueOnce(new Error('Oxy unavailable'));
    await discloseBoosts(kept);
    expect(kept[0].promotionBalance).toEqual({ currency: 'EUR', amount: 5 });
    expect(kept[0].paidPromotion).toEqual({ adId, isDonation: expect.any(Boolean) });

    await getDb().update(postBoostAds).set({ status: 'paused' }).where(eq(postBoostAds.id, adId));
    await discloseBoosts(kept);
    // Nothing funds the post now, and it still received the money.
    expect(kept[0]).toEqual({
      id: post.id,
      promotionBalance: { currency: 'EUR', amount: 5 },
    });
  });

  it('blocks existing and new boosts after a report, political reclassification, or author opt-out', async () => {
    const post = await seedPost(scope, {
      oxyUserId: author,
      postClassification: { status: 'baseline' },
    });
    const id = await startPaidContribution(post.id);
    const now = new Date();
    await getDb()
      .insert(userSettings)
      .values({ oxyUserId: author, privacyAllowBoostsFromOthers: false });
    try {
      expect(await listDeliverablePots([post], viewer, now)).toEqual([]);
      const response = await client().post(`/posts/${post.id}/boost/contributions`).send(checkout);
      expect(response.body.details.reasons).toContain('others-boost-disabled');
    } finally {
      await getDb().delete(userSettings).where(eq(userSettings.oxyUserId, author));
    }
    await getDb()
      .insert(reports)
      .values({
        reportedType: 'post',
        reportedId: post.id,
        reporter: viewer,
        categories: ['spam'],
      });
    expect(await listDeliverablePots([post], viewer, now)).toEqual([]);
    await getDb()
      .delete(reports)
      .where(and(eq(reports.reportedId, post.id), eq(reports.reporter, viewer)));
    await getDb()
      .update(posts)
      .set({ classificationTopics: ['politics'] })
      .where(eq(posts.id, post.id));
    expect(await listDeliverablePots([post], viewer, now)).toEqual([]);
    expect(await recordBoostImpression({ adId: id, postId: post.id, viewer, now })).toBe(false);
  });
});
