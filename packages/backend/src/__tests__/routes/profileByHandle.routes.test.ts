import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `GET /profile/by-handle`: the web app's ONLY way to a federated profile.
 * Oxy is asked server-to-server as Mention's workload; Mention's instance and
 * erasure rules run on its answer; the viewer's relationship is read per request
 * with the viewer's own session and never shared.
 */

const {
  serviceRequest,
  appProfileRequest,
  callerOxyUser,
  viewerGet,
  isBlockedDomain,
  isAccountErased,
  cacheStore,
} = vi.hoisted(() => ({
  serviceRequest: vi.fn(),
  appProfileRequest: vi.fn(),
  callerOxyUser: vi.fn(),
  viewerGet: vi.fn(),
  isBlockedDomain: vi.fn((_host: string) => false),
  isAccountErased: vi.fn(async (_id: string) => false),
  cacheStore: new Map<string, unknown>(),
}));

// `serviceRequest` is the profile resolution (`/profiles/resolve`); the read of
// Mention's own override of a local account (`/app-profiles/self/...`) is its own
// mock, so these tests count the resolutions they were written about.
vi.mock('../../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({
    serviceRequest: (method: string, path: string, ...rest: unknown[]) =>
      path.startsWith('/app-profiles/')
        ? appProfileRequest(method, path, ...rest)
        : serviceRequest(method, path, ...rest),
  }),
  callerOxyUser,
}));

vi.mock('../../middleware/rateLimiter', () => ({
  apiRateLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

vi.mock('../../connectors/activitypub/constants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../connectors/activitypub/constants')>()),
  isBlockedDomain,
}));

vi.mock('../../services/accounts/accountErasure/erasedAccounts', () => ({ isAccountErased }));

// The suite has no Redis, where every real cache is a miss; this one gets a
// store so a warm read is observable.
vi.mock('../../utils/cache', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../utils/cache')>();
  const { createMemoryCache } = await import('../helpers/memoryCache');
  return {
    ...actual,
    createCache: (config: Parameters<typeof actual.createCache>[0]) =>
      config.name === 'ProfileByHandleCache'
        ? createMemoryCache(cacheStore)
        : actual.createCache(config),
  };
});

import { OxyApiError } from '@oxy.so/core';
import profileByHandleRoutes from '../../routes/profileByHandle.routes';
import { invalidateProfilesByHandle } from '../../services/accounts/profileByHandle';

const VIEWER_HEADER = 'x-test-viewer';

const app = express();
// Stands in for `optionalAuth`: a signed-in request carries a verified user.
app.use((req: Request, _res: Response, next: NextFunction) => {
  const viewer = req.header(VIEWER_HEADER);
  if (viewer) (req as Request & { user?: { id: string } }).user = { id: viewer };
  next();
});
app.use('/profile/by-handle', profileByHandleRoutes);

const federated = {
  id: 'fed-atrupar',
  username: 'atrupar.com@bsky.social',
  type: 'federated',
  isFederated: true,
  name: { displayName: 'Aaron Rupar' },
  federation: { actorUri: 'did:plc:atrupar', domain: 'bsky.social' },
  externalIdentities: [
    {
      canonicalAcct: 'atrupar.com@bsky.social',
      network: 'bsky.social',
      protocol: 'atproto',
      actorUri: 'did:plc:atrupar',
      transportAcct: 'atrupar.com',
      sourceUserId: 'fed-atrupar',
    },
  ],
  redirectedUserIds: [],
};

const local = {
  id: 'local-alice',
  username: 'alice',
  type: 'local',
  name: { displayName: 'Alice' },
  redirectedUserIds: [],
};

const mastodon = {
  id: 'fed-bob',
  username: 'bob@spam.example',
  type: 'federated',
  isFederated: true,
  name: { displayName: 'Bob' },
  federation: { actorUri: 'https://spam.example/users/bob', domain: 'spam.example' },
  redirectedUserIds: [],
};

function oxyError(status: number): Error {
  return Object.assign(new Error(`Oxy ${status}`), { status });
}

function get(handle: string, viewer?: string) {
  const req = request(app).get('/profile/by-handle').query({ handle });
  return viewer ? req.set(VIEWER_HEADER, viewer) : req;
}

