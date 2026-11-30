/**
 * The quality store over real rows: what is written, what is not, what each
 * switch changes, the quiet-hours review and the signals. Every body is
 * synthetic.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, inArray, like, or, sql } from 'drizzle-orm';
import { MtnConfig, PostType } from '@mention/shared-types';
import type { MediaItem } from '@mention/shared-types';

vi.mock('../utils/redis', () => ({
  getRedisClient: () => ({
    isReady: false,
    get: vi.fn(async () => null),
    mGet: vi.fn(async (keys: string[]) => keys.map(() => null)),
    setEx: vi.fn(async () => 'OK'),
    del: vi.fn(async () => 0),
    eval: vi.fn(async () => 1),
  }),
  closeRedisConnection: vi.fn(async () => undefined),
  reportRedisConnectionFailure: vi.fn(),
}));

/** `failing` fails every bounded statement; `failingBudgetMs` only those given that budget. */
const database = vi.hoisted(() => ({
  failing: false,
  failingBudgetMs: undefined as number | undefined,
}));
vi.mock('../utils/withStatementTimeout', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../utils/withStatementTimeout')>();
  return {
    ...actual,
    withStatementTimeout: (...args: Parameters<typeof actual.withStatementTimeout>) =>
      database.failing || database.failingBudgetMs === args[0]
        ? Promise.reject(new Error('database unavailable'))
        : actual.withStatementTimeout(...args),
  };
});

import { config } from '../config';
import { closePostgres, connectPostgres, getDb } from '../db/postgres';
import {
  accountsDueForReviewQuery,
  writeAccountNotes,
} from '../db/quality/accountQualityRepository';
import { recordQualitySignal, revokeQualitySignal } from '../db/quality/qualitySignalRepository';
import { deletePostRecord } from '../db/posts/postRepository';
import type { PostRecordInput } from '../db/posts/postRecord';
import { accountQuality, postQuality, qualitySignals } from '../db/schema/quality';
import {
  forgetAuthorImageHistory,
  loadAuthorImageHistories,
} from '../services/quality/store/accountHistory';
import {
  accountNoteWriter,
  findStoredHistories,
  resetStoredNoteReads,
  writeAccountReadings,
} from '../services/quality/store/accountNoteStore';
import { AccountQualityReviewJob } from '../services/quality/store/accountReviewJob';
import { qualityExportRecords } from '../services/quality/store/exportRecords';
import { QUALITY_STORE_LIMITS } from '../services/quality/store/limits';
import {
  observePostVerdicts,
  postVerdictWriter,
  resetPostVerdictStore,
  type RuleObservation,
  writeObservations,
} from '../services/quality/store/postVerdictStore';
import { metrics } from '../utils/metrics';
import { clearPostScope, postScope, seedPost, seedPosts } from './helpers/postFixtures';
import { scansOfPosts } from './helpers/queryPlans';

const scope = postScope('quality-store');
const author = (label: string) => scope.user(label);
const quality = config.quality as unknown as {
  store: 'off' | 'shadow' | 'enforce';
  accountReview: boolean;
};
const { revision } = MtnConfig.feed.recommendationQuality;
const DAY_MS = 24 * 60 * 60 * 1000;

const IMAGE: MediaItem = { id: 'quality-store-image', type: 'image' };
const image = (owner: string): Partial<PostRecordInput> => ({
  oxyUserId: owner,
  type: PostType.IMAGE,
  content: { variants: [{ source: 'author', text: '', tag: 'en' }], media: [IMAGE] },
});
const written = (owner: string): Partial<PostRecordInput> => ({
  oxyUserId: owner,
  content: {
    variants: [
      {
        source: 'author',
        text: 'A long enough sentence that somebody actually wrote about their own morning walk',
        tag: 'en',
      },
    ],
  },
});
const farmPosts = (owner: string) =>
  seedPosts(
    scope,
    Array.from({ length: 6 }, () => image(owner)),
  );

const touched = { posts: new Set<string>() };
async function post(owner = author('writer')): Promise<string> {
  const { id } = await seedPost(scope, written(owner));
  touched.posts.add(id);
  return id;
}

const rules = (broke: RuleObservation['broke']): RuleObservation => ({
  applied: ['broken_body', 'hashtag_stuffing', 'image_farm'],
  broke,
});

