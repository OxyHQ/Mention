import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `POST /webhooks/oxy/account-events` for everything but a deletion: Oxy's
 * `profile.updated` notice and an event type this build has never heard of.
 * (The deletion path, against the real ledger, is `oxyAccountEventsWebhook.test.ts`.)
 *
 * The SDK's verification is mocked (its tests cover the cryptography). What is
 * tested is what the ROUTE does with each verdict: only a VERIFIED profile notice
 * drops cached copies, a verified token it does not know is acknowledged (a
 * non-2xx would be retried and dead-lettered), and a forged one is neither.
 */

const verify = vi.hoisted(() => vi.fn());
const verifyEvent = vi.hoisted(() => vi.fn());
const clientShape = vi.hoisted(() => ({ hasVerifyEvent: true }));
const acceptAccountEvent = vi.hoisted(() => vi.fn(async () => ({ inserted: true })));
const evictCachedUser = vi.hoisted(() => vi.fn(async () => undefined));
const evictOxyIdentityCache = vi.hoisted(() => vi.fn());
const httpInvalidate = vi.hoisted(() => vi.fn(() => 0));

vi.mock('../../utils/oxyHelpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/oxyHelpers')>()),
  getServiceOxyClient: () => ({
    accountEvents: clientShape.hasVerifyEvent ? { verify, verifyEvent } : { verify },
    http: { invalidateCache: httpInvalidate },
  }),
}));
vi.mock('../../runtime/oxyClient', () => ({
  getRuntimeOxyClient: () => ({ http: { invalidateCache: httpInvalidate } }),
}));
vi.mock('../../services/accounts/accountErasure/accountEventIntake', () => ({
  acceptAccountEvent,
}));
vi.mock('../../services/accounts/cachedUserEviction', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/accounts/cachedUserEviction')>()),
  evictCachedUser,
}));
vi.mock('@oxy.so/core/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@oxy.so/core/server')>()),
  evictOxyIdentityCache,
}));

import { createOxyAccountEventsRoutes } from '../../routes/oxyAccountEvents.routes';

const TOKEN = 'eyJhbGciOiJFZERTQSJ9.eyJqdGkiOiJ4In0.c2lnbmF0dXJl';

function refusal(message: string): Error {
  const error = new Error(message);
  error.name = 'OxyAccountEventError';
  return error;
}

const profileUpdated = {
  eventId: 'evt-profile-1',
  type: 'profile.updated' as const,
  userId: 'user-1',
  fields: ['bio', 'links'],
  occurredAt: '2026-12-13T10:00:00.000Z',
  applicationId: 'mention',
  issuedAt: 1_790_000_000,
};

const deleted = {
  eventId: 'evt-deleted-1',
  type: 'account.deleted' as const,
  userId: 'user-2',
  username: 'gone',
  occurredAt: '2026-12-13T10:00:00.000Z',
  retained: false,
  applicationId: 'mention',
  issuedAt: 1_790_000_000,
};

function post(body = TOKEN) {
  const server = express();
  server.use('/webhooks', createOxyAccountEventsRoutes());
  return request(server)
    .post('/webhooks/oxy/account-events')
    .set('Content-Type', 'application/secevent+jwt')
    .send(body);
}

beforeEach(() => {
  vi.clearAllMocks();
  clientShape.hasVerifyEvent = true;
  acceptAccountEvent.mockResolvedValue({ inserted: true });
  evictCachedUser.mockResolvedValue(undefined);
});