beforeEach(() => {
  vi.clearAllMocks();
  cacheStore.clear();
  // No override by default: Oxy answers an account with no surface or row as not found.
  appProfileRequest.mockRejectedValue(
    new OxyApiError('not found', { status: 404, code: 'APP_PROFILE_NOT_FOUND' }),
  );
  isBlockedDomain.mockImplementation(() => false);
  isAccountErased.mockResolvedValue(false);
  callerOxyUser.mockImplementation((req: { user?: { id: string } }) =>
    req.user ? { users: { get: viewerGet } } : undefined,
  );
  viewerGet.mockResolvedValue({
    ...federated,
    relationship: { isFollowing: true, followsYou: false },
  });
});

describe('GET /profile/by-handle resolves server-side', () => {
  it('resolves a federated handle through Oxy as Mention, in its one spelling', async () => {
    serviceRequest.mockResolvedValue(federated);

    const res = await get('@Atrupar.com@Bsky.Social');

    expect(res.status).toBe(200);
    expect(res.body.profile).toMatchObject({
      id: 'fed-atrupar',
      username: 'atrupar.com@bsky.social',
    });
    expect(serviceRequest).toHaveBeenCalledTimes(1);
    expect(serviceRequest).toHaveBeenCalledWith(
      'GET',
      '/profiles/resolve',
      { handle: 'atrupar.com@bsky.social' },
      expect.objectContaining({ cache: false }),
    );
    // Anonymous: no relationship, and no per-viewer read was made.
    expect(res.body.profile.relationship).toBeUndefined();
    expect(viewerGet).not.toHaveBeenCalled();
  });

  it('resolves a local handle the same way', async () => {
    serviceRequest.mockResolvedValue(local);

    const res = await get('@Alice');

    expect(res.status).toBe(200);
    expect(res.body.profile).toMatchObject({ id: 'local-alice', username: 'alice' });
    expect(serviceRequest).toHaveBeenCalledWith(
      'GET',
      '/profiles/resolve',
      { handle: 'alice' },
      expect.anything(),
    );
  });

  it("adds the signed-in viewer's relationship from their own Oxy read, uncached", async () => {
    serviceRequest.mockResolvedValue(federated);

    const first = await get('atrupar.com@bsky.social', 'viewer-1');
    viewerGet.mockResolvedValue({
      ...federated,
      relationship: { isFollowing: false, followsYou: true },
    });
    const second = await get('atrupar.com@bsky.social', 'viewer-1');

    expect(first.body.profile.relationship).toEqual({ isFollowing: true, followsYou: false });
    expect(second.body.profile.relationship).toEqual({ isFollowing: false, followsYou: true });
    expect(viewerGet).toHaveBeenCalledTimes(2);
    expect(viewerGet).toHaveBeenCalledWith('fed-atrupar', { cache: false });
    // The public profile was read once and shared.
    expect(serviceRequest).toHaveBeenCalledTimes(1);
  });

  it('never shares one viewer relationship with another reader', async () => {
    // Even if Oxy's answer carried one, the shared entry drops it.
    serviceRequest.mockResolvedValue({
      ...federated,
      relationship: { isFollowing: true, followsYou: true },
    });

    await get('atrupar.com@bsky.social', 'viewer-1');
    const anonymous = await get('atrupar.com@bsky.social');

    expect(anonymous.body.profile.relationship).toBeUndefined();
    expect(serviceRequest).toHaveBeenCalledTimes(1);
  });

  it('skips the relationship read on a self-view', async () => {
    serviceRequest.mockResolvedValue(federated);

    const res = await get('atrupar.com@bsky.social', 'fed-atrupar');

    expect(res.body.profile.relationship).toBeUndefined();
    expect(viewerGet).not.toHaveBeenCalled();
  });

  it('still serves the profile when the relationship read fails', async () => {
    serviceRequest.mockResolvedValue(federated);
    viewerGet.mockRejectedValue(oxyError(502));

    const res = await get('atrupar.com@bsky.social', 'viewer-1');

    expect(res.status).toBe(200);
    expect(res.body.profile.id).toBe('fed-atrupar');
    expect(res.body.profile.relationship).toBeUndefined();
  });
});

