/**
 * What a view of a remote profile may spend (`FEDERATION_PROFILE_VIEW_POLICY`),
 * over real actor and follow rows and an in-memory Redis. The network is mocked
 * at the connectors: nothing here reaches a remote server.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq } from 'drizzle-orm';
import express from 'express';
import request from 'supertest';
import { MtnConfig } from '@mention/shared-types';

const mocks = vi.hoisted(() => ({
  redis: { current: undefined as unknown },
  syncProfileOutbox: vi.fn(),
  fetchRemoteActor: vi.fn(),
  refreshActorInBackground: vi.fn(),
  fetchPosts: vi.fn(),
  importAuthorFeed: vi.fn(),
  fetchAndUpsertAtprotoProfile: vi.fn(),
  syncAtprotoProfileGraph: vi.fn(),
  crawl: vi.fn(),
  getUser: vi.fn(),
}));

vi.mock('../../utils/redis', () => ({
  getRedisClient: () => mocks.redis.current,
  closeRedisConnection: vi.fn(),
  reportRedisConnectionFailure: vi.fn(),
}));
vi.mock('../../utils/cache', () => ({
  createCache: () => ({
    has: async () => false,
    set: async () => undefined,
    getOrCompute: (_key: string, compute: () => Promise<unknown>) => compute(),
  }),
}));
vi.mock('../../connectors/activitypub/ActivityPubConnector', () => ({
  activityPubConnector: {
    syncProfileOutbox: mocks.syncProfileOutbox,
    fetchRemoteActor: mocks.fetchRemoteActor,
    refreshActorInBackground: mocks.refreshActorInBackground,
    syncFeaturedPost: vi.fn(async () => undefined),
  },
  isOutboxMarkedUnavailable: () => false,
  isPermanentlyUnavailableOutboxReason: () => false,
}));
vi.mock('../../connectors/activitypub/constants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../connectors/activitypub/constants')>()),
  FEDERATION_ENABLED: true,
}));
vi.mock('../../connectors/atproto/constants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../connectors/atproto/constants')>()),
  ATPROTO_ENABLED: true,
}));
vi.mock('../../connectors/index', () => ({
  connectorRegistry: {
    connectorFor: () => ({ fetchPosts: mocks.fetchPosts }),
    list: () => [],
  },
}));
vi.mock('../../connectors/atproto/post.mapper', () => ({
  importAuthorFeed: mocks.importAuthorFeed,
}));
vi.mock('../../connectors/atproto/profile.mapper', () => ({
  fetchAndUpsertAtprotoProfile: mocks.fetchAndUpsertAtprotoProfile,
}));
vi.mock('../../connectors/atproto/profileGraph', () => ({
  syncAtprotoProfileGraph: mocks.syncAtprotoProfileGraph,
}));
vi.mock('../../connectors/remoteGraphMirror', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../connectors/remoteGraphMirror')>()),
  crawlRemoteGraphInBackground: mocks.crawl,
}));
vi.mock('../../utils/oxyHelpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/oxyHelpers')>()),
  getServiceOxyClient: () => ({ users: { get: mocks.getUser } }),
}));
vi.mock('../../middleware/rateLimiter', () => ({
  apiRateLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

import { config } from '../../config';
import connectorsRoutes from '../../connectors/connectors.routes';
import { federatedProfileSync } from '../../connectors/federatedProfileSync';
import {
  admitViewRead,
  crawlGraphForView,
  finishViewRead,
  profileViewerOf,
  profileViewHost,
} from '../../connectors/profileViewAdmission';
import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { federatedActors } from '../../db/schema/federation';
import { metrics } from '../../utils/metrics';
import {
  clearFederationScope,
  federationScope,
  readActor,
  seedActor,
  seedFollow,
} from '../helpers/federationFixtures';
import { createMemoryRedis } from '../helpers/memoryRedis';
import { drainBackgroundWork, trackedBackgroundWorkCount } from '../../runtime/backgroundWork';

const scope = federationScope('profile-view-policy');
const redis = createMemoryRedis();
const { cooldownMs, runningTtlMs, signedOutBudget } = MtnConfig.federation.profileView;
const SIGNED_IN = { signedIn: true, crawler: false };
const SIGNED_OUT = { signedIn: false, crawler: false };
const CRAWLER = { signedIn: false, crawler: true };
const AHREFS = 'Mozilla/5.0 (compatible; AhrefsBot/7.0; +http://ahrefs.com/robot/)';
const DID = 'did:plc:profileviewpolicyaaaaaaa';
const configured = {
  profileViewPolicy: config.federation.profileViewPolicy,
  followedPollBackoff: config.federation.followedPollBackoff,
};
const outboxRead = { syncedCount: 1, shouldStampCooldown: true };

/**
 * Let the detached work of a view run. A pause is enough to prove nothing was
 * started; an assertion that something did happen passes `done`, because the
 * work reaches Postgres first and a loaded runner outlasts any fixed pause.
 */