describe('POST /webhooks/oxy/account-events: profile.updated', () => {
  it("drops this task's cached copies of the person and answers 202", async () => {
    verifyEvent.mockResolvedValue(profileUpdated);

    const res = await post().expect(202);

    expect(res.body).toEqual({ received: true, eventId: 'evt-profile-1' });
    expect(verifyEvent).toHaveBeenCalledWith(TOKEN);
    expect(evictCachedUser).toHaveBeenCalledWith('user-1', 'oxy-event|evt-profile-1');
    expect(evictOxyIdentityCache).toHaveBeenCalledWith(expect.anything(), 'user-1');
    // A notice is not an erasure: nothing is recorded in the ledger.
    expect(acceptAccountEvent).not.toHaveBeenCalled();
  });

  it('sweeps both process-level Oxy clients, not one', async () => {
    verifyEvent.mockResolvedValue(profileUpdated);
    evictOxyIdentityCache.mockImplementation(
      (http: { invalidateCache: (spec: unknown) => number }) =>
        http.invalidateCache({ prefixes: ['x'] }),
    );

    await post().expect(202);

    expect(httpInvalidate).toHaveBeenCalledTimes(2);
  });

  it('answers 500 when the cached copies could not be dropped, so Oxy retries', async () => {
    verifyEvent.mockResolvedValue(profileUpdated);
    evictCachedUser.mockRejectedValue(new Error('redis down'));

    const res = await post().expect(500);

    expect(JSON.stringify(res.body)).not.toContain('redis');
  });

  it('answers 401 and drops nothing when the token does not verify', async () => {
    verifyEvent.mockRejectedValue(refusal('Account event token signature is invalid'));

    await post().expect(401);

    expect(evictCachedUser).not.toHaveBeenCalled();
    expect(evictOxyIdentityCache).not.toHaveBeenCalled();
  });

  it("answers 503 when Oxy's key set could not be reached, so Oxy retries", async () => {
    verifyEvent.mockRejectedValue(new Error('fetch failed'));

    await post().expect(503);

    expect(evictCachedUser).not.toHaveBeenCalled();
  });
});

describe('POST /webhooks/oxy/account-events: unknown event types', () => {
  it('acknowledges a verified token carrying an event this build does not know', async () => {
    verifyEvent.mockRejectedValue(refusal('Account event token carries an unknown event'));

    const res = await post().expect(202);

    expect(res.body).toEqual({ received: true, ignored: true });
    expect(evictCachedUser).not.toHaveBeenCalled();
    expect(acceptAccountEvent).not.toHaveBeenCalled();
  });

  it('does not acknowledge a refusal that is not about the event type', async () => {
    for (const message of [
      'Account event token is addressed to another application',
      'Account event token issuer is not Oxy',
      'Account event token header is not supported',
    ]) {
      verifyEvent.mockRejectedValueOnce(refusal(message));
      await post().expect(401);
    }
  });
});

describe('POST /webhooks/oxy/account-events: deletions still erase', () => {
  it('records a verified deletion through the same endpoint', async () => {
    verifyEvent.mockResolvedValue(deleted);

    const res = await post().expect(202);

    expect(acceptAccountEvent).toHaveBeenCalledWith(deleted, 'webhook');
    expect(res.body).toMatchObject({ received: true, eventId: 'evt-deleted-1', duplicate: false });
    expect(evictCachedUser).not.toHaveBeenCalled();
  });
});

describe('POST /webhooks/oxy/account-events: an @oxy.so/core without verifyEvent', () => {
  beforeEach(() => {
    clientShape.hasVerifyEvent = false;
  });

  it('verifies a deletion with verify, as before', async () => {
    verify.mockResolvedValue(deleted);

    await post().expect(202);

    expect(verify).toHaveBeenCalledWith(TOKEN);
    expect(acceptAccountEvent).toHaveBeenCalledWith(deleted, 'webhook');
  });

  it('acknowledges a profile notice, which its verify refuses as an unknown event, instead of failing it', async () => {
    verify.mockRejectedValue(refusal('Account event token carries an unknown event'));

    const res = await post().expect(202);

    expect(res.body).toEqual({ received: true, ignored: true });
    expect(acceptAccountEvent).not.toHaveBeenCalled();
  });

  it('still refuses a forged token', async () => {
    verify.mockRejectedValue(refusal('Account event token signature is invalid'));

    await post().expect(401);
  });
});
