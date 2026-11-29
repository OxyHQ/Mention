/**
 * The followed share of the historical backfill: a follow reopens a walk that
 * discovery finished short (capped on probation, or skipped), followed accounts
 * are not left behind every account that never ran, and nothing the share writes
 * makes a profile report `pending`. The candidate queries, the actor and follow
 * rows are real (this file has its own database: the job walks the whole table);
 * only the outbox read is mocked, at the connector.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ syncOutboxPostsDetailed: vi.fn() }));

vi.mock('../../../connectors/activitypub/ActivityPubConnector', () => ({
  activityPubConnector: { syncOutboxPostsDetailed: mocks.syncOutboxPostsDetailed },
  isPermanentlyUnavailableOutboxReason: (reason?: string) => reason === 'outbox-http-410',
}));
vi.mock('../../../connectors/atproto/AtprotoConnector', () => ({
  atprotoConnector: { enabled: false, advanceHistoryBackfills: vi.fn(async () => 0) },
}));

import { currentOutboxBackfillStatus } from '../../../connectors/activitypub/outboxSyncCooldown';
import {
  findFollowedBackfillCandidates,
  findOutboxBackfillCandidates,
} from '../../../db/federation/actorRepository';
import { closePostgres, connectPostgres } from '../../../db/postgres';
import { federationJobScheduler } from '../../../services/federation/FederationJobScheduler';
import {
  clearFederationScope,
  federationScope,
  readActor,
  seedActor,
  seedFollow,
} from '../../helpers/federationFixtures';

const scope = federationScope('follow-reopens-backfill');
const HOUR = 60 * 60 * 1000;
const LOCK = 10 * 60 * 1000;
const ago = (ms: number) => new Date(Date.now() - ms);
const outboxOf = (username: string) => `${scope.origin}/users/${username}/outbox`;
const PAGE = `${scope.origin}/outbox-page-2`;

/** One page read, with more behind it. */
const more = {
  shouldStampCooldown: true,
  reachedEnd: false,
  candidateCount: 20,
  nextCursor: { url: PAGE, itemOffset: 0 },
};
const end = { shouldStampCooldown: true, reachedEnd: true, candidateCount: 7 };
const failure = { shouldStampCooldown: false, reason: 'outbox-http-500', candidateCount: 0 };

const seed = (username: string, options: Record<string, unknown> = {}) =>
  seedActor(scope, { username, oxyUserId: scope.user(username), ...options });

/** A backfill discovery finished a day ago, having read `processed` activities. */
const finished = (username: string, processed: number, options: Record<string, unknown> = {}) =>
  seed(username, {
    outboxBackfillStatus: 'complete',
    outboxBackfillOutboxUrl: outboxOf(username),
    outboxBackfillProcessedCount: processed,
    outboxBackfillImportedCount: processed,
    outboxBackfillCompletedAt: ago(24 * HOUR),
    outboxBackfillLastRunAt: ago(24 * HOUR),
    ...options,
  });

const follow = (uri: string, updatedAt: Date = ago(HOUR)) =>
  seedFollow(scope, { remoteActorUri: uri, direction: 'outbound', updatedAt });

/** Accounts the general walk takes first: never run, and longer untouched. */
async function seedStrangers(): Promise<void> {
  for (let index = 0; index < 30; index++) {
    await seed(`stranger${index}`, { updatedAt: ago(48 * HOUR) });
  }
}

/** The status a profile view reads: an empty feed polls on `pending`. */
async function seenByViews(uri: string) {
  const actor = await readActor(uri);
  return actor ? currentOutboxBackfillStatus(actor) : 'no actor';
}

/** The reads of one actor, as `[limit, filtered, cursor]`. */
const readsOf = (uri: string) =>
  mocks.syncOutboxPostsDetailed.mock.calls
    .filter(([actor]) => actor.uri === uri)
    .map(([, options]) => [options.limit, options.filterContent, options.startPageUrl]);

/** What a view would have read while each walk of the watched actor ran. */
let during: unknown[] = [];
let watched: string | undefined;

/** Every outbox read answers `value` from now on. */
function answer(value: Record<string, unknown>): void {
  mocks.syncOutboxPostsDetailed.mockImplementation(async (actor: { uri: string }) => {
    if (actor.uri === watched) during.push(await seenByViews(actor.uri));
    return value;
  });
}

const run = () => federationJobScheduler.syncRecentOutboxBackfills();

const generalCandidates = async () =>
  (await findOutboxBackfillCandidates(new Date(), 1_000)).map((actor) => actor.uri);

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(async () => {
  vi.clearAllMocks();
  during = [];
  watched = undefined;
  answer(end);
  await clearFederationScope(scope);
});

afterAll(async () => {
  await clearFederationScope(scope);
  await closePostgres();
});