describe('GET /profile/by-handle has one answer for every miss', () => {
  it.each([
    ['Oxy has no such profile', () => serviceRequest.mockResolvedValue(null)],
    ['Oxy answers 404', () => serviceRequest.mockRejectedValue(oxyError(404))],
    [
      'Oxy refuses to discover the handle (400)',
      () => serviceRequest.mockRejectedValue(oxyError(400)),
    ],
  ])('unknown handle: %s', async (_label, arrange) => {
    arrange();

    const localMiss = await get('nobody');
    const federatedMiss = await get('nobody@mastodon.social');

    // Identical status and body: an unknown local account is not told apart
    // from an unknown remote one, or from any other miss below.
    expect(localMiss.status).toBe(200);
    expect(localMiss.body).toEqual({ profile: null });
    expect(federatedMiss.status).toBe(200);
    expect(federatedMiss.body).toEqual({ profile: null });
  });

  it.each(['a@b@c', '../etc/passwd', 'alice bob', '', 'x'.repeat(400)])(
    'malformed handle %j is a miss and never reaches Oxy',
    async (handle) => {
      const res = await get(handle);

      expect(res.status).toBe(200);
      expect(res.body).toEqual({ profile: null });
      expect(serviceRequest).not.toHaveBeenCalled();
    },
  );

  it('an account Oxy told Mention was erased is a miss', async () => {
    serviceRequest.mockResolvedValue(federated);
    isAccountErased.mockResolvedValue(true);

    const res = await get('atrupar.com@bsky.social');

    expect(res.body).toEqual({ profile: null });
  });

  it('keeps a miss only briefly, so a just-discovered account is not stuck "not found"', async () => {
    serviceRequest.mockResolvedValueOnce(null).mockResolvedValueOnce(federated);

    // The memory cache honours `ttlSecondsFor`; the real one expires a miss
    // after seconds. Clearing stands in for that expiry.
    expect((await get('atrupar.com@bsky.social')).body).toEqual({ profile: null });
    cacheStore.clear();
    expect((await get('atrupar.com@bsky.social')).body.profile.id).toBe('fed-atrupar');
  });
});

describe("GET /profile/by-handle applies Mention's instance policy", () => {
  it('a profile on an instance Mention refuses is a miss', async () => {
    serviceRequest.mockResolvedValue(mastodon);
    isBlockedDomain.mockImplementation((host) => host === 'spam.example');

    const res = await get('bob@spam.example');

    expect(res.body).toEqual({ profile: null });
  });

  it('a profile that arrives through a refused transport is a miss', async () => {
    serviceRequest.mockResolvedValue({
      ...mastodon,
      username: 'bob@x.com',
      federation: { actorUri: 'https://bridge.example/users/bob', domain: 'x.com' },
      externalIdentities: [
        {
          canonicalAcct: 'bob@x.com',
          network: 'x.com',
          protocol: 'activitypub',
          actorUri: 'https://bridge.example/users/bob',
          transportAcct: 'bob@bridge.example',
          sourceUserId: 'fed-bob',
        },
      ],
    });
    isBlockedDomain.mockImplementation((host) => host === 'bridge.example');

    const res = await get('bob@x.com');

    expect(res.body).toEqual({ profile: null });
  });

  it('applies a refusal on the next look, even to a cached profile', async () => {
    serviceRequest.mockResolvedValue(mastodon);

    expect((await get('bob@spam.example')).body.profile.id).toBe('fed-bob');
    isBlockedDomain.mockImplementation((host) => host === 'spam.example');
    expect((await get('bob@spam.example')).body).toEqual({ profile: null });
    expect(serviceRequest).toHaveBeenCalledTimes(1);
  });

  it('never refuses a local account on instance policy', async () => {
    serviceRequest.mockResolvedValue(local);
    isBlockedDomain.mockImplementation(() => true);

    const res = await get('alice');

    expect(res.body.profile.id).toBe('local-alice');
  });
});

