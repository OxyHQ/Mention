import { PassThrough } from 'node:stream';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, inArray } from 'drizzle-orm';

/**
 * The purge of a deleted account's content against real rows. It is
 * irreversible, so most of this is what it must NOT remove. The origin and Oxy
 * are the only boundaries stood in for.
 */

const mocks = vi.hoisted(() => ({
  safeFetch: vi.fn(),
  lookupMany: vi.fn(),
  serviceRequest: vi.fn(),
}));

vi.mock('../../../connectors/activitypub/crypto', () => ({
  getPublicKey: vi.fn(async () => ({ keyId: 'https://mention.earth/ap/users/instance#main-key' })),
  signViaOxy: vi.fn(async () => 'signature'),
  signRequest: vi.fn(async () => ({ Signature: 'signature' })),
}));
vi.mock('@oxy.so/core/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@oxy.so/core/server')>()),
  safeFetch: mocks.safeFetch,
  assertSafePublicUrl: vi.fn(async () => ({ ok: true, ip: '93.184.216.34', family: 4 })),
}));
vi.mock('../../../utils/oxyHelpers', () => ({
  getServiceOxyClient: vi.fn(() => ({
    users: { lookupMany: mocks.lookupMany },
    serviceRequest: mocks.serviceRequest,
  })),
}));
vi.mock('../../../services/webshell/postPageEdgePurge', () => ({ purgePostPages: vi.fn() }));

import { PostType } from '@mention/shared-types';
import { clearAdminScriptCursor } from '../../../scripts/lib/adminScriptCursor';
import { createBackfillThrottle } from '../../../scripts/lib/backfillThrottle';
import { purgeOptionsFromEnv } from '../../../scripts/purgeGoneActorContent';
import { closePostgres, connectPostgres, getDb } from '../../../db/postgres';
import { federatedActors } from '../../../db/schema/federation';
import { postTransportCopies } from '../../../db/schema/postContent';
import { posts } from '../../../db/schema/posts';
import {
  actorPostQueries,
  confirmActorGone,
  confirmArchivedRemoteAccount,
  lookupGoneAccount,
  GONE_ACTOR_PURGE_SCRIPT,
  type GoneActorPurgeOptions,
  type OriginAnswer,
  purgeGoneActorContent,
} from '../../../connectors/activitypub/goneActorContentPurge';
import type { RemoteAccountClassifier } from '../../../services/federation/remoteAccountClassifier';
import {
  clearFederationScope,
  federationScope,
  seedActor,
  seedPost,
} from '../../helpers/federationFixtures';
import { scansOfPosts } from '../../helpers/queryPlans';

const scope = federationScope('gone-actor-purge');
const DAY_MS = 24 * 60 * 60 * 1000;
const LONG_AGO = new Date(Date.now() - 30 * DAY_MS);
const LOCAL = scope.user('alice');

const uriOf = (name: string) => `${scope.origin}/users/${name}`;
const GONE = uriOf('gone');

/** Every account whose id starts with this suite's remote prefix is remote. */
const remoteId = (name: string) => scope.user(`remote-${name}`);
const classifyRemote: RemoteAccountClassifier = async (ids) =>
  new Set(ids.filter((id) => id.startsWith('oxy-remote-')));

const gone: OriginAnswer = { verdict: 'gone', detail: '410' };
const confirmGone = vi.fn(async (_uri: string): Promise<OriginAnswer> => gone);
/** Oxy lists nobody for the account it archived: what a tombstoned actor's looks like. */
const lookupAccount = vi.fn(async (_id: string) => 'unlisted' as const);
const confirmArchivedAccount = vi.fn(async (id: string) => id.startsWith('oxy-remote-'));

async function tombstoned(name: string, overrides: Record<string, unknown> = {}) {
  return seedActor(scope, {
    username: name,
    uri: uriOf(name),
    oxyUserId: remoteId(name),
    suspended: true,
    updatedAt: LONG_AGO,
    ...overrides,
  });
}