async function settle(done?: () => unknown): Promise<void> {
  if (done) await vi.waitFor(done, { timeout: 4000, interval: 10 });
  await new Promise((resolve) => setTimeout(resolve, 150));
}

const seedRemote = (username = 'remote', options: Record<string, unknown> = {}) =>
  seedActor(scope, { username, oxyUserId: scope.user(username), ...options });

const seedBluesky = (options: Record<string, unknown> = {}) =>
  seedActor(scope, {
    protocol: 'atproto',
    uri: DID,
    username: 'sky',
    acct: 'sky.bsky.social',
    inboxUrl: null,
    outboxUrl: null,
    oxyUserId: scope.user('sky'),
    postsCount: 30,
    ...options,
  });

const follow = (uri: string, network: 'activitypub' | 'atproto' = 'activitypub') =>
  seedFollow(scope, { remoteActorUri: uri, direction: 'outbound', network });

const view = (username: string, viewer: { signedIn: boolean; crawler: boolean }) =>
  federatedProfileSync.syncOnProfileView(scope.user(username), viewer);

/**
 * Hold the clock still for the rest of the test (`afterEach` restores it).
 *
 * The signed-out budget is counted per fixed window of the wall clock
 * (`floor(now / windowMs)`, ten minutes). A test that spends it, or fills it,
 * and then expects a refusal reads a fresh, empty window whenever the real
 * clock crosses a boundary in between: "draws the signed-out budget when
 * enforced" failed in CI that way on 2026-12-03 around 08:49Z, the view
 * admitted (`syncing: true`) in the window that opened at 08:50. Only `Date` is
 * faked, so timers, `settle` and the drain still run.
 */
function holdBudgetWindow(): void {
  vi.useFakeTimers({ toFake: ['Date'] });
}

/** Spend the whole signed-out budget of the current window. */
async function spendBudget(): Promise<void> {
  for (let index = 0; index < signedOutBudget.global; index++) {
    await admitViewRead({
      subject: `spender-${index}`,
      host: `host-${index % signedOutBudget.global}.example`,
      viewer: SIGNED_OUT,
    });
  }
}

const decisions = (work: string) =>
  metrics
    .getSeries('federation_profile_view_total')
    .filter(({ labels }) => labels.work === work)
    .map(({ labels, sum }) => `${labels.viewer}:${labels.decision}:${sum}`)
    .sort();

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(async () => {
  vi.clearAllMocks();
  metrics.reset();
  redis.clear();
  mocks.redis.current = redis;
  config.federation.profileViewPolicy = 'enforce';
  await clearFederationScope(scope, [DID]);
  mocks.syncProfileOutbox.mockResolvedValue(outboxRead);
  mocks.fetchPosts.mockResolvedValue({ posts: [] });
  mocks.importAuthorFeed.mockResolvedValue({ posts: [] });
  mocks.fetchAndUpsertAtprotoProfile.mockResolvedValue({
    externalId: DID,
    oxyUserId: scope.user('sky'),
  });
  mocks.syncAtprotoProfileGraph.mockResolvedValue(undefined);
  mocks.getUser.mockResolvedValue({ id: 'local', type: 'user', username: 'local' });
});

