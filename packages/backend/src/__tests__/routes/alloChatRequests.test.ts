import { lookupManyOf } from '../helpers/oxyLookup';
/**
 * `POST /allo/chat-requests` against real rows: the `chat_request` notification a reader's client
 * asks for after queueing an Allo message for someone with no chat device yet.
 *
 * The writer is the REAL one (`createChatRequestNotification`), so what is asserted is the row the
 * recipient's inbox reads and the pushes counted beside it: at most one per sender → recipient
 * while the earlier one is unread or younger than a day, nothing across a block or to oneself, and
 * a 204 in every one of those cases so the answer says nothing about the recipient.
 */

import express from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';

const mocks = vi.hoisted(() => ({
  getUsersByIds: vi.fn(),
  notificationAccessBatch: vi.fn(),
  sendPushToTokens: vi.fn(),
  formatPushForNotification: vi.fn(),
  /** Actors Oxy refuses to let notify anyone (a block either way). */
  refusedActors: new Set<string>(),
}));

vi.mock('../../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({
    users: {
      getMany: mocks.getUsersByIds,
      lookupMany: lookupManyOf((ids: string[]) => mocks.getUsersByIds(ids)),
    },
    safety: { notificationAccessBatch: mocks.notificationAccessBatch },
  }),
}));

vi.mock('../../utils/push', () => ({
  loadPushTargets: vi.fn(
    async (ids: readonly string[]) => new Map(ids.map((id) => [id, ['token']])),
  ),
  sendPushToTokens: mocks.sendPushToTokens,
  formatPushForNotification: mocks.formatPushForNotification,
}));

vi.mock('../../runtime/socketServer', () => ({
  getRuntimeSocketServer: () => undefined,
}));

import { closePostgres, connectPostgres, type Database } from '../../db/postgres';
import { notifications } from '../../db/schema/discovery';
import alloChatRequestsRouter from '../../routes/alloChatRequests';
import { CHAT_REQUEST_QUIET_SECONDS } from '../../utils/notificationUtils';

let db: Database;
const createdUserIds: string[] = [];

function userId(label: string): string {
  const id = `oxy-${label}-${randomUUID()}`;
  createdUserIds.push(id);
  return id;
}

function makeApp(viewer: string | undefined) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    if (viewer) (req as typeof req & { user: { id: string } }).user = { id: viewer };
    next();
  });
  app.use('/allo', alloChatRequestsRouter);
  return app;
}

function rowsFor(recipient: string) {
  return db.select().from(notifications).where(eq(notifications.recipientId, recipient));
}

/** Age the pair's row as though it was written `seconds` ago, read or not. */
async function age(recipient: string, seconds: number, read: boolean) {
  await db
    .update(notifications)
    .set({ createdAt: new Date(Date.now() - seconds * 1000), read })
    .where(eq(notifications.recipientId, recipient));
}

beforeAll(async () => {
  db = await connectPostgres();
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.refusedActors.clear();
  mocks.notificationAccessBatch.mockImplementation(
    async (input: { items: { resourceId: string; actorAccountId: string }[] }) => ({
      items: input.items.map((item) => ({
        resourceId: item.resourceId,
        decision: mocks.refusedActors.has(item.actorAccountId)
          ? { allowed: false, reason: 'blocked', policyVersion: '2' }
          : { allowed: true, reason: 'allowed', policyVersion: '2' },
      })),
    }),
  );
  mocks.getUsersByIds.mockImplementation(async (ids: string[]) =>
    ids.map((id) => ({ id, username: 'sender', name: { displayName: 'Sender' } })),
  );
  mocks.formatPushForNotification.mockResolvedValue({ title: 't', body: 'b', data: {} });
  mocks.sendPushToTokens.mockResolvedValue(undefined);
});

afterEach(async () => {
  if (createdUserIds.length > 0) {
    await db.delete(notifications).where(inArray(notifications.recipientId, createdUserIds));
    createdUserIds.length = 0;
  }
});

afterAll(async () => {
  await closePostgres();
});

