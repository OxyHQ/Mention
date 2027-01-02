import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `GET|PATCH /profile/app-profile`: the signed-in account's profile as Mention
 * shows it, and its edit. What is under test is what the ROUTE decides: whose
 * profile it is (the verified request's, never a value in it), what it refuses
 * before Oxy sees it, and how Oxy's refusals reach the app.
 */

const read = vi.hoisted(() => vi.fn());
const update = vi.hoisted(() => vi.fn());
const evict = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock('../../services/accounts/oxyAppProfiles', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/accounts/oxyAppProfiles')>()),
  readAppProfile: read,
  updateAppProfile: update,
}));
vi.mock('../../services/accounts/cachedUserEviction', () => ({ evictCachedUser: evict }));

import { AppProfileError } from '../../services/accounts/oxyAppProfiles';
import appProfileRoutes from '../../routes/appProfile.routes';

const PROFILE = {
  userId: 'user-1',
  accountType: 'person',
  profile: { displayName: 'Ada', avatar: null, bio: 'Hi', links: [] },
  source: { displayName: 'app', avatar: 'oxy', bio: 'oxy', links: 'oxy' },
  supports: { displayName: true, avatar: true, bio: true, links: true },
  version: 2,
};

type Identity = Partial<Pick<Request, 'user'>> & {
  mcp?: { activeUserId: string; requesterAccountId?: string };
  oxyActor?: { effectiveAccountId: string; actorAccountId: string };
  capability?: {
    ticket?: string;
    claims?: { requesterAccountId?: string; resource?: { effectiveAccountId?: string } };
  };
};

function app(identity: Identity | null) {
  const server = express();
  server.use(express.json());
  server.use((req: Request, _res: Response, next: NextFunction) => {
    Object.assign(req, identity ?? {});
    next();
  });
  server.use('/profile/app-profile', appProfileRoutes);
  return server;
}

const asPerson: Identity = { user: { id: 'user-1' } as Request['user'] };

beforeEach(() => {
  vi.clearAllMocks();
  read.mockResolvedValue(PROFILE);
  update.mockResolvedValue({ ...PROFILE, version: 3 });
});

describe('GET /profile/app-profile', () => {
  it("answers the signed-in account's own profile, uncached", async () => {
    const res = await request(app(asPerson)).get('/profile/app-profile').expect(200);

    expect(res.body).toEqual({ data: PROFILE });
    expect(res.headers['cache-control']).toBe('no-store');
    expect(read).toHaveBeenCalledWith('user-1');
  });

  it('needs a signed-in account', async () => {
    await request(app(null)).get('/profile/app-profile').expect(401);
    expect(read).not.toHaveBeenCalled();
  });

  it("keeps Oxy's status and code for a refusal and hides any other failure", async () => {
    read.mockRejectedValueOnce(new AppProfileError(404, 'APP_PROFILE_NOT_FOUND', 'No profile.'));
    const missing = await request(app(asPerson)).get('/profile/app-profile').expect(404);
    expect(missing.body).toEqual({
      error: 'APP_PROFILE_NOT_FOUND',
      code: 'APP_PROFILE_NOT_FOUND',
      message: 'No profile.',
    });

    read.mockRejectedValueOnce(new Error('connect ECONNREFUSED oxy-internal:443'));
    const outage = await request(app(asPerson)).get('/profile/app-profile').expect(502);
    expect(outage.body.error).toBe('APP_PROFILE_UNAVAILABLE');
    expect(JSON.stringify(outage.body)).not.toContain('oxy-internal');
  });
});