afterEach(async () => {
  // Every read a test's views started has ended before the next test: they are
  // tracked (`trackBackgroundWork`), so this waits for exactly them rather than
  // for a fixed time a slow runner can outlast.
  vi.useRealTimers();
  await drainBackgroundWork(10_000);
  Object.assign(config.federation, configured);
});

afterAll(async () => {
  await clearFederationScope(scope, [DID]);
  await closePostgres();
});

describe('the admission of a profile view read', () => {
  const admit = (subject: string, viewer = SIGNED_OUT, host = 'one.example') =>
    admitViewRead({ subject, host, viewer });

  it('ships measuring only', () => {
    expect(configured.profileViewPolicy).toBe('shadow');
  });

  it('counts a server by its host, and all of Bluesky as one', () => {
    expect(profileViewHost('https://Mastodon.Example/users/a')).toBe('mastodon.example');
    expect(profileViewHost(DID)).toBe('atproto');
    expect(profileViewHost('not a url')).toBe('unknown');
  });

  it('holds one claim per account, then a cooldown, then admits again', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const start = Date.parse('2026-06-01T00:00:00Z');
    vi.setSystemTime(start);
    expect(await admit('a', SIGNED_IN)).toBe('run');
    expect(await admit('a', SIGNED_IN)).toBe('running');
    await finishViewRead('a');
    expect(await admit('a', SIGNED_IN)).toBe('cooling');
    vi.setSystemTime(start + cooldownMs + 1);
    expect(await admit('a', SIGNED_IN)).toBe('run');
    // A read that never reported back stops holding the account.
    vi.setSystemTime(start + cooldownMs + runningTtlMs + 2);
    expect(await admit('a', SIGNED_IN)).toBe('run');
  });

  it('bounds signed-out reads per server and in all, and writes nothing when it refuses', async () => {
    holdBudgetWindow();
    for (let index = 0; index < signedOutBudget.perHost; index++) {
      expect(await admit(`a-${index}`)).toBe('run');
    }
    const keys = redis.keys();
    expect(await admit('a-more')).toBe('over_host');
    expect(redis.keys()).toEqual(keys);
    // Another server still has room, until the window as a whole is spent.
    let granted = signedOutBudget.perHost;
    for (let index = 0; granted < signedOutBudget.global; index++, granted++) {
      expect(await admit(`b-${index}`, SIGNED_OUT, `b-${index}.example`)).toBe('run');
    }
    expect(await admit('last', SIGNED_OUT, 'last.example')).toBe('over_global');
    // A signed-in view draws no budget.
    expect(await admit('person', SIGNED_IN)).toBe('run');
  });

  it('never grants more than the budget to views that arrive at once', async () => {
    holdBudgetWindow();
    const answers = await Promise.all(
      Array.from({ length: signedOutBudget.perHost * 3 }, (_, index) => admit(`c-${index}`)),
    );
    expect(answers.filter((answer) => answer === 'run')).toHaveLength(signedOutBudget.perHost);
    // A refused view keeps no claim: a signed-in one reads that account at once.
    const refused = answers.findIndex((answer) => answer !== 'run');
    expect(await admit(`c-${refused}`, SIGNED_IN)).toBe('run');
  });

  it('gives every counter an expiry', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse('2026-06-01T00:00:00Z'));
    await admit('expiring');
    expect(redis.keys()).toHaveLength(3);
    vi.setSystemTime(Date.now() + 2 * signedOutBudget.windowMs + cooldownMs);
    expect(redis.keys()).toEqual([]);
  });

  it('gives the claim back when the budget cannot be drawn', async () => {
    mocks.redis.current = {
      ...redis,
      multi: () => {
        const failing = {
          set: () => failing,
          incr: () => failing,
          execAsPipeline: async () => {
            throw new Error('OOM command not allowed');
          },
        };
        return failing;
      },
    };

    expect(await admit('f')).toBe('unavailable');

    mocks.redis.current = redis;
    expect(await admit('f', SIGNED_IN)).toBe('run');
  });

  it('opens a new budget with each window', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.parse('2026-06-01T00:00:00Z'));
    await spendBudget();
    expect(await admit('d')).toBe('over_global');
    vi.setSystemTime(Date.now() + signedOutBudget.windowMs);
    expect(await admit('d')).toBe('run');
  });

  it('refuses only the signed-out view without Redis', async () => {
    mocks.redis.current = { isReady: false };
    expect(await admit('e')).toBe('unavailable');
    expect(await admit('e', SIGNED_IN)).toBe('run');
  });
});