describe('GET /profile/by-handle on an Oxy outage', () => {
  it('answers 503, not "not found", and caches nothing', async () => {
    serviceRequest.mockRejectedValueOnce(oxyError(500)).mockResolvedValueOnce(federated);

    const failed = await get('atrupar.com@bsky.social');
    const retried = await get('atrupar.com@bsky.social');

    expect(failed.status).toBe(503);
    expect(failed.body.profile).toBeUndefined();
    expect(retried.status).toBe(200);
    expect(retried.body.profile.id).toBe('fed-atrupar');
    expect(serviceRequest).toHaveBeenCalledTimes(2);
  });
});

describe('GET /profile/by-handle on an explicit refresh', () => {
  it('asks Oxy again with fresh=1 and replaces the shared entry; an ordinary read keeps the cache', async () => {
    serviceRequest.mockResolvedValueOnce(federated);
    await get('atrupar.com@bsky.social');
    expect(serviceRequest).toHaveBeenCalledTimes(1);

    // An ordinary read inside the fresh window is the shared entry.
    await get('atrupar.com@bsky.social');
    expect(serviceRequest).toHaveBeenCalledTimes(1);

    // The profile changed upstream; the reader pulls to refresh.
    serviceRequest.mockResolvedValueOnce({ ...federated, bio: 'edited' });
    const refreshed = await request(app)
      .get('/profile/by-handle')
      .query({ handle: 'atrupar.com@bsky.social', fresh: '1' });
    expect(serviceRequest).toHaveBeenCalledTimes(2);
    expect(refreshed.body.profile.bio).toBe('edited');

    // The next ordinary read sees the refreshed entry, without asking again.
    const after = await get('atrupar.com@bsky.social');
    expect(serviceRequest).toHaveBeenCalledTimes(2);
    expect(after.body.profile.bio).toBe('edited');
  });
});

describe('GET /profile/by-handle after Oxy changes the account', () => {
  it('drops the cached profile under every handle it was read by, so the header never names a replaced avatar', async () => {
    // Oxy replaced the account's avatar copy and deleted the old one; until the
    // fix the header kept the old file id here while the posts showed the new one.
    serviceRequest.mockResolvedValue({ ...federated, avatar: 'old-avatar-file' });
    await get('atrupar.com@bsky.social');
    await get('@Atrupar.com@Bsky.Social');
    expect(serviceRequest).toHaveBeenCalledTimes(1);

    serviceRequest.mockResolvedValue({ ...federated, avatar: 'new-avatar-file' });
    await invalidateProfilesByHandle(['fed-atrupar']);

    const after = await get('atrupar.com@bsky.social');
    expect(serviceRequest).toHaveBeenCalledTimes(2);
    expect(after.body.profile.avatar).toBe('new-avatar-file');
  });

  it('serves every edited profile field of a local account at once, not only the avatar', async () => {
    // Oxy publishes the same `profile` invalidation for any edit of the account
    // (`updateUserProfile`): a bio, a name, links or a place.
    serviceRequest.mockResolvedValue({ ...local, bio: 'before', links: [] });
    await get('alice');
    await get('@Alice');

    const edited = {
      ...local,
      bio: 'after',
      name: { displayName: 'Alice Edited' },
      links: ['https://alice.example'],
      primaryLocation: 'Barcelona',
    };
    serviceRequest.mockResolvedValue(edited);
    await invalidateProfilesByHandle(['local-alice']);

    const after = await get('alice');
    expect(serviceRequest).toHaveBeenCalledTimes(2);
    expect(after.body.profile).toMatchObject({
      bio: 'after',
      name: { displayName: 'Alice Edited' },
      links: ['https://alice.example'],
      primaryLocation: 'Barcelona',
    });
    // Under the other spelling it was read by too.
    expect((await get('@Alice')).body.profile.bio).toBe('after');
    expect(serviceRequest).toHaveBeenCalledTimes(2);
  });

  it("leaves other accounts' cached profiles alone", async () => {
    serviceRequest.mockResolvedValueOnce(federated).mockResolvedValueOnce(local);
    await get('atrupar.com@bsky.social');
    await get('alice');

    await invalidateProfilesByHandle(['local-alice']);
    await get('atrupar.com@bsky.social');
    expect(serviceRequest).toHaveBeenCalledTimes(2);
  });
});