/** Observe and write now, as if this task had never seen these posts. */
async function record(observations: Array<[string, RuleObservation]>): Promise<void> {
  resetPostVerdictStore(observations.map(([id]) => id));
  observePostVerdicts(new Map(observations));
  await postVerdictWriter.flush();
}

const verdicts = (postIds: string[]) =>
  getDb()
    .select()
    .from(postQuality)
    .where(inArray(postQuality.postId, postIds))
    .orderBy(postQuality.postId);

const notes = async () =>
  getDb()
    .select()
    .from(accountQuality)
    .where(like(accountQuality.oxyUserId, `${author('')}%`))
    .orderBy(accountQuality.oxyUserId);
const note = async (owner: string) => (await notes()).find((row) => row.oxyUserId === owner);

async function holdNote(
  owner: string,
  ageMs: number,
  counts = { sample: 10, shortCaptionImages: 10, junk: 10 },
): Promise<Date> {
  const reviewedAt = new Date(Date.now() - ageMs);
  await getDb()
    .insert(accountQuality)
    .values({ oxyUserId: owner, ...counts, revision, reviewedAt });
  return reviewedAt;
}

async function history(owner: string) {
  forgetAuthorImageHistory([owner]);
  return (await loadAuthorImageHistories([owner])).get(owner);
}

async function clear(): Promise<void> {
  const mine = `${author('')}%`;
  await getDb().delete(accountQuality).where(like(accountQuality.oxyUserId, mine));
  await getDb()
    .delete(qualitySignals)
    .where(or(like(qualitySignals.sourceRef, mine), like(qualitySignals.subjectOxyUserId, mine)));
  await clearPostScope(scope);
}

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(async () => {
  quality.store = 'shadow';
  quality.accountReview = true;
  database.failing = false;
  database.failingBudgetMs = undefined;
  accountNoteWriter.reset();
  postVerdictWriter.reset();
  await clear();
  metrics.reset();
});

afterEach(() => {
  quality.store = 'off';
});

afterAll(async () => {
  await clear();
  await closePostgres();
});

describe('post verdicts', () => {
  it('writes nothing with the store off', async () => {
    quality.store = 'off';
    const id = await post();
    await record([[id, rules('image_farm')]]);
    expect(await verdicts([id])).toEqual([]);
  });

  it('keeps a row for a rejected post and none for one that passes', async () => {
    const [junk, fine] = [await post(), await post()];
    await record([
      [junk, rules('hashtag_stuffing')],
      [fine, rules(undefined)],
    ]);
    expect(await verdicts([junk, fine])).toEqual([
      expect.objectContaining({
        postId: junk,
        judge: 'rules',
        verdict: 'junk',
        reason: 'hashtag_stuffing',
        revision,
      }),
    ]);
  });

  it('writes a verdict already held nowhere, and rewrites a changed one', async () => {
    const id = await post();
    await record([[id, rules('image_farm')]]);
    const [first] = await verdicts([id]);

    metrics.reset();
    await record([[id, rules('image_farm')]]);
    expect(await verdicts([id])).toEqual([first]);
    expect(
      metrics.getCounter('quality_store_writes_total', { table: 'post_quality', op: 'upsert' }),
    ).toBe(0);

    await record([[id, rules('broken_body')]]);
    expect((await verdicts([id]))[0].reason).toBe('broken_body');
  });

  it('does not look a remembered post up again', async () => {
    const id = await post();
    await record([[id, rules('image_farm')]]);
    await getDb().delete(postQuality).where(eq(postQuality.postId, id));

    observePostVerdicts(new Map([[id, rules('image_farm')]]));
    await postVerdictWriter.flush();
    expect(await verdicts([id])).toEqual([]);
  });

  it('removes a row once the post passes the rule that made it, and no other', async () => {
    const [farm, spam, old] = [await post(), await post(), await post()];
    await getDb()
      .insert(postQuality)
      .values(
        [
          { postId: farm, reason: 'image_farm', revision },
          { postId: spam, reason: 'confident_spam', revision },
          { postId: old, reason: 'confident_spam', revision: revision - 1 },
        ].map((row) => ({
          ...row,
          judge: 'rules' as const,
          verdict: 'junk' as const,
          judgedAt: new Date(),
        })),
      );
    // Another judge's row is never the rules' to remove.
    await getDb().insert(postQuality).values({
      postId: farm,
      judge: 'vision',
      verdict: 'keep',
      revision: 1,
      judgedAt: new Date(),
    });

    await record([farm, spam, old].map((id) => [id, rules(undefined)]));

    expect((await verdicts([farm, spam, old])).map((row) => [row.postId, row.judge])).toEqual(
      [
        [farm, 'vision'],
        [spam, 'rules'],
      ].sort(),
    );
  });

  it('stores the others when one post is already gone', async () => {
    const id = await post();
    await record([
      ['00000000-quality-store-gone', rules('image_farm')],
      [id, rules('image_farm')],
    ]);
    expect((await verdicts([id, '00000000-quality-store-gone'])).map((row) => row.postId)).toEqual([
      id,
    ]);
  });

  it('refuses a default verdict from the rules', async () => {
    const id = await post();
    await expect(
      getDb()
        .insert(postQuality)
        .values({ postId: id, judge: 'rules', verdict: 'keep', revision, judgedAt: new Date() }),
    ).rejects.toMatchObject({ cause: { constraint_name: 'post_quality_rules_exception_check' } });
  });

  it('goes with its post, and so do the signals on it', async () => {
    const id = await post();
    await record([[id, rules('image_farm')]]);
    await recordQualitySignal({
      source: 'jury',
      sourceRef: author('case-gone'),
      verdict: 'junk',
      postId: id,
    });

    await deletePostRecord(id, undefined);

    expect(await verdicts([id])).toEqual([]);
    expect(
      await getDb().select().from(qualitySignals).where(eq(qualitySignals.postId, id)),
    ).toEqual([]);
  });
});

