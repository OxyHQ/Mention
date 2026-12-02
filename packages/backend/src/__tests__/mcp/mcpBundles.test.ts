import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The connector's account routes (`/mcp/bundles/*`). Oxy owns which accounts an
 * MCP connection may act as; these routes read that set off the request's
 * connection and relay switches and link requests to Oxy, carrying the MCP
 * bearer as the SUBJECT of a service-authenticated call.
 */

const mocks = vi.hoisted(() => ({
  getUserById: vi.fn(),
  getProfileByUsername: vi.fn(),
  lookupMany: vi.fn(),
  serviceRequest: vi.fn(),
}));

vi.mock('../../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({
    users: {
      get: mocks.getUserById,
      byUsername: mocks.getProfileByUsername,
      getMany: vi.fn(),
      lookupMany: mocks.lookupMany,
    },
    // The connection routes reach Oxy through the SERVICE credential; the MCP
    // bearer travels as the subject of the call, never as its credential.
    serviceRequest: mocks.serviceRequest,
  }),
}));

import mcpBundlesRoutes from '../../mcp/routes/mcpBundles.routes';
import type { OxyAuthRequestWithMcp } from '../../mcp/middleware/mcpAuth';

const USER_A = 'mcpbun-user-a';
const USER_B = 'mcpbun-user-b';

/** The public profiles Oxy knows, by id, for the bulk read. */
const PROFILES: Record<string, { id: string; username: string; name: { displayName: string } }> = {
  [USER_A]: { id: USER_A, username: 'alice', name: { displayName: 'Alice' } },
  [USER_B]: { id: USER_B, username: 'brand', name: { displayName: 'Brand' } },
};

/** `users.lookupMany` as Oxy answers it: found, and every other id missing. */
function answerFromProfiles(profiles: Record<string, unknown>) {
  return async (ids: string[]) => {
    const unique = Array.from(new Set(ids));
    return {
      found: unique.flatMap((id) => (profiles[id] ? [profiles[id]] : [])),
      missing: unique.filter((id) => !profiles[id]),
      failed: [],
    };
  };
}

function buildApp(userId: string, mcpContext?: OxyAuthRequestWithMcp['mcp']) {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const authReq = req as express.Request & {
      user?: { id: string };
      mcp?: OxyAuthRequestWithMcp['mcp'];
    };
    authReq.user = { id: userId };
    if (mcpContext) {
      authReq.mcp = mcpContext;
    }
    next();
  });
  app.use('/mcp/bundles', mcpBundlesRoutes);
  return app;
}

const centralContext: OxyAuthRequestWithMcp['mcp'] = {
  jti: 'central-jti',
  scope: 'social.accounts.read social.accounts.link social.accounts.switch',
  clientId: 'central-client',
  primaryUserId: 'owner-user',
  activeUserId: USER_A,
};

/** The two accounts the central connection below covers. */
const CONNECTED_ACCOUNTS = [
  { accountId: USER_A, isOrigin: true, linkedAt: '2026-01-01T00:00:00.000Z' },
  { accountId: USER_B, isOrigin: false, linkedAt: '2026-02-01T00:00:00.000Z' },
];

/** A central connection Oxy says covers two accounts, acting as the first. */
const connectedCentralContext: OxyAuthRequestWithMcp['mcp'] = {
  ...centralContext,
  connection: {
    connectionId: 'connection-1',
    originAccountId: USER_A,
    activeAccountId: USER_A,
    accounts: CONNECTED_ACCOUNTS,
  },
};