describe("GET /profile/by-handle shows Mention's own profile of a local account", () => {
  const resolved = (overrides: Record<string, unknown> = {}) => ({
    userId: 'local-alice',
    accountType: 'organization',
    profile: {
      displayName: 'Alice at Mention',
      avatar: 'mention-avatar-file',
      bio: 'Mention bio',
      links: [{ url: 'https://mention.example', title: 'Mention link' }],
    },
    source: { displayName: 'app', avatar: 'app', bio: 'app', links: 'app' },
    supports: { displayName: true, avatar: true, bio: true, links: true },
    version: 4,
    ...overrides,
  });
  const oxyDefault = {
    ...local,
    avatar: 'oxy-avatar-file',
    bio: 'Oxy bio',
    description: 'Oxy bio',
    links: ['https://oxy.example'],
    linksMetadata: [{ url: 'https://oxy.example', title: 'Oxy link', description: '' }],
  };

  it('lays the override over the fields it replaces and reports the account type', async () => {
    serviceRequest.mockResolvedValue(oxyDefault);
    appProfileRequest.mockResolvedValue(resolved());

    const res = await get('alice').expect(200);

    expect(appProfileRequest).toHaveBeenCalledWith(
      'GET',
      '/app-profiles/self/users/local-alice',
      undefined,
      { cache: false },
    );
    expect(res.body.profile).toMatchObject({
      accountType: 'organization',
      name: { displayName: 'Alice at Mention' },
      avatar: 'mention-avatar-file',
      bio: 'Mention bio',
      description: 'Mention bio',
      links: ['https://mention.example'],
      linksMetadata: [{ url: 'https://mention.example', title: 'Mention link', description: '' }],
    });
  });

  it("leaves a field that still shows Oxy's value as Oxy has it", async () => {
    serviceRequest.mockResolvedValue(oxyDefault);
    appProfileRequest.mockResolvedValue(
      resolved({
        profile: { displayName: 'Alice', avatar: 'oxy-avatar-file', bio: 'Oxy bio', links: [] },
        source: { displayName: 'oxy', avatar: 'oxy', bio: 'app', links: 'oxy' },
      }),
    );

    const res = await get('alice').expect(200);

    expect(res.body.profile).toMatchObject({
      name: { displayName: 'Alice' },
      avatar: 'oxy-avatar-file',
      links: ['https://oxy.example'],
      bio: 'Oxy bio',
    });
  });

  it('never touches a remote account, which has no override', async () => {
    serviceRequest.mockResolvedValue(federated);

    await get('atrupar.com@bsky.social').expect(200);

    expect(appProfileRequest).not.toHaveBeenCalled();
  });

  it("serves Oxy's default, once, when Oxy cannot answer the override", async () => {
    serviceRequest.mockResolvedValue(oxyDefault);
    appProfileRequest.mockRejectedValue(oxyError(503));

    const res = await get('alice').expect(200);
    expect(res.body.profile).toMatchObject({ bio: 'Oxy bio', avatar: 'oxy-avatar-file' });
    expect(res.body.profile.accountType).toBeUndefined();
    await get('alice').expect(200);
    expect(appProfileRequest).toHaveBeenCalledTimes(1);
  });

  it("serves the edit the moment Oxy's profile.updated or invalidation drops the cache", async () => {
    serviceRequest.mockResolvedValue(oxyDefault);
    appProfileRequest.mockResolvedValue(resolved({ version: 4 }));
    expect((await get('alice')).body.profile.bio).toBe('Mention bio');

    appProfileRequest.mockResolvedValue(
      resolved({
        profile: { displayName: 'Alice', avatar: null, bio: 'Edited again', links: [] },
        source: { displayName: 'oxy', avatar: 'oxy', bio: 'app', links: 'oxy' },
        version: 5,
      }),
    );
    expect((await get('alice')).body.profile.bio).toBe('Mention bio');

    await invalidateProfilesByHandle(['local-alice']);

    expect((await get('alice')).body.profile.bio).toBe('Edited again');
  });
});
