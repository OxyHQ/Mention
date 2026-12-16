/**
 * The HTTP faces of the Ethos extras: a first message to a stranger
 * (`POST /allo/chat-requests`), the account's own standing (`GET /ethos/standing`)
 * and the error envelope that carries a refusal's details to the app.
 */

import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EthosStanding } from '../../services/ethos/standing';

const standings = new Map<string, EthosStanding>();
const mocks = vi.hoisted(() => ({
  createChatRequestNotification: vi.fn(async () => true),
  follows: new Set<string>(),
}));
vi.mock('../../services/ethos/standing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/ethos/standing')>();
  return {
    ...actual,
    getEthosStanding: vi.fn(async (id: string) => standings.get(id) ?? actual.openStanding(id)),
  };
});
vi.mock('../../utils/notificationUtils', () => ({
  createChatRequestNotification: mocks.createChatRequestNotification,
}));
vi.mock('../../utils/privacyHelpers', () => ({
  checkFollowAccess: vi.fn(async (viewer: string, target: string) =>
    mocks.follows.has(`${viewer}>${target}`),
  ),
}));

import alloChatRequestsRouter from '../../routes/alloChatRequests';
import ethosStandingRouter from '../../routes/ethosStanding.routes';

function app(viewer: string) {
  const server = express();
  server.use(express.json());
  server.use((req, _res, next) => {
    (req as typeof req & { user: { id: string } }).user = { id: viewer };
    next();
  });
  server.use('/allo', alloChatRequestsRouter);
  server.use('/ethos', ethosStandingRouter);
  return server;
}

const standing = (over: Partial<EthosStanding>): EthosStanding => ({
  userId: 'x',
  scoringEnabled: true,
  balance: 0,
  tier: 'new',
  canPost: true,
  features: { links: true, dmStrangers: true, createCommunity: true },
  appealUrl: null,
  ...over,
});
const lockedDms = standing({
  features: { links: true, dmStrangers: false, createCommunity: true },
  thresholds: {
    links: { current: 0, pending: null },
    dmStrangers: { current: 2, pending: { value: 4, effectiveAt: '2026-12-21T00:00:00.000Z' } },
    createCommunity: { current: 0, pending: null },
  },
});

beforeEach(() => {
  standings.clear();
  mocks.follows.clear();
  mocks.createChatRequestNotification.mockClear();
});

describe('POST /allo/chat-requests — messages to strangers', () => {
  it('refuses a stranger below the threshold, with the code and what is needed', async () => {
    standings.set('low', lockedDms);
    const response = await request(app('low'))
      .post('/allo/chat-requests')
      .send({ recipientId: 'someone' })
      .expect(403);
    expect(response.body.error).toMatchObject({
      code: 'ETHOS_FEATURE_LOCKED',
      details: { feature: 'dmStrangers', requiredEthos: 2 },
    });
    expect(mocks.createChatRequestNotification).not.toHaveBeenCalled();
  });

  it('is not a stranger when either side follows the other', async () => {
    standings.set('low', lockedDms);
    mocks.follows.add('someone>low');
    await request(app('low'))
      .post('/allo/chat-requests')
      .send({ recipientId: 'someone' })
      .expect(204);
    mocks.follows.clear();
    mocks.follows.add('low>friend');
    await request(app('low'))
      .post('/allo/chat-requests')
      .send({ recipientId: 'friend' })
      .expect(204);
  });

  it('is inert while scoring is off, and for an account above the threshold', async () => {
    standings.set('off', { ...lockedDms, scoringEnabled: false });
    await request(app('off'))
      .post('/allo/chat-requests')
      .send({ recipientId: 'someone' })
      .expect(204);
    standings.set('fine', standing({ balance: 7 }));
    await request(app('fine'))
      .post('/allo/chat-requests')
      .send({ recipientId: 'someone' })
      .expect(204);
    await request(app('unknown'))
      .post('/allo/chat-requests')
      .send({ recipientId: 'someone' })
      .expect(204);
  });
});

describe("GET /ethos/standing — the account's own answer", () => {
  it('says nothing is restricted while scoring is off', async () => {
    standings.set('me', { ...lockedDms, scoringEnabled: false, canPost: false });
    const response = await request(app('me')).get('/ethos/standing').expect(200);
    expect(response.body).toMatchObject({ scoringEnabled: false, canPost: true });
    expect(response.body.appealUrl).toBeUndefined();
    expect(response.body.features.every((f: { state: string }) => f.state === 'available')).toBe(
      true,
    );
  });

  it('explains what is locked and when a raised threshold takes effect, without the balance', async () => {
    standings.set('me', lockedDms);
    const response = await request(app('me')).get('/ethos/standing').expect(200);
    expect(response.body.scoringEnabled).toBe(true);
    expect(response.body.balance).toBeUndefined();
    expect(response.body.features).toContainEqual({
      feature: 'dmStrangers',
      state: 'locked',
      requiredEthos: 2,
      pending: { value: 4, effectiveAt: '2026-12-21T00:00:00.000Z' },
    });
  });

  it('offers the appeal for a locked extra too, not only for a closed posting', async () => {
    standings.set('me', { ...lockedDms, appealUrl: 'https://mention.org/moderation/appeals' });
    const locked = await request(app('me')).get('/ethos/standing').expect(200);
    expect(locked.body).toMatchObject({
      canPost: true,
      appealUrl: 'https://mention.org/moderation/appeals',
    });
  });

  it('offers no appeal when nothing is restricted, or an extra is only about to end', async () => {
    standings.set('open', standing({ appealUrl: 'https://mention.org/moderation/appeals' }));
    expect((await request(app('open')).get('/ethos/standing').expect(200)).body.appealUrl).toBe(
      undefined,
    );
    standings.set(
      'ending',
      standing({
        balance: 1,
        thresholds: {
          links: { current: 0, pending: { value: 5, effectiveAt: '2026-12-21T00:00:00.000Z' } },
          dmStrangers: { current: 0, pending: null },
          createCommunity: { current: 0, pending: null },
        },
        appealUrl: 'https://mention.org/moderation/appeals',
      }),
    );
    const ending = await request(app('ending')).get('/ethos/standing').expect(200);
    expect(ending.body.features).toContainEqual(expect.objectContaining({ state: 'ending' }));
    expect(ending.body.appealUrl).toBe(undefined);
  });

  it('links a negative account to the appeal', async () => {
    standings.set(
      'me',
      standing({
        balance: -2,
        tier: 'negative',
        canPost: false,
        appealUrl: 'https://mention.org/moderation/appeal/stmt-1',
      }),
    );
    const response = await request(app('me')).get('/ethos/standing').expect(200);
    expect(response.body).toMatchObject({
      canPost: false,
      appealUrl: 'https://mention.org/moderation/appeal/stmt-1',
    });
  });

  it('names no appeal for a negative account Oxy names no decision for', async () => {
    standings.set('me', standing({ balance: -2, tier: 'negative', canPost: false }));
    const response = await request(app('me')).get('/ethos/standing').expect(200);
    expect(response.body.canPost).toBe(false);
    expect(response.body).not.toHaveProperty('appealUrl');
  });
});
