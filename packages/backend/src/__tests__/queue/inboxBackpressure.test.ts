import crypto from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { signRequest, type HttpSignatureSigner } from '@oxy.so/federation';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A signed delivery to a full inbox queue, through the engine router as
 * `engine.routes.ts` wires it and the real producer: the origin is told to
 * deliver again, and nothing is processed in this process instead.
 */

const mocks = vi.hoisted(() => ({
  fetchPublicKey: vi.fn(),
  processInboxActivity: vi.fn(),
  pending: 0,
  add: vi.fn(),
  getJob: vi.fn(),
  mode: 'enforce' as 'off' | 'shadow' | 'enforce',
}));

vi.mock('../../queue/admissionMode', () => ({ queueAdmissionMode: () => mocks.mode }));

vi.mock('express-rate-limit', () => ({
  default: () => (_req: unknown, _res: unknown, next: () => void) => next(),
}));
vi.mock('../../middleware/rateLimitStore', () => ({ RedisStore: class {} }));
vi.mock('../../queue/queues', () => ({
  getInboxQueue: () => ({
    name: 'federation-inbox',
    add: mocks.add,
    getJob: mocks.getJob,
    getJobCountByTypes: async () => mocks.pending,
    toKey: (key: string) => `bull:federation-inbox:${key}`,
  }),
}));
vi.mock('../../connectors/activitypub/actor.service', () => ({
  actorService: { fetchPublicKey: (...args: unknown[]) => mocks.fetchPublicKey(...args) },
}));
vi.mock('../../connectors/activitypub/inbox.service', () => ({
  inboxProcessingService: { processInboxActivity: mocks.processInboxActivity },
}));

import { actorRouter } from '../../connectors/activitypub/routes/engine.routes';
import { INBOX_RETRY_AFTER_SECONDS, QUEUE_CAPACITY } from '../../queue/constants';
import { enqueueInboxDelivery } from '../../queue/inboxBackpressure';

const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const PUBLIC_PEM = publicKey.export({ type: 'spki', format: 'pem' }).toString();
const ACTOR = 'https://remote.example/users/bob';

const sign: HttpSignatureSigner = async (_keyId, signingString) =>
  crypto.createSign('sha256').update(signingString).sign(privateKey, 'base64');

const app = express();
app.use(
  express.json({
    type: () => true,
    limit: '8mb',
    verify: (req: express.Request & { rawBody?: string }, _res, buffer) => {
      req.rawBody = buffer.toString('utf8');
    },
  }),
);
app.use('/ap', actorRouter);

async function deliver(extra: Record<string, unknown> = {}) {
  const body = JSON.stringify({
    id: 'https://remote.example/activities/1',
    type: 'Like',
    actor: ACTOR,
    object: 'https://mention.earth/ap/users/alice/posts/1',
    ...extra,
  });
  const headers = await signRequest(
    sign,
    `${ACTOR}#main-key`,
    'POST',
    'https://mention.earth/ap/inbox',
    body,
  );
  return request(app)
    .post('/ap/inbox')
    .set({ 'Content-Type': 'application/activity+json', ...headers })
    .send(body);
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.pending = 0;
  mocks.mode = 'enforce';
  mocks.fetchPublicKey.mockResolvedValue({ publicKeyPem: PUBLIC_PEM, actorUri: ACTOR });
  mocks.processInboxActivity.mockResolvedValue(undefined);
});

describe('a delivery to the inbox queue', () => {
  it('is accepted while there is room', async () => {
    const response = await deliver();

    expect(response.status).toBe(202);
    expect(mocks.add).toHaveBeenCalledTimes(1);
  });

  it('is accepted and queued outside enforce, however full the queue is', async () => {
    mocks.pending = QUEUE_CAPACITY['federation-inbox'].maxPending;
    for (const mode of ['shadow', 'off'] as const) {
      mocks.mode = mode;

      expect((await deliver()).status).toBe(202);
    }

    expect(mocks.add).toHaveBeenCalledTimes(2);
    expect(mocks.processInboxActivity).not.toHaveBeenCalled();
  });

  it('is refused for now when the queue is full', async () => {
    mocks.pending = QUEUE_CAPACITY['federation-inbox'].maxPending;

    const response = await deliver();

    expect(response.status).toBe(503);
    expect(response.headers['retry-after']).toBe(String(INBOX_RETRY_AFTER_SECONDS));
    expect(response.body).toEqual({ error: 'Inbox busy, deliver again later' });
    expect(mocks.add).not.toHaveBeenCalled();
    expect(mocks.processInboxActivity).not.toHaveBeenCalled();
  });

  it('does not carry a refusal over to the next delivery', async () => {
    mocks.pending = QUEUE_CAPACITY['federation-inbox'].maxPending;
    await deliver();
    mocks.pending = 0;

    expect((await deliver()).status).toBe(202);
  });

  it('is refused for good when no job may carry it', async () => {
    const max = QUEUE_CAPACITY['federation-inbox'].payload?.maxBytes ?? 0;

    const response = await deliver({ content: 'x'.repeat(max) });

    expect(response.status).toBe(413);
    expect(mocks.processInboxActivity).not.toHaveBeenCalled();
  });

  it('is processed here when the queue fails, as before', async () => {
    mocks.add.mockRejectedValueOnce(new Error('queue down'));

    expect((await deliver()).status).toBe(202);
    await vi.waitFor(() => expect(mocks.processInboxActivity).toHaveBeenCalledTimes(1));
  });

  it('tells a caller outside a request that the queue is full', async () => {
    mocks.pending = QUEUE_CAPACITY['federation-inbox'].maxPending;

    await expect(
      enqueueInboxDelivery({
        activity: { id: 'https://remote.example/activities/2', type: 'Like' },
        verifiedActorUri: ACTOR,
      }),
    ).rejects.toMatchObject({ name: 'QueueFullError' });
  });
});