describe('POST /allo/chat-requests', () => {
  it('writes one content-free chat_request from the sender and pushes it', async () => {
    const sender = userId('sender');
    const recipient = userId('recipient');

    await request(makeApp(sender))
      .post('/allo/chat-requests')
      .send({ recipientId: recipient })
      .expect(204);

    const rows = await rowsFor(recipient);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorId: sender,
      type: 'chat_request',
      entityId: sender,
      entityType: 'profile',
      read: false,
    });
    expect(mocks.sendPushToTokens).toHaveBeenCalledTimes(1);
  });

  it('tells a pair once while the earlier one is unread, however old', async () => {
    const sender = userId('sender');
    const recipient = userId('recipient');
    const app = makeApp(sender);

    await request(app).post('/allo/chat-requests').send({ recipientId: recipient }).expect(204);
    await request(app).post('/allo/chat-requests').send({ recipientId: recipient }).expect(204);
    await age(recipient, CHAT_REQUEST_QUIET_SECONDS * 2, false);
    await request(app).post('/allo/chat-requests').send({ recipientId: recipient }).expect(204);

    expect(await rowsFor(recipient)).toHaveLength(1);
    expect(mocks.sendPushToTokens).toHaveBeenCalledTimes(1);
  });

  it('tells a pair once within a day even when the earlier one was read', async () => {
    const sender = userId('sender');
    const recipient = userId('recipient');
    const app = makeApp(sender);

    await request(app).post('/allo/chat-requests').send({ recipientId: recipient }).expect(204);
    await age(recipient, CHAT_REQUEST_QUIET_SECONDS / 2, true);
    await request(app).post('/allo/chat-requests').send({ recipientId: recipient }).expect(204);

    const rows = await rowsFor(recipient);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.read).toBe(true);
    expect(mocks.sendPushToTokens).toHaveBeenCalledTimes(1);
  });

  it('renews a read one older than a day as a new, unread notification', async () => {
    const sender = userId('sender');
    const recipient = userId('recipient');
    const app = makeApp(sender);

    await request(app).post('/allo/chat-requests').send({ recipientId: recipient }).expect(204);
    await age(recipient, CHAT_REQUEST_QUIET_SECONDS + 60, true);
    await request(app).post('/allo/chat-requests').send({ recipientId: recipient }).expect(204);

    const rows = await rowsFor(recipient);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.read).toBe(false);
    expect(Date.now() - (rows[0]?.createdAt.getTime() ?? 0)).toBeLessThan(60_000);
    expect(mocks.sendPushToTokens).toHaveBeenCalledTimes(2);
  });

  it('keeps each sender to the same recipient apart', async () => {
    const first = userId('first');
    const second = userId('second');
    const recipient = userId('recipient');

    await request(makeApp(first))
      .post('/allo/chat-requests')
      .send({ recipientId: recipient })
      .expect(204);
    await request(makeApp(second))
      .post('/allo/chat-requests')
      .send({ recipientId: recipient })
      .expect(204);

    expect((await rowsFor(recipient)).map((row) => row.actorId).sort()).toEqual(
      [first, second].sort(),
    );
  });

  it('writes nothing across a block, and still answers 204', async () => {
    const sender = userId('sender');
    const recipient = userId('recipient');
    mocks.refusedActors.add(sender);

    await request(makeApp(sender))
      .post('/allo/chat-requests')
      .send({ recipientId: recipient })
      .expect(204);

    expect(await rowsFor(recipient)).toHaveLength(0);
    expect(mocks.sendPushToTokens).not.toHaveBeenCalled();
  });

  it('writes nothing for oneself, and still answers 204', async () => {
    const sender = userId('sender');

    await request(makeApp(sender))
      .post('/allo/chat-requests')
      .send({ recipientId: sender })
      .expect(204);

    expect(await rowsFor(sender)).toHaveLength(0);
    expect(mocks.notificationAccessBatch).not.toHaveBeenCalled();
  });

  it('refuses a signed-out caller and a body without a recipient', async () => {
    const sender = userId('sender');
    await request(makeApp(undefined))
      .post('/allo/chat-requests')
      .send({ recipientId: 'someone' })
      .expect(401);
    for (const body of [{}, { recipientId: '' }, { recipientId: 42 }, { recipientId: ['x'] }]) {
      await request(makeApp(sender)).post('/allo/chat-requests').send(body).expect(400);
    }
    expect(mocks.notificationAccessBatch).not.toHaveBeenCalled();
  });
});