describe('a follow and the historical backfill', () => {
  it.each([
    ['capped on probation', 20],
    ['skipped by discovery', 0],
  ])('reads again at once, in full and from the top, an account %s', async (_label, processed) => {
    await seedStrangers();
    const actor = await finished('short', processed);
    await follow(actor.uri);
    expect((await generalCandidates()).slice(0, 10)).not.toContain(actor.uri);

    await run();

    expect(readsOf(actor.uri)).toEqual([[20, false, undefined]]);
    expect((await readActor(actor.uri))?.outboxBackfill).toMatchObject({
      status: 'complete',
      processedCount: 7,
    });

    // Finished after the follow: that follow does not reopen it again.
    await run();
    expect(readsOf(actor.uri)).toHaveLength(1);
  });

  it('stays `complete` while the reopened walk is under way, and resumes from its cursor', async () => {
    const actor = await finished('long', 20);
    await follow(actor.uri);
    watched = actor.uri;
    answer(more);

    for (let index = 0; index < 5; index++) {
      await run();
      expect(await seenByViews(actor.uri)).toBe('complete');
      // A build without the followed share never picks the row up.
      expect(await generalCandidates()).not.toContain(actor.uri);
    }

    expect(during).toEqual(Array(5).fill('complete'));
    expect(readsOf(actor.uri)).toEqual([
      [20, false, undefined],
      ...Array(4).fill([20, false, PAGE]),
    ]);
    const walked = (await readActor(actor.uri))?.outboxBackfill;
    expect(walked).toMatchObject({ status: 'complete', processedCount: 100 });
    expect(walked?.cursorUrl).toBeUndefined();
    await run();
    expect(readsOf(actor.uri)).toHaveLength(5);
  });

  it('keeps a reopened walk owed after failed reads, still `complete`', async () => {
    const actor = await finished('flaky', 20);
    await follow(actor.uri);
    watched = actor.uri;

    answer(failure);
    await run();
    answer(more);
    await run();
    answer(failure);
    await run();
    expect(await seenByViews(actor.uri)).toBe('complete');
    answer(end);
    await run();

    expect(during).toEqual(Array(4).fill('complete'));
    expect(readsOf(actor.uri)).toEqual([
      [20, false, undefined],
      [20, false, undefined],
      [20, false, PAGE],
      [20, false, PAGE],
    ]);
    await run();
    expect(readsOf(actor.uri)).toHaveLength(4);
  });

  it('ends a reopened walk whose outbox is gone, without changing the status', async () => {
    const actor = await finished('gone', 20);
    await follow(actor.uri);
    answer({ ...failure, reason: 'outbox-http-410' });

    await run();
    await run();

    expect(readsOf(actor.uri)).toHaveLength(1);
    expect(await seenByViews(actor.uri)).toBe('complete');
  });

  it.each([
    ['never run', undefined],
    ['failed', 'failed'],
  ])('walks a followed account %s first, never reporting it `pending`', async (_label, status) => {
    await seedStrangers();
    const actor = await seed(
      'waiting',
      status ? { outboxBackfillStatus: status, outboxBackfillOutboxUrl: outboxOf('waiting') } : {},
    );
    await follow(actor.uri);
    watched = actor.uri;

    answer(more);
    await run();
    expect(await seenByViews(actor.uri)).toBe(status);
    answer(end);
    await run();

    expect(during).toEqual([status, status]);
    expect(readsOf(actor.uri).map(([, , cursor]) => cursor)).toEqual([undefined, PAGE]);
    expect(await seenByViews(actor.uri)).toBe('complete');
  });

  it('never turns a moved outbox `pending`', async () => {
    const actor = await seed('moved', {
      outboxBackfillStatus: 'pending',
      outboxBackfillOutboxUrl: `${scope.origin}/old-outbox`,
      outboxBackfillCursorUrl: `${scope.origin}/old-page`,
    });
    await follow(actor.uri);
    watched = actor.uri;
    answer(more);

    await run();

    expect(during).toEqual([undefined]);
    expect(await seenByViews(actor.uri)).toBeUndefined();
    expect(readsOf(actor.uri)).toEqual([[20, false, undefined]]);
  });

  it('leaves alone a full walk, an unfollowed account, a pending follow and an older one', async () => {
    const full = await finished('full', 100);
    await follow(full.uri);
    await finished('unfollowed', 20);
    const pending = await finished('pending', 20);
    await seedFollow(scope, {
      remoteActorUri: pending.uri,
      direction: 'outbound',
      status: 'pending',
      updatedAt: ago(HOUR),
    });
    // Followed before the walk finished: the walk already knew.
    const older = await finished('older', 20);
    await follow(older.uri, ago(48 * HOUR));
    const unavailable = await finished('unavailable', 0, { outboxBackfillStatus: 'unavailable' });
    await follow(unavailable.uri);

    await run();

    expect(mocks.syncOutboxPostsDetailed).not.toHaveBeenCalled();
  });

  it('takes the newest follows first, then whoever has waited longest', async () => {
    const underWay = async (name: string, lastRun: number) => {
      const actor = await finished(name, 20, {
        outboxBackfillCursorUrl: PAGE,
        outboxBackfillLastRunAt: ago(lastRun),
      });
      await follow(actor.uri, ago(48 * HOUR));
      return actor.uri;
    };
    const recent = await underWay('recent', HOUR);
    const stale = await underWay('stale', 5 * HOUR);
    const older = await finished('olderfollow', 20);
    await follow(older.uri, ago(2 * HOUR));
    const newer = await finished('newerfollow', 20);
    await follow(newer.uri, ago(HOUR));

    const ordered = await findFollowedBackfillCandidates(new Date(), {
      fullLimit: 100,
      raceMarginMs: LOCK,
      limit: 10,
    });

    expect(ordered.map((actor) => actor.uri)).toEqual([newer.uri, older.uri, stale, recent]);
  });
});
