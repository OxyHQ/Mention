import { readFileSync } from 'node:fs';
import path from 'node:path';
import { eq, like } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { oxyAccountEventCursors } from '../../db/schema/accountErasures';
import {
  clearFederationScope,
  federationScope,
  readFollows,
  seedActor,
  seedFollow,
} from '../helpers/federationFixtures';
import { cursorAt, FakeFollowFeed, oxyFailure } from '../helpers/fakeFollowFeed';

/**
 * The divergence report compares what Oxy and `federated_follows` hold now,
 * whether or not the feed ever answered a change, and writes nothing. The rows
 * and the planning are real; Oxy and the delivery queue are not.
 */

const scope = federationScope('follow-report');
const USER = scope.localUserId;
const DAY_MS = 24 * 60 * 60 * 1000;

const mocks = vi.hoisted(() => ({
  enqueueDelivery: vi.fn(),
  oxy: { current: undefined as unknown },
}));

vi.mock('../../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => mocks.oxy.current,
  createScopedOxyClient: vi.fn(),
}));
vi.mock('../../queue/producers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../queue/producers')>()),
  enqueueDelivery: mocks.enqueueDelivery,
}));
vi.mock('../../connectors/activitypub/constants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../connectors/activitypub/constants')>()),
  FEDERATION_ENABLED: true,
}));

import { reportFollowDivergence, sinceArgument } from '../../scripts/reportFollowDivergence';
import { FOLLOW_CHANGES_WATERMARK } from '../../services/federation/followSync/FollowSyncJob';
import {
  FOLLOW_SENDING_FEED_PREFIX,
  markFollowSending,
} from '../../services/federation/followSync/sendMarkers';

const oxy = new FakeFollowFeed();
mocks.oxy.current = oxy.client;

const run = (since?: string, requestGapMs = 0, clock: Partial<VirtualClock> = {}) =>
  reportFollowDivergence({ since, requestGapMs, requestRetryMs: 1, ...clock });

/**
 * A clock that moves only when the pacing waits: each sleeper wakes, earliest
 * first, with the time set to the moment it waited for. The spacing it shows is
 * the spacing the report keeps, however busy the machine running the suite is
 * (a late timer on a loaded runner once measured 29.2 ms for a 40 ms gap).
 */
interface VirtualClock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

function virtualClock(): VirtualClock {
  let time = 0;
  const sleepers: Array<{ until: number; wake: () => void }> = [];
  let scheduled = false;
  const wakeEarliest = () => {
    scheduled = false;
    const sleeper = sleepers.shift();
    if (!sleeper) return;
    time = Math.max(time, sleeper.until);
    sleeper.wake();
    if (sleepers.length > 0) schedule();
  };
  // One sleeper per turn of the event loop, so whatever it starts runs first.
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    setImmediate(wakeEarliest);
  };
  return {
    now: () => time,
    sleep: (ms) =>
      new Promise<void>((wake) => {
        sleepers.push({ until: time + ms, wake });
        sleepers.sort((a, b) => a.until - b.until);
        schedule();
      }),
  };
}

/** One remote account: its stored actor, linked to the Oxy account of the same name. */
async function account(name: string, linked = true) {
  const targetId = scope.user(name);
  const { uri } = await seedActor(scope, { username: name, oxyUserId: linked ? targetId : null });
  return { targetId, uri };
}

async function row(
  remoteActorUri: string,
  status: 'accepted' | 'pending' | 'rejected',
  ageMs = 0,
): Promise<void> {
  const at = new Date(Date.now() - ageMs);
  await seedFollow(scope, {
    remoteActorUri,
    direction: 'outbound',
    status,
    activityId: 'https://mention.earth/ap/users/nate/follows/1',
    createdAt: at,
    updatedAt: at,
  });
}

const cursors = () => getDb().select().from(oxyAccountEventCursors);

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await clearFederationScope(scope);
  await getDb()
    .delete(oxyAccountEventCursors)
    .where(like(oxyAccountEventCursors.id, `${FOLLOW_SENDING_FEED_PREFIX}%`));
  await closePostgres();
});

beforeEach(async () => {
  await clearFederationScope(scope);
  await getDb()
    .delete(oxyAccountEventCursors)
    .where(eq(oxyAccountEventCursors.id, FOLLOW_CHANGES_WATERMARK));
  vi.clearAllMocks();
  oxy.reset();
});