describe('MCP bundles routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getUserById.mockResolvedValue({
      id: USER_A,
      username: 'alice',
      name: { displayName: 'Alice' },
    });
    mocks.lookupMany.mockImplementation(answerFromProfiles(PROFILES));
  });

  it('refuses a caller that is not an MCP connection', async () => {
    const app = buildApp(USER_A);
    const [accounts, link, active] = await Promise.all([
      request(app).get('/mcp/bundles/accounts'),
      request(app).post('/mcp/bundles/link-token'),
      request(app).post('/mcp/bundles/active').send({ handle: '@brand' }),
    ]);
    expect([accounts.status, link.status, active.status]).toEqual([403, 403, 403]);
    expect(mocks.serviceRequest).not.toHaveBeenCalled();
  });

  it('keeps a central connection isolated to its one bound account', async () => {
    const res = await request(buildApp(USER_A, centralContext)).get('/mcp/bundles/accounts');

    expect(res.status).toBe(200);
    expect(res.body.accounts).toEqual([
      expect.objectContaining({
        oxyUserId: USER_A,
        isPrimary: true,
        isActive: true,
      }),
    ]);
  });

  it('lists every account Oxy says the central connection covers', async () => {
    const res = await request(buildApp(USER_A, connectedCentralContext)).get(
      '/mcp/bundles/accounts',
    );

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      accounts: [
        {
          oxyUserId: USER_A,
          handle: 'alice',
          displayName: 'Alice',
          isPrimary: true,
          isActive: true,
        },
        {
          oxyUserId: USER_B,
          handle: 'brand',
          displayName: 'Brand',
          isPrimary: false,
          isActive: false,
        },
      ],
      activeUserId: USER_A,
      connectionId: 'connection-1',
    });
  });

  it('reads every account of a connection in ONE bulk Oxy call, in Oxy order', async () => {
    // Production connections carry about fifteen accounts: that was fifteen
    // `GET /users/:id` round trips per request.
    const ids = Array.from({ length: 15 }, (_, index) => `mcpbun-member-${index}`);
    const origin = 'mcpbun-member-0';
    const active = 'mcpbun-member-3';
    const profiles = Object.fromEntries(
      ids.map((id, index) => [
        id,
        { id, username: `member${index}`, name: { displayName: `Member ${index}` } },
      ]),
    );
    // Oxy's bulk answer is unordered; the response keeps the connection's order.
    mocks.lookupMany.mockImplementation(async (asked: string[]) => ({
      found: [...asked].reverse().map((id) => profiles[id]),
      missing: [],
      failed: [],
    }));

    const res = await request(
      buildApp(active, {
        ...centralContext,
        activeUserId: active,
        connection: {
          connectionId: 'connection-15',
          originAccountId: origin,
          activeAccountId: active,
          accounts: ids.map((accountId, index) => ({
            accountId,
            isOrigin: index === 0,
            linkedAt: '2026-01-01T00:00:00.000Z',
          })),
        },
      }),
    ).get('/mcp/bundles/accounts');

    expect(res.status).toBe(200);
    // Only the profile: no follower counts or links are computed for it.
    expect(mocks.lookupMany).toHaveBeenCalledTimes(1);
    expect(mocks.lookupMany).toHaveBeenCalledWith(ids, { include: [] });
    expect(mocks.getUserById).not.toHaveBeenCalled();
    expect(res.body.accounts).toEqual(
      ids.map((id, index) => ({
        oxyUserId: id,
        handle: `member${index}`,
        displayName: `Member ${index}`,
        isPrimary: index === 0,
        isActive: index === 3,
      })),
    );
  });

  it('degrades an account Oxy does not return, and resolves a merged one', async () => {
    mocks.lookupMany.mockResolvedValue({
      // USER_B was merged into another account: Oxy answers with the account
      // it now is, as the single read by id does.
      found: [
        PROFILES[USER_A],
        {
          id: 'mcpbun-canonical-b',
          username: 'brand',
          name: { displayName: 'Brand' },
          redirectedUserIds: [USER_B],
        },
      ],
      missing: [USER_B, 'mcpbun-gone'],
      failed: [],
    });

    const res = await request(
      buildApp(USER_A, {
        ...centralContext,
        connection: {
          connectionId: 'connection-1',
          originAccountId: USER_A,
          activeAccountId: USER_A,
          accounts: [
            ...CONNECTED_ACCOUNTS,
            { accountId: 'mcpbun-gone', isOrigin: false, linkedAt: '2026-03-01T00:00:00.000Z' },
          ],
        },
      }),
    ).get('/mcp/bundles/accounts');

    expect(res.status).toBe(200);
    expect(res.body.accounts).toEqual([
      { oxyUserId: USER_A, handle: 'alice', displayName: 'Alice', isPrimary: true, isActive: true },
      {
        oxyUserId: USER_B,
        handle: 'brand',
        displayName: 'Brand',
        isPrimary: false,
        isActive: false,
      },
      {
        oxyUserId: 'mcpbun-gone',
        handle: '',
        displayName: 'Unknown user',
        isPrimary: false,
        isActive: false,
      },
    ]);
  });

  it.each([
    [
      'the bulk read fails',
      () =>
        mocks.lookupMany.mockResolvedValue({
          found: [],
          missing: [],
          failed: [USER_A, USER_B],
          error: new Error('oxy unavailable'),
        }),
    ],
    ['the SDK throws', () => mocks.lookupMany.mockRejectedValue(new Error('oxy unavailable'))],
  ])('lists the accounts as unknown, not a 500, when %s', async (_case, fail) => {
    // A failed single read degraded its account to the placeholder; a failed
    // bulk read degrades every account it covered the same way.
    fail();

    const res = await request(buildApp(USER_A, connectedCentralContext)).get(
      '/mcp/bundles/accounts',
    );

    expect(res.status).toBe(200);
    expect(res.body.accounts).toEqual([
      {
        oxyUserId: USER_A,
        handle: '',
        displayName: 'Unknown user',
        isPrimary: true,
        isActive: true,
      },
      {
        oxyUserId: USER_B,
        handle: '',
        displayName: 'Unknown user',
        isPrimary: false,
        isActive: false,
      },
    ]);
  });

  it('hands back the Oxy link that connects another account', async () => {
    mocks.serviceRequest.mockResolvedValue({
      link_url: 'https://auth.oxy.so/mcp/link?intent=oxy_mli_test',
      expires_in: 900,
      connection_id: 'connection-1',
    });

    const res = await request(buildApp(USER_A, centralContext))
      .post('/mcp/bundles/link-token')
      .set('Authorization', 'Bearer mcp-access-token');

    expect(res.status).toBe(200);
    expect(res.body.linkUrl).toBe('https://auth.oxy.so/mcp/link?intent=oxy_mli_test');
    expect(res.body.expiresInSeconds).toBe(900);
    expect(mocks.serviceRequest).toHaveBeenCalledWith(
      'POST',
      '/auth/mcp/oauth/connections/link-intent',
      { token: 'mcp-access-token' },
    );
  });

  /** Oxy's answer to a switch that activated `activeAccountId`. */
  function switchedTo(activeAccountId: string) {
    return {
      connection: {
        connection_id: 'connection-1',
        origin_account_id: USER_A,
        active_account_id: activeAccountId,
        accounts: [
          { account_id: USER_A, is_origin: true, linked_at: '2026-01-01T00:00:00.000Z' },
          { account_id: USER_B, is_origin: false, linked_at: '2026-02-01T00:00:00.000Z' },
        ],
      },
    };
  }

  it('switches a central connection to another connected account by handle', async () => {
    mocks.getProfileByUsername.mockResolvedValue({
      id: USER_B,
      username: 'brand',
      name: { displayName: 'Brand' },
    });
    mocks.serviceRequest.mockResolvedValue(switchedTo(USER_B));

    const res = await request(buildApp(USER_A, connectedCentralContext))
      .post('/mcp/bundles/active')
      .set('Authorization', 'Bearer mcp-access-token')
      .send({ handle: '@brand' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      message: 'Active account updated',
      activeUserId: USER_B,
      handle: 'brand',
      displayName: 'Brand',
    });
    expect(mocks.serviceRequest).toHaveBeenCalledWith(
      'POST',
      '/auth/mcp/oauth/connections/active',
      { token: 'mcp-access-token', account_id: USER_B },
    );
    // Two Oxy calls, from three: the profile the handle resolved to is the
    // summary, so the activated account is not read a second time by id.
    expect(mocks.getProfileByUsername).toHaveBeenCalledTimes(1);
    expect(mocks.serviceRequest).toHaveBeenCalledTimes(1);
    expect(mocks.getUserById).not.toHaveBeenCalled();
  });

  it('reads the activated account afresh when Oxy activates another than the handle named', async () => {
    mocks.getProfileByUsername.mockResolvedValue({
      id: USER_B,
      username: 'brand',
      name: { displayName: 'Brand' },
    });
    mocks.serviceRequest.mockResolvedValue(switchedTo(USER_A));

    const res = await request(buildApp(USER_A, connectedCentralContext))
      .post('/mcp/bundles/active')
      .set('Authorization', 'Bearer mcp-access-token')
      .send({ handle: '@brand' });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ activeUserId: USER_A, handle: 'alice', displayName: 'Alice' });
    expect(mocks.getUserById).toHaveBeenCalledWith(USER_A, { cache: false });
  });

  it('switches by Oxy id with one read of the activated account', async () => {
    mocks.getUserById.mockResolvedValue({
      id: USER_B,
      username: 'brand',
      name: { displayName: 'Brand' },
    });
    mocks.serviceRequest.mockResolvedValue(switchedTo(USER_B));

    const res = await request(buildApp(USER_A, connectedCentralContext))
      .post('/mcp/bundles/active')
      .set('Authorization', 'Bearer mcp-access-token')
      .send({ oxyUserId: USER_B });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ activeUserId: USER_B, handle: 'brand', displayName: 'Brand' });
    expect(mocks.getProfileByUsername).not.toHaveBeenCalled();
    expect(mocks.getUserById).toHaveBeenCalledTimes(1);
  });

  it('waits on two serial Oxy round trips to switch by handle, not three', async () => {
    // Every Oxy call answers only when the test releases it, so the count is
    // of round trips that had to wait for each other, not of milliseconds.
    const held: (() => void)[] = [];
    const heldAnswer = <T>(value: T) =>
      new Promise<T>((resolve) => held.push(() => resolve(value)));
    mocks.getProfileByUsername.mockImplementation(() =>
      heldAnswer({ id: USER_B, username: 'brand', name: { displayName: 'Brand' } }),
    );
    mocks.serviceRequest.mockImplementation(() => heldAnswer(switchedTo(USER_B)));
    mocks.getUserById.mockImplementation(() =>
      heldAnswer({ id: USER_B, username: 'brand', name: { displayName: 'Brand' } }),
    );

    let done = false;
    const response = request(buildApp(USER_A, connectedCentralContext))
      .post('/mcp/bundles/active')
      .set('Authorization', 'Bearer mcp-access-token')
      .send({ handle: '@brand' })
      .then((res) => {
        done = true;
        return res;
      });
    let stages = 0;
    while (!done) {
      await new Promise((resolve) => setTimeout(resolve, 50));
      if (done || held.length === 0) continue;
      stages += 1;
      for (const release of held.splice(0)) release();
    }

    expect((await response).status).toBe(200);
    expect(stages).toBe(2);
  });

  it("relays Oxy's refusal to act as an account that never approved the connection", async () => {
    mocks.getProfileByUsername.mockResolvedValue({ id: USER_B, username: 'brand' });
    // The SDK normalizes an OAuth refusal into this shape, with
    // `error_description` already promoted to `message`.
    mocks.serviceRequest.mockRejectedValue({
      status: 404,
      code: 'invalid_request',
      message: 'That account is not connected to this MCP connection',
    });

    const res = await request(buildApp(USER_A, connectedCentralContext))
      .post('/mcp/bundles/active')
      .set('Authorization', 'Bearer mcp-access-token')
      .send({ handle: '@brand' });

    expect(res.status).toBe(404);
    expect(res.body.message).toBe('That account is not connected to this MCP connection');
  });

  it('refuses a central connection request that carries no MCP bearer', async () => {
    const res = await request(buildApp(USER_A, centralContext)).post('/mcp/bundles/link-token');

    expect(res.status).toBe(401);
    expect(mocks.serviceRequest).not.toHaveBeenCalled();
  });

  it('GET /mcp/bundles/me never exposes the raw Oxy id when Oxy is down', async () => {
    mocks.getUserById.mockRejectedValueOnce(new Error('oxy unavailable'));

    const res = await request(buildApp(USER_A, centralContext)).get('/mcp/bundles/me');

    expect(res.status).toBe(200);
    expect(res.body.oxyUserId).toBe(USER_A);
    expect(res.body.username).toBe('');
    expect(res.body.handle).toBe('');
    expect(res.body.displayName).toBe('Unknown user');
  });

  it('GET /mcp/bundles/me degrades safely when Oxy returns an identity miss', async () => {
    mocks.getUserById.mockResolvedValueOnce({
      id: USER_A,
      username: USER_A,
      name: { displayName: USER_A },
    });

    const res = await request(buildApp(USER_A, centralContext)).get('/mcp/bundles/me');

    expect(res.status).toBe(200);
    expect(res.body.username).toBe('');
    expect(res.body.handle).toBe('');
    expect(res.body.displayName).toBe('Unknown user');
  });

  it('GET /mcp/bundles/me reports the origin account as primary, a linked one as not', async () => {
    const asOrigin = await request(buildApp(USER_A, connectedCentralContext)).get(
      '/mcp/bundles/me',
    );
    expect(asOrigin.body.isPrimary).toBe(true);

    mocks.getUserById.mockResolvedValue({
      id: USER_B,
      username: 'brand',
      name: { displayName: 'Brand' },
    });
    const asLinked = await request(
      buildApp(USER_B, {
        ...connectedCentralContext!,
        activeUserId: USER_B,
        connection: { ...connectedCentralContext!.connection!, activeAccountId: USER_B },
      }),
    ).get('/mcp/bundles/me');
    expect(asLinked.body.isPrimary).toBe(false);
  });
});