describe('an enforced profile view', () => {
  it('reads one page for a signed-in person, and does not poll a finished read', async () => {
    await seedRemote();
    mocks.syncProfileOutbox.mockResolvedValue({ syncedCount: 0, shouldStampCooldown: false });

    expect(await view('remote', SIGNED_IN)).toBe(true);
    // The read failed, so no stamp: once it ends, its claim alone stops the poll
    // and a second read.
    await settle(async () => expect(await view('remote', SIGNED_IN)).toBe(false));

    expect(mocks.syncProfileOutbox).toHaveBeenCalledTimes(1);
    expect(mocks.syncProfileOutbox.mock.calls[0][1]).toEqual({
      limit: 20,
      importReason: 'requested_profile',
      anonymousViewer: false,
      maxTimelinePages: 1,
    });
  });

  it('keeps a followed account to the whole of a bridged timeline', async () => {
    const actor = await seedRemote();
    await follow(actor.uri);

    await view('remote', SIGNED_IN);
    await settle(() => expect(mocks.syncProfileOutbox).toHaveBeenCalled());

    expect(mocks.syncProfileOutbox.mock.calls[0][1]).toEqual({
      limit: 20,
      importReason: 'requested_profile',
      anonymousViewer: false,
    });
  });

  it('tracks the read a view starts until it ends, so a drain waits for it', async () => {
    await seedRemote();
    let release: (() => void) | undefined;
    mocks.syncProfileOutbox.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve(outboxRead);
        }),
    );

    expect(await view('remote', SIGNED_OUT)).toBe(true);
    await settle(() => expect(release).toBeDefined());
    expect(trackedBackgroundWorkCount()).toBeGreaterThan(0);

    let drained = false;
    const drain = drainBackgroundWork(10_000).then((complete) => {
      drained = true;
      return complete;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(drained).toBe(false);

    release?.();
    await expect(drain).resolves.toBe(true);
    expect(trackedBackgroundWorkCount()).toBe(0);
    expect(await view('remote', SIGNED_OUT)).toBe(false);
  });

  it('is pending while the admitted read runs', async () => {
    await seedRemote();
    let release: (() => void) | undefined;
    mocks.syncProfileOutbox.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => resolve(outboxRead);
        }),
    );

    expect(await view('remote', SIGNED_OUT)).toBe(true);
    await settle(() => expect(release).toBeDefined());
    expect(await view('remote', SIGNED_OUT)).toBe(true);
    release?.();
    await settle(async () => expect(await view('remote', SIGNED_OUT)).toBe(false));

    expect(mocks.syncProfileOutbox).toHaveBeenCalledTimes(1);
  });

  it('serves what is stored to a signed-out view once the budget is spent', async () => {
    await seedRemote();
    holdBudgetWindow();
    await spendBudget();

    expect(await view('remote', SIGNED_OUT)).toBe(false);
    federatedProfileSync.refreshOnProfileView(scope.user('remote'), SIGNED_OUT);
    await settle(() => expect(decisions('posts')).toEqual(['signed_out:over_global:2']));

    expect(mocks.syncProfileOutbox).not.toHaveBeenCalled();
    expect(mocks.refreshActorInBackground).not.toHaveBeenCalled();
    expect(mocks.getUser).not.toHaveBeenCalled();
    expect(decisions('posts')).toEqual(['signed_out:over_global:2']);

    expect(await view('remote', SIGNED_IN)).toBe(true);
    await settle(() => expect(mocks.syncProfileOutbox).toHaveBeenCalled());
    expect(mocks.syncProfileOutbox).toHaveBeenCalledTimes(1);
  });

  it('spends nothing on a local profile', async () => {
    expect(await view('nobody', SIGNED_OUT)).toBe(false);
    await settle(() => expect(mocks.getUser).toHaveBeenCalled());

    expect(mocks.getUser).toHaveBeenCalledOnce();
    expect(redis.keys()).toEqual([]);
  });

  it('does not resolve an unknown remote account once the budget is spent', async () => {
    mocks.getUser.mockResolvedValue({
      id: 'new',
      type: 'federated',
      username: 'new@elsewhere.example',
      federation: { actorUri: 'https://elsewhere.example/users/new' },
    });
    mocks.fetchRemoteActor.mockResolvedValue(null);
    holdBudgetWindow();
    await spendBudget();

    await view('new', SIGNED_OUT);
    await settle();
    expect(mocks.fetchRemoteActor).not.toHaveBeenCalled();

    await view('new', SIGNED_IN);
    await settle(() => expect(mocks.fetchRemoteActor).toHaveBeenCalled());
    expect(mocks.fetchRemoteActor).toHaveBeenCalledOnce();
  });

  it('only counts in shadow: the read still runs', async () => {
    config.federation.profileViewPolicy = 'shadow';
    await seedRemote();
    holdBudgetWindow();
    await spendBudget();

    expect(await view('remote', SIGNED_OUT)).toBe(true);
    await settle(() => expect(mocks.syncProfileOutbox).toHaveBeenCalled());

    expect(mocks.syncProfileOutbox).toHaveBeenCalledTimes(1);
    expect(mocks.syncProfileOutbox.mock.calls[0][1]).not.toHaveProperty('maxTimelinePages');
    expect(decisions('posts')).toEqual(['signed_out:over_global:1']);
  });

  it('touches neither Redis nor the counters when off', async () => {
    config.federation.profileViewPolicy = 'off';
    await seedRemote();

    expect(await view('remote', SIGNED_OUT)).toBe(true);
    await settle(() => {
      expect(mocks.syncProfileOutbox).toHaveBeenCalled();
      expect(mocks.crawl).toHaveBeenCalled();
    });

    expect(mocks.syncProfileOutbox).toHaveBeenCalledTimes(1);
    expect(mocks.crawl).toHaveBeenCalledOnce();
    expect(redis.keys()).toEqual([]);
    expect(metrics.getSeries('federation_profile_view_total')).toEqual([]);
  });
});