function postBy(name: string, n: number, overrides: Parameters<typeof seedPost>[1] = {}) {
  return seedPost(scope, {
    oxyUserId: remoteId(name),
    federation: { activityId: `${uriOf(name)}/statuses/${n}`, actorUri: uriOf(name) },
    ...overrides,
  });
}

async function surviving(ids: string[]): Promise<string[]> {
  const rows = await getDb().select({ id: posts.id }).from(posts).where(inArray(posts.id, ids));
  return ids.filter((id) => rows.some((row) => row.id === id));
}

/** Scoped to this suite's actors: the walk is otherwise the whole actor table. */
function purge(names: string[], options: GoneActorPurgeOptions = {}) {
  return purgeGoneActorContent({
    actorUris: names.map(uriOf),
    ignoreCursor: true,
    classifyRemote,
    confirmGone,
    lookupAccount,
    confirmArchivedAccount,
    ...options,
  });
}

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(async () => {
  await clearFederationScope(scope);
  await clearAdminScriptCursor(GONE_ACTOR_PURGE_SCRIPT, 'actors');
  confirmGone.mockReset();
  confirmGone.mockResolvedValue(gone);
  lookupAccount.mockClear();
  confirmArchivedAccount.mockClear();
  mocks.safeFetch.mockReset();
  mocks.lookupMany.mockReset();
  mocks.serviceRequest.mockReset();
});