describe('reportFollowDivergence', () => {
  it('counts each class by network, status, age and side of the watermark', async () => {
    await getDb()
      .insert(oxyAccountEventCursors)
      .values({ id: FOLLOW_CHANGES_WATERMARK, cursor: cursorAt(Date.now() - 2 * DAY_MS) });
    // A: rows with no edge, one from before W and one from after.
    const unfollowed = await account('unfollowed');
    await row(unfollowed.uri, 'accepted', 10 * DAY_MS);
    oxy.set(USER, unfollowed.targetId, { actors: [unfollowed.uri] });
    const deleted = await account('deleted');
    await row(deleted.uri, 'pending');
    // B: an edge with no row, which no change in the feed ever named.
    const missed = await account('missed');
    oxy.set(USER, missed.targetId, { following: true, actors: [missed.uri] });
    // C: a rejected row beside an edge.
    const rejected = await account('rejected');
    await row(rejected.uri, 'rejected');
    oxy.set(USER, rejected.targetId, { following: true, actors: [rejected.uri] });
    // Agreeing, whether matched by actor or only by the linked account.
    const agreeing = await account('agreeing');
    await row(agreeing.uri, 'accepted');
    oxy.set(USER, agreeing.targetId, { following: true, actors: [] });
    // A follow left on the account a Move left, and a rejected row with no edge.
    const moved = await account('moved');
    oxy.set(USER, moved.targetId, { following: true, kind: 'moved', actors: [moved.uri] });
    const refused = await account('refused');
    await row(refused.uri, 'rejected');
    // A row nothing can compare.
    const unlinked = await account('unlinked', false);
    await row(unlinked.uri, 'accepted');
    oxy.pageSize = 2;

    const report = await run();

    expect(report).toMatchObject({
      edges: 4,
      rows: 6,
      movedEdges: 1,
      unlinked: 1,
      A: {
        total: 2,
        byNetwork: { activitypub: 2 },
        byStatus: { accepted: 1, pending: 1 },
        byAge: { '7d_to_30d': 1, under_1d: 1 },
        byWatermark: { before_w: 1, after_w: 1 },
      },
      B: {
        total: 1,
        byNetwork: { activitypub: 1 },
        byStatus: { none: 1 },
        byWatermark: { after_w: 1 },
      },
      C: { total: 1, byNetwork: { activitypub: 1 }, byStatus: { rejected: 1 } },
    });
    expect(report.since).toBeUndefined();
  });

  it('counts what each pair changed since W is still owed', async () => {
    const watermark = cursorAt(Date.now() - DAY_MS);
    await getDb()
      .insert(oxyAccountEventCursors)
      .values({ id: FOLLOW_CHANGES_WATERMARK, cursor: watermark });
    const owed = await account('owed');
    oxy.set(USER, owed.targetId, { following: true, actors: [owed.uri] });
    const done = await account('done');
    await row(done.uri, 'accepted');
    oxy.set(USER, done.targetId, { following: true, actors: [done.uri] });
    const blocked = await account('blocked');
    oxy.set(USER, blocked.targetId, { following: true, blocked: true });
    const stale = await account('stale');
    await row(stale.uri, 'accepted');
    oxy.set(USER, stale.targetId, { actors: [stale.uri] });
    for (const { targetId } of [owed, done, blocked, stale]) {
      oxy.change(USER, targetId, { ageMs: 60 * 60 * 1000 });
    }
    // Before W: not part of this count.
    oxy.change(USER, scope.user('before'), { ageMs: 2 * DAY_MS });

    const report = await run('watermark');

    expect(report.since).toMatchObject({
      fromAt: report.watermarkAt,
      changes: 4,
      pairs: 4,
      decisions: { would_follow: 1, already: 1, 'skip:blocked': 1, would_unfollow: 1 },
      pending: 2,
      pairErrors: 0,
    });
  });

  it('writes nothing, and its counts reach the log unredacted', async () => {
    await getDb()
      .insert(oxyAccountEventCursors)
      .values({ id: FOLLOW_CHANGES_WATERMARK, cursor: cursorAt(Date.now() - DAY_MS) });
    const stale = await account('stale');
    await row(stale.uri, 'accepted');
    const owed = await account('owed');
    oxy.set(USER, owed.targetId, { following: true, actors: [owed.uri] });
    oxy.change(USER, stale.targetId);
    oxy.change(USER, owed.targetId);
    const before = { rows: await readFollows(scope), cursors: await cursors() };

    const report = await run('watermark');

    expect({ rows: await readFollows(scope), cursors: await cursors() }).toEqual(before);
    expect(mocks.enqueueDelivery).not.toHaveBeenCalled();
    const { sanitizeLogValue } =
      await vi.importActual<typeof import('../../utils/logger')>('../../utils/logger');
    expect(sanitizeLogValue(report)).toEqual(report);
  });

  it('waits out a refused read and tries it again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'Date'] });
    try {
      let refused = false;
      oxy.failing = (path) => {
        if (refused || !path.startsWith('GET /federation/follow-edges')) return undefined;
        refused = true;
        return Object.assign(new Error('Too many requests'), { status: 429 });
      };
      const report = run();
      await vi.waitFor(() => expect(refused).toBe(true));
      await vi.advanceTimersByTimeAsync(60_000);
      await expect(report).resolves.toMatchObject({ edges: 0 });
    } finally {
      vi.useRealTimers();
    }
  });

  /** Two followers each owed a Follow since the watermark, so each is asked about. */
  async function owedByTwoFollowers(): Promise<void> {
    await getDb()
      .insert(oxyAccountEventCursors)
      .values({ id: FOLLOW_CHANGES_WATERMARK, cursor: cursorAt(Date.now() - DAY_MS) });
    for (const name of ['first', 'second']) {
      const owed = await account(name);
      const follower = scope.user(`follower-${name}`);
      oxy.set(follower, owed.targetId, { following: true, actors: [owed.uri] });
      oxy.change(follower, owed.targetId, { ageMs: 60 * 60 * 1000 });
    }
  }

  const aboutFollowers = (request: string) => /GET \/users\/|publication-policies/.test(request);

  it('asks again about a follower Oxy refused or failed, and finishes complete', async () => {
    await owedByTwoFollowers();
    const refused = new Set<string>();
    oxy.failing = (path) => {
      if (!aboutFollowers(path) || refused.has(path)) return undefined;
      refused.add(path);
      // The publication policy reports any failure of its own as unavailable.
      return oxyFailure(429);
    };

    const report = await run('watermark');

    expect(refused.size).toBe(3);
    expect(report.since).toMatchObject({
      decisions: { would_follow: 2 },
      pairErrors: 0,
      pairErrorReasons: [],
    });
  });

  it('spaces every question to Oxy, the followers’ included', async () => {
    await owedByTwoFollowers();
    const clock = virtualClock();
    const asked: Array<{ path: string; at: number }> = [];
    oxy.failing = (path) => {
      asked.push({ path, at: clock.now() });
      return undefined;
    };

    await run('watermark', 40, clock);

    expect(asked.filter(({ path }) => aboutFollowers(path))).toHaveLength(4);
    const gaps = asked.slice(1).map(({ at }, index) => at - asked[index].at);
    // Nothing is asked back to back: every question waits its full gap.
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(40);
  });

  it('names why a pair could not be judged', async () => {
    await owedByTwoFollowers();
    oxy.failing = (path) => (path.startsWith('GET /users/') ? oxyFailure(400) : undefined);

    const report = await run('watermark');

    expect(report.since).toMatchObject({
      pairErrors: 2,
      pairErrorReasons: [{ reason: 'HTTP 400: Oxy answered 400', pairs: 2 }],
    });
  });

  it('counts a Follow still being sent as standing, not as a failure', async () => {
    await getDb()
      .insert(oxyAccountEventCursors)
      .values({ id: FOLLOW_CHANGES_WATERMARK, cursor: cursorAt(Date.now() - DAY_MS) });
    const sending = await account('sending');
    await markFollowSending(USER, sending.uri);
    await row(sending.uri, 'pending');
    oxy.set(USER, sending.targetId, { following: true, actors: [sending.uri] });
    oxy.change(USER, sending.targetId, { ageMs: 60 * 60 * 1000 });

    const report = await run('watermark');

    expect(report.since).toMatchObject({ decisions: { already: 1 }, pairErrors: 0 });
  });

  it('is dispatched only from the protected main branch', () => {
    const workflow = readFileSync(
      path.resolve(__dirname, '../../../../../.github/workflows/run-follow-divergence-report.yml'),
      'utf8',
    );
    expect(workflow).toContain(
      "if: github.ref == 'refs/heads/main' && github.ref_protected && github.triggering_actor == github.actor",
    );
  });

  it('refuses `--since watermark` before enforce recorded one', async () => {
    await expect(run('watermark')).rejects.toThrow('No enforce watermark');
  });

  it('takes a cursor or the watermark and nothing else', () => {
    const cursor = cursorAt(Date.now());
    expect(sinceArgument([], {})).toBeUndefined();
    expect(sinceArgument(['--since='], {})).toBeUndefined();
    expect(sinceArgument(['--since=watermark'], {})).toBe('watermark');
    expect(sinceArgument([`--since=${cursor}`], {})).toBe(cursor);
    expect(() => sinceArgument(['--since'], {})).toThrow('--since');
    expect(() => sinceArgument(['--since=yesterday'], {})).toThrow('--since');
    expect(() => sinceArgument([], { SINCE: cursor })).toThrow('SINCE');
  });
});