describe('the post verdict budget', () => {
  it('remembers only what it wrote or found already held', async () => {
    const [first, second] = [await post(), await post()];
    resetPostVerdictStore([first, second]);
    const observed = new Map([
      [first, rules('image_farm')],
      [second, rules('image_farm')],
    ]);
    expect(await writeObservations(observed, 1)).toEqual({ written: 1, overBudget: 1 });
    expect(await verdicts([first, second])).toHaveLength(1);

    // The one left unwritten is taken up the next time it is observed.
    observePostVerdicts(observed);
    await postVerdictWriter.flush();
    expect(await verdicts([first, second])).toHaveLength(2);
  });
});

describe('account notes', () => {
  it('notes an account when its history is first needed, with the store on', async () => {
    const farm = author('farm');
    await farmPosts(farm);

    expect(await history(farm)).toEqual({ sample: 6, shortCaptionImages: 6 });
    expect(await note(farm)).toBeUndefined();
    await accountNoteWriter.flush();

    expect(await note(farm)).toMatchObject({
      sample: 6,
      shortCaptionImages: 6,
      junk: 6,
      revision,
    });
  });

  it('answers the same history and writes nothing with the store off', async () => {
    quality.store = 'off';
    const farm = author('farm');
    await farmPosts(farm);

    expect(await history(farm)).toEqual({ sample: 6, shortCaptionImages: 6 });
    await accountNoteWriter.flush();
    expect(await notes()).toEqual([]);
  });

  it('keeps no note for a new account, and removes one that fell below the sample', async () => {
    const newcomer = author('newcomer');
    await seedPosts(scope, [image(newcomer), image(newcomer)]);
    await history(newcomer);
    await accountNoteWriter.flush();
    expect(await note(newcomer)).toBeUndefined();

    await holdNote(newcomer, QUALITY_STORE_LIMITS.accountNotes.maxAgeMs);
    await writeAccountReadings(
      new Map([[newcomer, { sample: 2, shortCaptionImages: 2, junk: 0, readAt: new Date() }]]),
      'demand',
    );
    expect(await note(newcomer)).toBeUndefined();
  });

  const drift = (farmChanged: 'true' | 'false') =>
    metrics.getCounter('quality_account_note_drift_total', { farm_changed: farmChanged });

  it('leaves a note enforce would trust alone, and counts every reading that disagrees', async () => {
    const owner = author('drifted');
    await seedPosts(scope, [written(owner)]);
    // Held as a farm; its posts now say otherwise.
    const reviewedAt = await holdNote(owner, QUALITY_STORE_LIMITS.accountNotes.maxAgeMs - DAY_MS);

    for (let reading = 0; reading < 3; reading += 1) {
      await history(owner);
      await accountNoteWriter.flush();
    }

    expect((await note(owner))?.reviewedAt).toEqual(reviewedAt);
    expect(drift('true')).toBe(3);
    expect(drift('false')).toBe(0);
  });

  it('counts a reading that agrees with the note held', async () => {
    const farm = author('farm');
    await farmPosts(farm);
    await holdNote(farm, 60_000, { sample: 6, shortCaptionImages: 6, junk: 6 });

    await history(farm);
    await accountNoteWriter.flush();

    expect(drift('false')).toBe(1);
    expect(drift('true')).toBe(0);
  });

  it('replaces a note enforce would no longer trust, and does not count it', async () => {
    const farm = author('farm');
    await farmPosts(farm);
    await holdNote(farm, QUALITY_STORE_LIMITS.accountNotes.maxAgeMs, {
      sample: 10,
      shortCaptionImages: 0,
      junk: 0,
    });

    await history(farm);
    await accountNoteWriter.flush();

    expect(await note(farm)).toMatchObject({ sample: 6, shortCaptionImages: 6 });
    expect(drift('true') + drift('false')).toBe(0);
  });

  it('writes no more rows than it is given room for, and says how many waited', async () => {
    const [first, second] = [author('room-1'), author('room-2')];
    await farmPosts(first);
    await farmPosts(second);
    const reading = { sample: 6, shortCaptionImages: 6, junk: 6, readAt: new Date() };

    expect(
      await writeAccountReadings(
        new Map([
          [first, reading],
          [second, reading],
        ]),
        'demand',
        1,
      ),
    ).toEqual({ written: 1, overBudget: 1 });
  });

  it('goes on reading posts under enforce when the notes cannot be read', async () => {
    const farm = author('farm');
    const other = author('other-farm');
    await farmPosts(farm);
    await farmPosts(other);
    quality.store = 'enforce';
    database.failingBudgetMs = QUALITY_STORE_LIMITS.accountNotes.readTimeoutMs;
    const expected = { sample: 6, shortCaptionImages: 6 };

    forgetAuthorImageHistory([farm, other]);
    expect((await loadAuthorImageHistories([farm])).get(farm)).toEqual(expected);
    // Neither the posts read nor the next author's rests because the notes failed.
    expect((await loadAuthorImageHistories([other])).get(other)).toEqual(expected);
  });

  it('counts note reads that fail together as one rest', async () => {
    const farm = author('farm');
    await farmPosts(farm);
    await holdNote(farm, 0);
    quality.store = 'enforce';
    resetStoredNoteReads();
    database.failingBudgetMs = QUALITY_STORE_LIMITS.accountNotes.readTimeoutMs;
    await Promise.all(Array.from({ length: 6 }, () => findStoredHistories([farm])));
    database.failingBudgetMs = undefined;

    expect((await findStoredHistories([farm])).size).toBe(0);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + QUALITY_STORE_LIMITS.backoff.baseMs + 1);
    try {
      expect((await findStoredHistories([farm])).has(farm)).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('never names an account again once its posts are gone', async () => {
    const erased = author('erased');
    await writeAccountReadings(
      new Map([[erased, { sample: 9, shortCaptionImages: 9, junk: 9, readAt: new Date() }]]),
      'demand',
    );
    expect(await notes()).toEqual([]);
  });

  it('never replaces a newer note with an older reading', async () => {
    const farm = author('farm');
    await farmPosts(farm);
    const reviewedAt = await holdNote(farm, 0);

    await getDb().transaction((tx) =>
      writeAccountNotes(
        [
          {
            oxyUserId: farm,
            sample: 6,
            shortCaptionImages: 0,
            junk: 0,
            revision,
            reviewedAt: new Date(reviewedAt.getTime() - 1000),
          },
        ],
        tx,
      ),
    );
    expect((await note(farm))?.shortCaptionImages).toBe(10);
  });

  it('answers from a fresh note under enforce alone', async () => {
    const owner = author('noted');
    await seedPosts(scope, [written(owner)]);
    await holdNote(owner, DAY_MS);
    const fromPosts = { sample: 1, shortCaptionImages: 0 };

    expect(await history(owner)).toEqual(fromPosts);
    quality.store = 'enforce';
    expect(await history(owner)).toEqual({ sample: 10, shortCaptionImages: 10 });
  });

  it('reads the posts under enforce when the note is stale or of other rules', async () => {
    const stale = author('stale');
    const outdated = author('outdated');
    await seedPosts(scope, [written(stale), written(outdated)]);
    await holdNote(stale, QUALITY_STORE_LIMITS.accountNotes.maxAgeMs + 60_000);
    await holdNote(outdated, 0);
    await getDb()
      .update(accountQuality)
      .set({ revision: revision - 1 })
      .where(eq(accountQuality.oxyUserId, outdated));
    quality.store = 'enforce';

    for (const owner of [stale, outdated]) {
      expect(await history(owner)).toEqual({ sample: 1, shortCaptionImages: 0 });
    }
  });
});

describe('the quiet-hours review', () => {
  /** 03:00 UTC today: inside the window, and close enough to now for the ages below. */
  const quiet = () => new Date().setUTCHours(3, 0, 0, 0);
  const due = QUALITY_STORE_LIMITS.accountNotes.reviewAfterMs + 2 * DAY_MS;

  /** An account that was a farm and now writes, with the note of back then. */
  async function reformed(): Promise<string> {
    const owner = author('reformed');
    await seedPosts(
      scope,
      Array.from({ length: 8 }, () => written(owner)),
    );
    await holdNote(owner, due);
    return owner;
  }

  it('does nothing outside its hours, or switched off', async () => {
    const owner = await reformed();
    const job = new AccountQualityReviewJob();

    expect(await job.tick(new Date().setUTCHours(15, 0, 0, 0))).toBe('outside_window');
    quality.accountReview = false;
    expect(await job.tick(quiet())).toBe('disabled');
    quality.accountReview = true;
    quality.store = 'off';
    expect(await job.tick(quiet())).toBe('disabled');
    expect((await note(owner))?.junk).toBe(10);
  });

  it('reads again the notes that weigh against somebody, once they are due', async () => {
    const owner = await reformed();
    const clean = author('clean');
    const fresh = author('fresh');
    await seedPosts(scope, [written(clean), written(fresh)]);
    const cleanAt = await holdNote(clean, due, { sample: 8, shortCaptionImages: 0, junk: 0 });
    const freshAt = await holdNote(fresh, DAY_MS);
    const job = new AccountQualityReviewJob();

    expect(await job.tick(quiet())).toBe('reviewed');

    expect(await note(owner)).toMatchObject({ sample: 8, shortCaptionImages: 0, junk: 0 });
    expect((await note(clean))?.reviewedAt).toEqual(cleanAt);
    expect((await note(fresh))?.reviewedAt).toEqual(freshAt);
    expect(await job.tick(quiet())).toBe('idle');
  });

  it('removes the note of an account with nothing left to read', async () => {
    const owner = author('emptied');
    await holdNote(owner, due);

    expect(await new AccountQualityReviewJob().tick(quiet())).toBe('reviewed');
    expect(await note(owner)).toBeUndefined();
  });

  it('takes one bounded batch per tick', async () => {
    const owners = Array.from(
      { length: QUALITY_STORE_LIMITS.review.accountsPerTick + 3 },
      (_, index) => author(`batch-${index}`),
    );
    for (const owner of owners) await holdNote(owner, due);

    await new AccountQualityReviewJob().tick(quiet());
    expect(await notes()).toHaveLength(3);
  });

  it('rests after a failure', async () => {
    await reformed();
    const job = new AccountQualityReviewJob();
    database.failing = true;

    expect(await job.tick(quiet())).toBe('failed');
    database.failing = false;
    expect(await job.tick(quiet())).toBe('resting');
    expect(await job.tick(quiet() + QUALITY_STORE_LIMITS.backoff.baseMs)).toBe('reviewed');
  });

  it('walks its partial index, and probes posts by owner when writing', async () => {
    const plan = await getDb().transaction(async (tx) => {
      await tx.execute(sql`set local enable_seqscan = off`);
      const query = accountsDueForReviewQuery(
        { reviewedBefore: new Date(), limit: 10, excluding: ['somebody'] },
        tx,
      );
      return tx.execute(sql`explain ${query.getSQL()}`);
    });
    expect(JSON.stringify([...plan])).toContain('account_quality_review_due_idx');
    expect(
      await scansOfPosts(
        sql`select 1 from posts where oxy_user_id = 'a' and visibility = 'public' and status = 'published' limit 1`,
      ),
    ).not.toContain('Seq Scan');
  });
});

describe('signals', () => {
  const subject = author('judged');
  const said = {
    source: 'jury' as const,
    sourceRef: author('case-1'),
    verdict: 'junk' as const,
    subjectOxyUserId: subject,
  };
  const held = () =>
    getDb().select().from(qualitySignals).where(eq(qualitySignals.subjectOxyUserId, subject));

  it('is written once however often it is said, and rewritten when it changes', async () => {
    expect(await recordQualitySignal(said)).toBe(true);
    expect(await recordQualitySignal(said)).toBe(false);
    expect(await recordQualitySignal({ ...said, verdict: 'keep' })).toBe(true);
    expect(await held()).toEqual([expect.objectContaining({ verdict: 'keep', revokedAt: null })]);
  });

  it('is revoked, and can be said again', async () => {
    await recordQualitySignal(said);
    expect(await revokeQualitySignal(said)).toBe(true);
    expect(await revokeQualitySignal(said)).toBe(false);
    expect((await held())[0].revokedAt).toBeInstanceOf(Date);

    expect(await recordQualitySignal(said)).toBe(true);
    expect(await held()).toEqual([expect.objectContaining({ revokedAt: null })]);
  });

  it("keeps each person's own signal, and revokes only that one", async () => {
    const id = await post();
    const wants = (actor: string) => ({
      source: 'viewer' as const,
      sourceRef: id,
      verdict: 'junk' as const,
      postId: id,
      subjectOxyUserId: subject,
      actorOxyUserId: author(actor),
    });
    await recordQualitySignal(wants('first'));
    await recordQualitySignal(wants('second'));

    await revokeQualitySignal(wants('first'));

    expect(
      (await held()).map((row) => [row.actorOxyUserId, row.revokedAt !== null]).sort(),
    ).toEqual([
      [author('first'), true],
      [author('second'), false],
    ]);
  });

  it('needs a subject, and a person exactly when a person said it', async () => {
    const refused = (constraint: string) => ({ cause: { constraint_name: constraint } });
    await expect(
      recordQualitySignal({ ...said, subjectOxyUserId: undefined }),
    ).rejects.toMatchObject(refused('quality_signals_subject_check'));
    await expect(recordQualitySignal({ ...said, source: 'viewer' })).rejects.toMatchObject(
      refused('quality_signals_actor_check'),
    );
    await expect(
      recordQualitySignal({ ...said, actorOxyUserId: author('someone') }),
    ).rejects.toMatchObject(refused('quality_signals_actor_check'));
  });

  it("exports what an account said and what no person said about it, never another's", async () => {
    await holdNote(subject, 0);
    const id = await post(subject);
    await recordQualitySignal(said);
    await recordQualitySignal({
      source: 'viewer',
      sourceRef: id,
      verdict: 'junk',
      postId: id,
      subjectOxyUserId: subject,
      actorOxyUserId: author('stranger'),
    });
    await recordQualitySignal({
      source: 'viewer',
      sourceRef: author('other-post'),
      verdict: 'junk',
      subjectOxyUserId: author('other'),
      actorOxyUserId: subject,
    });

    const records = [];
    for await (const record of qualityExportRecords(subject, 1)) records.push(record);

    const signals = records.filter((record) => record.type === 'qualitySignal');
    expect(
      signals.map((record) => (record.data as { sourceRef: string }).sourceRef).sort(),
    ).toEqual([author('case-1'), author('other-post')].sort());
    expect(records.at(-1)).toMatchObject({ type: 'accountQuality', data: { oxyUserId: subject } });
  });
});