describe('the follow-graph crawl a view starts', () => {
  it.each([
    ['a profile view of an account nobody follows', 'graph_profile', SIGNED_IN, false, 0],
    ['a profile view of a followed account', 'graph_profile', SIGNED_OUT, true, 1],
    ['a signed-in view of its connections', 'graph_connections', SIGNED_IN, false, 1],
    ['a signed-out view of its connections', 'graph_connections', SIGNED_OUT, false, 0],
    ['a signed-out view of a followed account', 'graph_connections', SIGNED_OUT, true, 1],
  ] as const)('enforce: %s', async (_label, work, viewer, followed, crawls) => {
    const actor = await seedRemote();
    if (followed) await follow(actor.uri);

    crawlGraphForView(actor, work, viewer);
    await settle(() => {
      expect(decisions(work)).not.toEqual([]);
      expect(mocks.crawl).toHaveBeenCalledTimes(crawls);
    });

    expect(mocks.crawl).toHaveBeenCalledTimes(crawls);
  });

  it('shadow crawls as before and counts what would not', async () => {
    config.federation.profileViewPolicy = 'shadow';
    const actor = await seedRemote();

    crawlGraphForView(actor, 'graph_profile', SIGNED_OUT);
    await settle(() => {
      expect(mocks.crawl).toHaveBeenCalled();
      expect(decisions('graph_profile')).not.toEqual([]);
    });

    expect(mocks.crawl).toHaveBeenCalledOnce();
    expect(decisions('graph_profile')).toEqual(['signed_out:not_requested:1']);
  });
});