describe('PATCH /profile/app-profile', () => {
  const body = {
    bio: { source: 'app', value: 'Hello' },
    displayName: { source: 'oxy' },
  };

  it("edits the signed-in account's override, as that account, and drops the cached copy", async () => {
    const res = await request(app(asPerson)).patch('/profile/app-profile').send(body).expect(200);

    expect(res.body.data.version).toBe(3);
    expect(update).toHaveBeenCalledWith({ accountId: 'user-1' }, body);
    expect(evict).toHaveBeenCalledWith('user-1', 'app-profile|3');
  });

  it('acts for the account the person operates, naming themselves as the requester', async () => {
    await request(
      app({
        user: { id: 'channel-1' } as Request['user'],
        oxyActor: { effectiveAccountId: 'channel-1', actorAccountId: 'owner-1' },
      }),
    )
      .patch('/profile/app-profile')
      .send(body)
      .expect(200);

    expect(update).toHaveBeenCalledWith(
      { accountId: 'channel-1', requesterAccountId: 'owner-1' },
      body,
    );
  });

  it("acts for an MCP connection's active account, never one the body names", async () => {
    await request(
      app({
        user: { id: 'linked-1' } as Request['user'],
        mcp: { activeUserId: 'linked-1', requesterAccountId: 'owner-1' },
      }),
    )
      .patch('/profile/app-profile')
      .send({ ...body, userId: 'someone-else', accountId: 'someone-else' })
      .expect(400);
    expect(update).not.toHaveBeenCalled();

    await request(
      app({
        user: { id: 'linked-1' } as Request['user'],
        mcp: { activeUserId: 'linked-1', requesterAccountId: 'owner-1' },
      }),
    )
      .patch('/profile/app-profile')
      .send(body)
      .expect(200);
    expect(update).toHaveBeenCalledWith(
      { accountId: 'linked-1', requesterAccountId: 'owner-1' },
      body,
    );
  });

  it("acts for a capability ticket's account, as Mention's other writes for Gemies do", async () => {
    await request(
      app({
        user: { id: 'ticket-user' } as Request['user'],
        capability: {
          ticket: 't',
          claims: {
            requesterAccountId: 'owner-9',
            resource: { effectiveAccountId: 'ticket-user' },
          },
        },
      } as Identity),
    )
      .patch('/profile/app-profile')
      .send(body)
      .expect(200);

    expect(update).toHaveBeenCalledWith(
      { accountId: 'ticket-user', requesterAccountId: 'owner-9' },
      body,
    );
  });

  it('refuses a body Oxy would not take, before Oxy sees it', async () => {
    for (const invalid of [
      {},
      { bio: { source: 'app' } },
      { bio: { source: 'oxy' }, linkToOtherProfiles: true },
      { username: { source: 'app', value: 'ada' } },
    ]) {
      const res = await request(app(asPerson)).patch('/profile/app-profile').send(invalid);
      expect(res.status).toBe(400);
      expect(res.body.error).toBe('INVALID_APP_PROFILE');
    }
    expect(update).not.toHaveBeenCalled();
  });

  it('needs a signed-in account', async () => {
    await request(app(null)).patch('/profile/app-profile').send(body).expect(401);
    expect(update).not.toHaveBeenCalled();
  });

  it.each([
    [400, 'FIELD_NOT_SUPPORTED_FOR_APP'],
    [403, 'APP_PROFILE_SCOPE_REQUIRED'],
    [403, 'NAME_VERIFIED_LOCKED'],
    [404, 'APP_PROFILE_NOT_FOUND'],
    [409, 'APP_PROFILE_VERSION_CONFLICT'],
  ])('answers Oxy refusing with %i %s as it was, with a message to show', async (status, code) => {
    update.mockRejectedValueOnce(new AppProfileError(status, code, 'Say this to the person.'));

    const res = await request(app(asPerson)).patch('/profile/app-profile').send(body);

    expect(res.status).toBe(status);
    expect(res.body).toEqual({ error: code, code, message: 'Say this to the person.' });
    expect(evict).not.toHaveBeenCalled();
  });

  it('answers any other failure as a 502 that names nothing of Oxy', async () => {
    update.mockRejectedValueOnce(new Error('upstream said: secret-token'));

    const res = await request(app(asPerson)).patch('/profile/app-profile').send(body).expect(502);

    expect(res.body.error).toBe('APP_PROFILE_UNAVAILABLE');
    expect(JSON.stringify(res.body)).not.toContain('secret-token');
  });
});