afterEach(async () => {
  await clearFederationScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

describe('the confirmation a live run needs', () => {
  it('is a dry run unless DRY_RUN is exactly false', () => {
    expect(purgeOptionsFromEnv({}).dryRun).toBe(true);
    expect(purgeOptionsFromEnv({ DRY_RUN: 'no' }).dryRun).toBe(true);
    expect(purgeOptionsFromEnv({ DRY_RUN: '' }).dryRun).toBe(true);
  });

  it('refuses a PURGE_ACTOR_URI that is set but names no actor, dry or live', () => {
    for (const PURGE_ACTOR_URI of ['', '   ', 'gone']) {
      expect(() => purgeOptionsFromEnv({ PURGE_ACTOR_URI })).toThrow(/not an actor URL/);
      expect(() =>
        purgeOptionsFromEnv({
          DRY_RUN: 'false',
          CONFIRM_ADMIN_MUTATION: GONE_ACTOR_PURGE_SCRIPT,
          PURGE_ACTOR_URI,
        }),
      ).toThrow(/not an actor URL/);
    }
    expect(purgeOptionsFromEnv({}).actorUris).toBeUndefined();
  });

  it('refuses a live run that does not name the script', () => {
    expect(() => purgeOptionsFromEnv({ DRY_RUN: 'false' })).toThrow(/refusing/);
    expect(() =>
      purgeOptionsFromEnv({ DRY_RUN: 'false', CONFIRM_ADMIN_MUTATION: 'repairPostCounters' }),
    ).toThrow(/refusing/);
    expect(
      purgeOptionsFromEnv({
        DRY_RUN: 'false',
        CONFIRM_ADMIN_MUTATION: GONE_ACTOR_PURGE_SCRIPT,
        PURGE_ACTOR_URI: GONE,
      }),
    ).toMatchObject({ dryRun: false, actorUris: [GONE], ignoreCursor: true });
  });
});

describe('what the origin has to answer', () => {
  function answers(status: number, body: unknown = {}) {
    mocks.safeFetch.mockImplementation(async () => {
      const stream = new PassThrough();
      stream.end(JSON.stringify(body));
      return {
        response: stream,
        status,
        headers: { 'content-type': 'application/activity+json' },
      };
    });
  }

  it('takes a 410, or a Tombstone naming the actor, as gone', async () => {
    answers(410);
    expect(await confirmActorGone(GONE)).toEqual({ verdict: 'gone', detail: '410' });
    answers(200, { id: GONE, type: 'Tombstone' });
    expect(await confirmActorGone(GONE)).toEqual({ verdict: 'gone', detail: 'tombstone' });
  });

  it('takes a served actor document as alive, suspended or not', async () => {
    answers(200, { id: GONE, type: 'Person', suspended: true });
    expect((await confirmActorGone(GONE)).verdict).toBe('alive');
  });

  for (const status of [301, 302, 401, 403, 404, 429, 500, 502, 503]) {
    it(`confirms nothing on ${status}`, async () => {
      answers(status);
      expect((await confirmActorGone(GONE)).verdict).toBe('unconfirmed');
    });
  }

  it('confirms nothing on a network failure, another id or a body that is not JSON', async () => {
    mocks.safeFetch.mockRejectedValue(new Error('timeout'));
    expect((await confirmActorGone(GONE)).verdict).toBe('unconfirmed');
    answers(200, { id: uriOf('someone-else'), type: 'Tombstone' });
    expect((await confirmActorGone(GONE)).verdict).toBe('unconfirmed');
    mocks.safeFetch.mockImplementation(async () => {
      const stream = new PassThrough();
      stream.end('<html></html>');
      return { response: stream, status: 200, headers: { 'content-type': 'text/html' } };
    });
    expect((await confirmActorGone(GONE)).verdict).toBe('unconfirmed');
  });

  it('confirms nothing from an answer too large to read, whatever its status', async () => {
    const huge = { id: GONE, type: 'Tombstone', summary: 'x'.repeat(3 * 1024 * 1024) };
    for (const status of [200, 410]) {
      answers(status, huge);
      expect((await confirmActorGone(GONE)).verdict).toBe('unconfirmed');
    }
  });

  it('never asks about one of our own actors', async () => {
    expect((await confirmActorGone('https://mention.earth/ap/users/alice')).verdict).toBe(
      'unconfirmed',
    );
    expect(mocks.safeFetch).not.toHaveBeenCalled();
  });
});

describe('proving the account behind a gone actor is remote', () => {
  const id = 'oxy-remote-x';
  const lists = (found: unknown[], failed: string[] = []) =>
    mocks.lookupMany.mockResolvedValue({ found, missing: [], failed });

  it("reads Oxy's answer, and treats a failed read as unknown", async () => {
    lists([{ id, type: 'federated' }]);
    expect(await lookupGoneAccount(id)).toBe('remote');
    lists([{ id, type: 'local' }]);
    expect(await lookupGoneAccount(id)).toBe('local');
    lists([]);
    expect(await lookupGoneAccount(id)).toBe('unlisted');
    // Another account answering for a merged id is not this account.
    lists([{ id: 'someone-else', type: 'federated' }]);
    expect(await lookupGoneAccount(id)).toBe('unlisted');
    lists([], [id]);
    expect(await lookupGoneAccount(id)).toBe('unknown');
  });

  it('takes only an accepted actor-gone report as proof for an unlisted one', async () => {
    mocks.serviceRequest.mockResolvedValue({ oxyUserId: id, alreadyArchived: true });
    expect(await confirmArchivedRemoteAccount(id)).toBe(true);
    expect(mocks.serviceRequest).toHaveBeenCalledWith('POST', '/federation/actor-gone', {
      oxyUserId: id,
    });
    for (const status of [404, 409, 503]) {
      mocks.serviceRequest.mockRejectedValue(Object.assign(new Error('refused'), { status }));
      expect(await confirmArchivedRemoteAccount(id)).toBe(false);
    }
  });
});

describe('a dry run', () => {
  it('is the default, counts what would go and stay, and writes nothing', async () => {
    await tombstoned('gone');
    const first = await postBy('gone', 1);
    const second = await postBy('gone', 2);
    const mine = await seedPost(scope, { oxyUserId: LOCAL, parentPostId: first.id });

    const report = await purge(['gone']);

    expect(report).toMatchObject({
      dryRun: true,
      actorsConfirmedGone: 1,
      actorsAccountPending: 1,
      posts: { matched: 2, deletable: 2, deleted: 0 },
      repliesKept: 1,
    });
    expect(await surviving([first.id, second.id, mine.id])).toHaveLength(3);
    // Reporting an actor gone is a write: a dry run never does it.
    expect(confirmArchivedAccount).not.toHaveBeenCalled();
  });

  it('says when it saw only part of an actor', async () => {
    await tombstoned('gone');
    for (let n = 1; n <= 3; n += 1) await postBy('gone', n);

    const report = await purge(['gone'], { previewPostsPerActor: 2 });

    expect(report).toMatchObject({ truncatedActors: 1, posts: { matched: 2 } });
  });
});

describe('what a dry run previews', () => {
  it('starts where the next live run would, and leaves the cursor alone', async () => {
    await tombstoned('one');
    await tombstoned('two');
    await postBy('one', 1);
    await postBy('two', 1);
    const run = (options: GoneActorPurgeOptions) =>
      purge(['one', 'two'], { ignoreCursor: false, actorLimit: 1, ...options });
    const live = await run({ dryRun: false });
    confirmGone.mockClear();

    const preview = await run({});
    const again = await run({});

    expect(preview.resumedFrom).toBe(live.cursor);
    expect(again).toEqual(preview);
    expect(preview.posts.deletable).toBe(1);
    // The actor the preview showed is the one the next live run takes.
    const [previewed] = confirmGone.mock.calls[0];
    confirmGone.mockClear();
    await run({ dryRun: false });
    expect(confirmGone.mock.calls[0][0]).toBe(previewed);
  });

  it('can look from the beginning without forgetting the cursor', async () => {
    await tombstoned('one');
    await postBy('one', 1);
    const run = (options: GoneActorPurgeOptions) =>
      purge(['one'], { ignoreCursor: false, ...options });
    await run({ dryRun: false, actorLimit: 1 });

    const restarted = await run({ resetCursor: true });

    expect(restarted.resumedFrom).toBeNull();
    expect(restarted.actorsScanned).toBe(1);
    expect((await run({})).resumedFrom).not.toBeNull();
  });
});

describe('a live run', () => {
  it("removes a gone actor's posts and reposts, keeping local replies and counters right", async () => {
    await tombstoned('gone');
    const original = await postBy('gone', 1);
    const mine = await seedPost(scope, { oxyUserId: LOCAL, parentPostId: original.id });
    const target = await seedPost(scope, { oxyUserId: LOCAL });
    const boost = await postBy('gone', 2, {
      type: PostType.REPOST,
      content: {},
      boostOf: target.id,
    });

    const report = await purge(['gone'], { dryRun: false });

    expect(report.posts.deleted).toBe(2);
    expect(await surviving([original.id, boost.id, mine.id, target.id])).toEqual([
      mine.id,
      target.id,
    ]);
    const [counted] = await getDb()
      .select({ reposts: posts.statsRepostsCount })
      .from(posts)
      .where(eq(posts.id, target.id));
    expect(counted.reposts).toBe(0);
  });

  it('reaches legacy posts stored with no actor URI', async () => {
    await tombstoned('gone');
    const legacy = await seedPost(scope, {
      oxyUserId: remoteId('gone'),
      federation: { activityId: `${GONE}/statuses/legacy` },
    });
    const elsewhere = await seedPost(scope, {
      oxyUserId: remoteId('gone'),
      federation: { activityId: `${uriOf('other')}/statuses/legacy` },
    });

    await purge(['gone'], { dryRun: false });

    expect(await surviving([legacy.id, elsewhere.id])).toEqual([elsewhere.id]);
  });

  const spared: Array<[string, Record<string, unknown>, OriginAnswer]> = [
    ['is alive at its origin', {}, { verdict: 'alive', detail: '200' }],
    ['has an unreachable origin', {}, { verdict: 'unconfirmed', detail: 'unreachable' }],
    ['answers 404', {}, { verdict: 'unconfirmed', detail: 'http-404' }],
    ['is not tombstoned', { suspended: false }, gone],
    ['was tombstoned too recently', { updatedAt: new Date() }, gone],
    ['moved', { movedTo: uriOf('new') }, gone],
    ['belongs to an account here', { oxyUserId: LOCAL }, gone],
  ];
  for (const [why, actor, answer] of spared) {
    it(`removes nothing of an actor that ${why}`, async () => {
      await tombstoned('gone', actor);
      const post = await postBy('gone', 1);
      confirmGone.mockResolvedValue(answer);

      const report = await purge(['gone'], { dryRun: false });

      expect(report.posts.deleted).toBe(0);
      expect(await surviving([post.id])).toEqual([post.id]);
    });
  }

  it('keeps a post an account here authors or co-authors', async () => {
    await tombstoned('gone');
    const adopted = await postBy('gone', 1, { oxyUserId: LOCAL });
    const shared = await postBy('gone', 2, {
      authorship: [
        { oxyUserId: remoteId('gone'), role: 'owner', status: 'accepted' },
        { oxyUserId: LOCAL, role: 'collaborator', status: 'accepted' },
      ],
    });
    const plain = await postBy('gone', 3);

    const report = await purge(['gone'], { dryRun: false, batchSize: 1 });

    expect(report.posts).toMatchObject({ deleted: 1, keptLocalAuthor: 2 });
    expect(await surviving([adopted.id, shared.id, plain.id])).toEqual([adopted.id, shared.id]);
  });

  it('keeps a post another transport also delivered', async () => {
    await tombstoned('gone');
    const merged = await postBy('gone', 1);
    await getDb()
      .insert(postTransportCopies)
      .values({
        objectUri: `${uriOf('mirror')}/statuses/1`,
        postId: merged.id,
        actorUri: uriOf('mirror'),
        facts: { text: 'a post', media: [], sensitive: false } as never,
      });

    const report = await purge(['gone'], { dryRun: false });

    expect(report.posts).toMatchObject({ deleted: 0, keptOtherTransport: 1 });
    expect(await surviving([merged.id])).toEqual([merged.id]);
  });

  it('stops at its post limit and finishes the same actor on the next run', async () => {
    await tombstoned('gone');
    const ids: string[] = [];
    for (let n = 1; n <= 3; n += 1) ids.push((await postBy('gone', n)).id);
    const run = () =>
      purge(['gone'], { dryRun: false, ignoreCursor: false, postLimit: 2, batchSize: 2 });

    const first = await run();
    expect(first).toMatchObject({ postLimitReached: true, posts: { deleted: 2 } });
    expect(await surviving(ids)).toHaveLength(1);

    const second = await run();
    expect(second).toMatchObject({ passCompleted: true, posts: { deleted: 1 } });
    expect(await surviving(ids)).toHaveLength(0);
  });

  it('resumes after the last actor it finished, and a new pass asks again', async () => {
    await tombstoned('one');
    await tombstoned('two');
    await postBy('one', 1);
    await postBy('two', 1);
    const run = () => purge(['one', 'two'], { dryRun: false, ignoreCursor: false, actorLimit: 1 });
    confirmGone.mockResolvedValue({ verdict: 'unconfirmed', detail: 'unreachable' });

    await run();
    await run();
    const done = await run();

    expect(done.passCompleted).toBe(true);
    expect(new Set(confirmGone.mock.calls.map(([uri]) => uri))).toEqual(
      new Set([uriOf('one'), uriOf('two')]),
    );
    expect(confirmGone).toHaveBeenCalledTimes(2);

    confirmGone.mockResolvedValue(gone);
    const again = await run();
    expect(again).toMatchObject({ actorsScanned: 1, posts: { deleted: 1 } });
  });

  for (const [why, answer] of [
    ['Oxy lists as local', 'local'],
    ['Oxy cannot be asked about', 'unknown'],
  ] as const) {
    it(`removes nothing of an actor whose account ${why}`, async () => {
      await tombstoned('gone');
      const post = await postBy('gone', 1);

      const report = await purge(['gone'], {
        dryRun: false,
        lookupAccount: async () => answer,
      });

      expect(report.actorsKept).toEqual({ [`account-${answer}`]: 1 });
      expect(await surviving([post.id])).toEqual([post.id]);
      expect(confirmArchivedAccount).not.toHaveBeenCalled();
    });
  }

  it('removes nothing when Oxy refuses to confirm an unlisted account', async () => {
    await tombstoned('gone');
    const post = await postBy('gone', 1);

    const report = await purge(['gone'], {
      dryRun: false,
      confirmArchivedAccount: async () => false,
    });

    expect(report.actorsKept).toEqual({ 'account-unconfirmed': 1 });
    expect(await surviving([post.id])).toEqual([post.id]);
  });

  it('never reports an account gone before its origin confirmed it', async () => {
    await tombstoned('gone');
    await postBy('gone', 1);
    confirmGone.mockResolvedValue({ verdict: 'unconfirmed', detail: 'http-503' });

    await purge(['gone'], { dryRun: false });

    expect(lookupAccount).not.toHaveBeenCalled();
    expect(confirmArchivedAccount).not.toHaveBeenCalled();
  });

  it("removes the actor's own thread, and sweeps nobody else's reply along", async () => {
    await tombstoned('gone');
    const first = await postBy('gone', 1);
    const continuation = await postBy('gone', 2, { parentPostId: first.id });
    const stranger = await postBy('stranger', 1, { parentPostId: first.id });

    const report = await purge(['gone'], { dryRun: false, batchSize: 1 });

    expect(report).toMatchObject({ posts: { deleted: 2 }, repliesKept: 1 });
    expect(await surviving([first.id, continuation.id, stranger.id])).toEqual([stranger.id]);
  });

  it("keeps the actor's own reply that an account here co-authors, parent or not", async () => {
    await tombstoned('gone');
    const first = await postBy('gone', 1);
    const shared = await postBy('gone', 2, {
      parentPostId: first.id,
      authorship: [
        { oxyUserId: remoteId('gone'), role: 'owner', status: 'accepted' },
        { oxyUserId: LOCAL, role: 'collaborator', status: 'accepted' },
      ],
    });

    await purge(['gone'], { dryRun: false });

    expect(await surviving([first.id, shared.id])).toEqual([shared.id]);
  });

  it('refuses a tombstone age under a day', async () => {
    await expect(purge(['gone'], { minTombstoneAgeDays: 0 })).rejects.toThrow(/under 1 day/);
  });
});

describe('the throttle', () => {
  it('does not count time spent asking an origin as a slow batch', async () => {
    let clock = 0;
    const slept: number[] = [];
    const throttle = createBackfillThrottle({
      script: GONE_ACTOR_PURGE_SCRIPT,
      pauseMs: 0,
      env: { BACKFILL_WINDOW_UTC: 'always' },
      config: { slowCeilingMs: 5_000, maxConsecutiveSlow: 1 },
      now: () => clock,
      sleep: async (ms) => {
        slept.push(ms);
      },
    });

    await throttle.beforeBatch();
    await throttle.outsideBatch(async () => {
      clock += 60_000;
    });
    await expect(throttle.beforeBatch()).resolves.toBeUndefined();
    expect(slept).toEqual([]);
  });
});

describe('the post reads', () => {
  it('are driven by indexes, never a scan of posts', async () => {
    const actor = { id: 'x', uri: GONE, oxyUserId: remoteId('gone') };
    const { stamped, legacy } = actorPostQueries(actor, 25);

    for (const query of [stamped, legacy]) {
      expect(query).not.toBeNull();
      const scans = await scansOfPosts(query!.getSQL());
      expect(scans.length).toBeGreaterThan(0);
      expect(scans).not.toContain('Seq Scan');
    }
  });
});