describe('who asked for the read, as the import admission policy is told', () => {
  it.each([
    ['a signed-in view', SIGNED_IN, false],
    ['a signed-out view', SIGNED_OUT, true],
  ])('says so for %s, over either protocol', async (_label, viewer, anonymousViewer) => {
    await seedRemote();
    await seedBluesky();

    await view('remote', viewer);
    await view('sky', viewer);
    await settle(() => {
      expect(mocks.syncProfileOutbox).toHaveBeenCalled();
      expect(mocks.fetchPosts).toHaveBeenCalled();
    });

    expect(mocks.syncProfileOutbox.mock.calls[0][1]).toMatchObject({ anonymousViewer });
    expect(mocks.fetchPosts.mock.calls[0][1]).toMatchObject({ anonymousViewer });
  });
});

describe('Bluesky starter packs, feeds and history on view', () => {
  /** A view reads one page; only the history walk asks for pages of 100. */
  const onePageOnly = () => {
    expect(mocks.fetchPosts.mock.calls.map(([, options]) => options.limit)).toEqual([20]);
    expect(mocks.importAuthorFeed).not.toHaveBeenCalled();
  };

  it('reads neither for a signed-out view of an account nobody follows', async () => {
    await seedBluesky();

    await view('sky', SIGNED_OUT);
    await settle(() => {
      expect(mocks.fetchPosts).toHaveBeenCalled();
      expect(decisions('history')).not.toEqual([]);
    });

    onePageOnly();
    expect(mocks.syncAtprotoProfileGraph).not.toHaveBeenCalled();
    expect(decisions('history')).toEqual(['signed_out:not_requested:1']);
  });

  it('gives a signed-in person one page and the starter packs, and no history', async () => {
    await seedBluesky();

    await view('sky', SIGNED_IN);
    await settle(() => expect(mocks.syncAtprotoProfileGraph).toHaveBeenCalledOnce());

    onePageOnly();
    expect(mocks.syncAtprotoProfileGraph).toHaveBeenCalledOnce();
    expect((await readActor(DID))?.outboxBackfill.status).toBeUndefined();
  });

  it('reads the starter packs for a signed-in person right after a signed-out read', async () => {
    await seedBluesky();
    await view('sky', SIGNED_OUT);
    await settle(() => expect(mocks.fetchPosts).toHaveBeenCalled());

    await view('sky', SIGNED_IN);
    await settle(() => expect(mocks.syncAtprotoProfileGraph).toHaveBeenCalledOnce());

    onePageOnly();
    expect(mocks.syncAtprotoProfileGraph).toHaveBeenCalledOnce();
  });

  it('reads starter packs of a followed account, and leaves its history to the walk', async () => {
    await seedBluesky();
    await follow(DID, 'atproto');

    await view('sky', SIGNED_OUT);
    await settle(() => expect(mocks.syncAtprotoProfileGraph).toHaveBeenCalledOnce());

    onePageOnly();
    expect(mocks.syncAtprotoProfileGraph).toHaveBeenCalledOnce();
    expect(decisions('history')).toEqual([]);
  });

  it.each([
    ['owed a read after a wait', 60 * 60 * 1000, 100],
    ['read minutes ago', 20 * 60 * 1000, 20],
  ])(
    'reads a followed account %s with %i items under an enforced backoff',
    async (_l, age, limit) => {
      config.federation.followedPollBackoff = 'enforce';
      await seedBluesky({ lastOutboxSyncAt: new Date(Date.now() - age) });
      await follow(DID, 'atproto');

      await view('sky', SIGNED_IN);
      await settle(() => expect(mocks.fetchPosts).toHaveBeenCalled());

      expect(mocks.fetchPosts).toHaveBeenCalledWith(DID, { limit, anonymousViewer: false });
    },
  );

  it('hands a failed view read of a followed account to the periodic retry', async () => {
    config.federation.followedPollBackoff = 'enforce';
    await seedBluesky({ lastOutboxSyncAt: new Date(Date.now() - 60 * 60 * 1000) });
    await follow(DID, 'atproto');
    mocks.fetchPosts.mockRejectedValue(new Error('appview unavailable'));

    await view('sky', SIGNED_IN);
    await settle(async () =>
      expect(await redis.zRangeByScore('federation:atproto:failed-reads', '-inf', '+inf')).toEqual([
        DID,
      ]),
    );

    expect(await redis.zRangeByScore('federation:atproto:failed-reads', '-inf', '+inf')).toEqual([
      DID,
    ]);
  });

  it.each([
    ['an account that could not be resolved', 60 * 60 * 1000, { posts: [], unread: true }],
    ['a catch-up the stream asked for', 50 * 365 * 24 * 60 * 60 * 1000, { posts: [] }],
  ])('leaves %s owed a periodic read', async (_label, age, result) => {
    config.federation.followedPollBackoff = 'enforce';
    await seedBluesky({ lastOutboxSyncAt: new Date(Date.now() - age) });
    await follow(DID, 'atproto');
    mocks.fetchPosts.mockResolvedValue(result);

    await view('sky', SIGNED_IN);
    await settle();

    expect(await redis.zRangeByScore('federation:atproto:failed-reads', '-inf', '+inf')).toEqual([
      DID,
    ]);
  });

  it.each([
    ['shadow', 'pending'],
    ['off', 'pending'],
    ['enforce', 'complete'],
  ] as const)(
    'leaves a history walk cut short on probation, with admission %s, %s',
    async (mode, status) => {
      const federation = config.federation as { importAdmission: string };
      const configured = federation.importAdmission;
      federation.importAdmission = mode;
      await seedBluesky();
      await getDb()
        .update(federatedActors)
        .set({
          outboxBackfillStatus: 'complete',
          outboxBackfillCursorUrl: 'older',
          outboxBackfillPageCount: 1,
        })
        .where(eq(federatedActors.uri, DID));
      try {
        await view('sky', SIGNED_IN);
        await settle();
      } finally {
        federation.importAdmission = configured;
      }

      expect((await readActor(DID))?.outboxBackfill.status).toBe(status);
    },
  );
});

describe('GET /federation/actor/posts', () => {
  const app = express();
  app.use('/federation', connectorsRoutes);
  const get = (uri: string) => request(app).get('/federation/actor/posts').query({ uri });

  it.each(['off', 'shadow'] as const)(
    'does not start a second sync inside the cooldown in %s',
    async (mode) => {
      config.federation.profileViewPolicy = mode;
      const actor = await seedRemote();
      mocks.syncProfileOutbox.mockResolvedValue({ syncedCount: 0, shouldStampCooldown: false });

      expect((await get(actor.uri)).body.syncing).toBe(true);
      await settle(async () => expect((await get(actor.uri)).body.syncing).toBe(false));

      expect(mocks.syncProfileOutbox).toHaveBeenCalledTimes(1);
    },
  );

  it('stamps a successful sync, so the cooldown outlives Redis', async () => {
    const actor = await seedRemote();
    config.federation.profileViewPolicy = 'off';

    await get(actor.uri);
    await settle(async () => expect((await readActor(actor.uri))?.lastOutboxSyncAt).toBeDefined());
    redis.clear();

    expect((await readActor(actor.uri))?.lastOutboxSyncAt).toBeDefined();
    expect((await get(actor.uri)).body.syncing).toBe(false);
    expect(mocks.syncProfileOutbox).toHaveBeenCalledTimes(1);
  });

  it('draws the signed-out budget when enforced', async () => {
    const actor = await seedRemote();
    holdBudgetWindow();
    await spendBudget();

    expect((await get(actor.uri)).body.syncing).toBe(false);
    await settle();

    expect(mocks.syncProfileOutbox).not.toHaveBeenCalled();
  });
});

describe("a known crawler's view", () => {
  it('is a signed-out request named by its User-Agent or the edge header', () => {
    const req = (headers: Record<string, string>, user?: { id: string }) =>
      ({ user, headers }) as never;

    expect(profileViewerOf(req({ 'user-agent': AHREFS }))).toEqual(CRAWLER);
    expect(profileViewerOf(req({ 'x-verified-bot': '1' }))).toEqual(CRAWLER);
    expect(profileViewerOf(req({ 'user-agent': 'Bun/1.3.4' }))).toEqual(SIGNED_OUT);
    // A signed-in request is a person's, whatever it says.
    expect(profileViewerOf(req({ 'user-agent': AHREFS }, { id: 'person' }))).toEqual(SIGNED_IN);
  });

  it.each(['off', 'shadow', 'enforce'] as const)(
    'serves what is stored and starts nothing in %s',
    async (mode) => {
      config.federation.profileViewPolicy = mode;
      const actor = await seedRemote();
      await seedBluesky();
      mocks.getUser.mockResolvedValue({
        id: 'new',
        type: 'federated',
        username: 'new@elsewhere.example',
        federation: { actorUri: 'https://elsewhere.example/users/new' },
      });

      expect(await view('remote', CRAWLER)).toBe(false);
      expect(await view('sky', CRAWLER)).toBe(false);
      expect(await view('new', CRAWLER)).toBe(false);
      federatedProfileSync.refreshOnProfileView(scope.user('remote'), CRAWLER);
      crawlGraphForView(actor, 'graph_connections', CRAWLER);
      await settle();

      expect(mocks.syncProfileOutbox).not.toHaveBeenCalled();
      expect(mocks.fetchRemoteActor).not.toHaveBeenCalled();
      expect(mocks.refreshActorInBackground).not.toHaveBeenCalled();
      expect(mocks.fetchPosts).not.toHaveBeenCalled();
      expect(mocks.syncAtprotoProfileGraph).not.toHaveBeenCalled();
      expect(mocks.crawl).not.toHaveBeenCalled();
      expect(mocks.getUser).not.toHaveBeenCalled();
      expect(redis.keys()).toEqual([]);
      expect(decisions('posts')).toEqual(['crawler:crawler:3']);
      expect(decisions('graph_connections')).toEqual(['crawler:crawler:1']);
    },
  );

  it.each(['off', 'shadow', 'enforce'] as const)(
    'starts no sync from GET /federation/actor/posts in %s',
    async (mode) => {
      config.federation.profileViewPolicy = mode;
      const actor = await seedRemote();
      const app = express();
      app.use('/federation', connectorsRoutes);

      const byAgent = await request(app)
        .get('/federation/actor/posts')
        .set('User-Agent', AHREFS)
        .query({ uri: actor.uri });
      const byHeader = await request(app)
        .get('/federation/actor/posts')
        .set('X-Verified-Bot', 'true')
        .query({ uri: actor.uri });
      await settle();

      expect(byAgent.body).toMatchObject({ posts: [], syncing: false });
      expect(byHeader.body).toMatchObject({ posts: [], syncing: false });
      expect(mocks.syncProfileOutbox).not.toHaveBeenCalled();
      expect(decisions('posts')).toEqual(['crawler:crawler:2']);
    },
  );
});
