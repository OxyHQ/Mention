import { adultSafetyFixture } from '../helpers/adultSafety';
/**
 * `GET /search?type=posts` — the post-search query, against REAL ROWS.
 *
 * ## Why this is a rewrite and not an adaptation
 *
 * The previous version mocked `models/Post` and asserted on the FILTER OBJECT the
 * handler built: `expect(find).toHaveBeenCalledWith({ $text: … })`. That is an
 * assertion about a data structure, and it cannot distinguish a filter that
 * selects the right posts from one that selects none — which is the failure mode
 * that actually ships. Every assertion here names a post that was written in the
 * same test and checks whether search returns it.
 *
 * ## The two properties that are easy to lose in this port
 *
 * **The order is CHRONOLOGICAL, not ranked.** The legacy store's text index on
 * `content.variants.text` was single-field, so every match scored identically
 * and `sort({createdAt:-1,_id:-1})` decided the whole order. Postgres offers
 * `ts_rank`, and adding it — or per-lexeme weights — would silently reorder the
 * wire response for every existing client. `ranks a term-dense post below a
 * newer sparse one` is the test that catches it.
 *
 * **`(created_at DESC, id DESC)` is already a strict total order**, so the
 * keyset needs no third key. What it DOES need is for the id half to work
 * across the cutover: `posts.id` is `text`, holding pre-cutover ObjectId hex
 * next to uuid v7, and `'0' < '6'` means every uuid sorts BELOW every ObjectId.
 * A pagination test seeded with one id shape passes against a broken tie-break,
 * so the walk below seeds both.
 *
 * ## What is stubbed, and why only this
 *
 * Oxy is a foreign HTTP service (`users.byUsername` for `from:`/`to:`,
 * `follows.following` for an `exclude-following` mute), so it is a stub.
 * `PostHydrationService` is stubbed too — hydration is its own suite's subject —
 * but the stub DERIVES its DTO from the record search actually selected, so the
 * muted-word filter still runs against the stored body, hashtags and author.
 * Everything else is real: `posts`, `post_content_variants`, `post_media`,
 * `post_mentions`, `post_authorships`, `user_settings` and `mute_words`.
 */

import express from 'express';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { eq, inArray, sql } from 'drizzle-orm';
import { PostType, PostVisibility } from '@mention/shared-types';

const mocks = vi.hoisted(() => ({
  getProfileByUsername: vi.fn(),
  getUserFollowing: vi.fn(),
  /** Posts the read gate refuses this viewer — hydration drops them. */
  hiddenIds: new Set<string>(),
  /** Posts whose hydrated form quotes a post flagged sensitive. */
  quotingSensitiveIds: new Set<string>(),
}));

vi.mock('../../utils/oxyHelpers', () => ({
  createScopedOxyClient: () => ({
    follows: { following: mocks.getUserFollowing, followers: async () => [] },
    privacy: { blocked: async () => [], restricted: async () => [] },
  }),
  getServiceOxyClient: () => ({ safety: adultSafetyFixture() }),
}));

vi.mock('../../runtime/oxyClient', () => ({
  getRuntimeOxyClient: () => ({ users: { byUsername: mocks.getProfileByUsername } }),
}));

/**
 * Hydration, reduced to the three fields the muted-word filter reads — taken
 * from the record the QUERY returned, never invented.
 *
 * A stub that answered with a canned list would make every assertion below an
 * assertion about the stub. This one can only ever describe posts search
 * actually selected, so `posts[0].content.text` naming the right row is evidence
 * about the query.
 */
vi.mock('../../services/posts/PostHydrationService', () => ({
  postHydrationService: {
    hydratePosts: vi.fn(async (records: Array<Record<string, never>>) =>
      records
        .filter((record) => !mocks.hiddenIds.has((record as unknown as { id: string }).id))
        .map((record) => {
          const post = record as unknown as {
            id: string;
            oxyUserId: string | null;
            hashtags: string[];
            content: { variants?: Array<{ text?: string }> };
          };
          return {
            id: post.id,
            content: { text: post.content.variants?.[0]?.text ?? '' },
            metadata: { hashtags: post.hashtags },
            user: { id: post.oxyUserId },
            ...(mocks.quotingSensitiveIds.has(post.id)
              ? { quotedPost: { metadata: { isSensitive: true } } }
              : {}),
          };
        }),
    ),
  },
}));

import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { muteWords } from '../../db/schema/engagement';
import { posts } from '../../db/schema/posts';
import { userSettings } from '../../db/schema/userProfile';
import { clearPostScope, postScope, seedPost, track } from '../helpers/postFixtures';
import { insertPostRecord } from '../../db/posts/postRepository';
import type { PostRecordInput } from '../../db/posts/postRecord';
import { BASELINE_CLASSIFIER_VERSION } from '../../services/moderation/BaselineContentClassifier';
import searchRoutes from '../../routes/search';

const scope = postScope('search-posts');
const VIEWER = scope.user('viewer');

/**
 * A nonsense token no other suite's fixture body contains, so the shared
 * database cannot leak another file's public posts into these pages. It has to
 * survive `to_tsvector('english', …)` as one lexeme, so it is a bare word.
 */
const TERM = 'zorblattic';

const app = express();
app.use((req, _res, next) => {
  (req as express.Request & { user?: { id: string } }).user = { id: VIEWER };
  req.headers.authorization = req.user ? 'Bearer test-viewer-session' : undefined;
  // What `oxy.middleware.auth()` sets beside the user: the VERIFIED bearer.
  (req as { accessToken?: string }).accessToken = req.user ? 'test-viewer-session' : undefined;
  next();
});
app.use('/search', searchRoutes);

/** The same router with no session, for the anonymous-viewer paths. */
const anonApp = express();
anonApp.use('/search', searchRoutes);

/** A post whose body carries {@link TERM}, so only this file's rows can match. */
function body(text: string): PostRecordInput['content'] {
  return { variants: [{ source: 'author', text: `${TERM} ${text}`, tag: 'en' }] };
}

interface SearchBody {
  posts: Array<{ id: string; content?: { text?: string } }>;
  hasMore: boolean;
  nextCursor?: string;
}

async function search(query: Record<string, string | number>, agent = app): Promise<SearchBody> {
  const res = await request(agent)
    .get('/search')
    .query({ type: 'posts', ...query })
    .expect(200);
  return res.body as SearchBody;
}

/** Just the ids a page returned, in wire order. */
async function idsFor(query: Record<string, string | number>, agent = app): Promise<string[]> {
  return (await search(query, agent)).posts.map((post) => post.id);
}

/**
 * Set a post's like/boost counters directly.
 *
 * `PostRecordInput` deliberately carries no `stats` — the counters are a
 * projection `PostEngagementCommandService` maintains with the rows they
 * project. Search only READS them, so writing the column is the honest fixture
 * here; going through the engagement service would seed a different suite's
 * subject to test this one.
 */
async function setCounters(
  postId: string,
  counters: { likes?: number; boosts?: number },
): Promise<void> {
  await getDb()
    .update(posts)
    .set({
      ...(counters.likes === undefined ? {} : { statsLikesCount: counters.likes }),
      ...(counters.boosts === undefined ? {} : { statsRepostsCount: counters.boosts }),
    })
    .where(eq(posts.id, postId));
}

/**
 * Set a post's `has_links` column directly, to a value its body disagrees with.
 *
 * The whole point of the column is that `has:links` does not scan bodies, and
 * the only way to SHOW that is a row where the two disagree — which the write
 * path can no longer produce, because `toPostInsert` and `replacePostContent`
 * derive the column from the renditions and `PostRecordInput` has no field for
 * it. So the disagreement is written here, in SQL, deliberately.
 *
 * That the derivation itself is right is a different claim, pinned by
 * `db/postHasLinksDerivation.test.ts`.
 */
async function setHasLinks(postId: string, hasLinks: boolean): Promise<void> {
  await getDb().update(posts).set({ hasLinks }).where(eq(posts.id, postId));
}

const mutedUserIds: string[] = [];
const settingsUserIds: string[] = [];

async function mute(
  userId: string,
  rule: { value: string; targets: string[]; actorTarget?: 'all' | 'exclude-following' },
): Promise<void> {
  await getDb()
    .insert(muteWords)
    .values({
      userId,
      value: rule.value,
      targets: rule.targets,
      actorTarget: rule.actorTarget ?? 'all',
    });
  mutedUserIds.push(userId);
}

async function optInToSensitive(userId: string): Promise<void> {
  await getDb().insert(userSettings).values({
    oxyUserId: userId,
    privacyShowSensitiveContent: true,
  });
  settingsUserIds.push(userId);
}

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.getUserFollowing.mockResolvedValue([]);
  mocks.hiddenIds.clear();
  mocks.quotingSensitiveIds.clear();
});

afterEach(async () => {
  await clearPostScope(scope);
  const db = getDb();
  if (mutedUserIds.length > 0) {
    await db.delete(muteWords).where(inArray(muteWords.userId, mutedUserIds.splice(0)));
  }
  if (settingsUserIds.length > 0) {
    await db.delete(userSettings).where(inArray(userSettings.oxyUserId, settingsUserIds.splice(0)));
  }
});

afterAll(async () => {
  await closePostgres();
});

describe('GET /search — what the query selects', () => {
  it('returns only public, published posts matching the text', async () => {
    const visible = await seedPost(scope, { content: body('a public published post') });
    await seedPost(scope, { content: body('private'), visibility: PostVisibility.PRIVATE });
    await seedPost(scope, {
      content: body('followers only'),
      visibility: PostVisibility.FOLLOWERS_ONLY,
    });
    await seedPost(scope, { content: body('a draft'), status: 'draft' });
    await seedPost(scope, { content: body('restricted'), status: 'restricted' });
    // Matches nothing: it carries the fixture prefix but not the searched word.
    await seedPost(scope, { content: body('unrelated') });

    expect(await idsFor({ query: `${TERM} published` })).toEqual([visible.id]);
  });

  it('matches a non-primary rendition, because the vector is per variant', async () => {
    // The Spanish translation carries the term; the primary does not. The legacy store's
    // text index covered `content.variants.text` as a multikey path, so this
    // matched there too — an EXISTS over one variant row is the port of that,
    // and a predicate bound to `position = 0` would silently narrow it.
    const translated = await seedPost(scope, {
      content: {
        variants: [
          { source: 'author', text: `${TERM} primary rendition`, tag: 'en' },
          { source: 'machine', text: `${TERM} traducción cafetera`, tag: 'es' },
        ],
      },
    });
    await seedPost(scope, { content: body('primary rendition only') });

    expect(await idsFor({ query: 'cafetera' })).toEqual([translated.id]);
  });

  it('treats a regex-looking query as text rather than a pattern', async () => {
    // `websearch_to_tsquery` cannot raise a syntax error, which is why it is the
    // parser here: a user typing punctuation gets no results, never a 500.
    const post = await seedPost(scope, { content: body('hello world') });

    expect(await idsFor({ query: `${TERM} hello .* world` })).toEqual([post.id]);
  });

  it('returns every public post when no text is supplied', async () => {
    // No free text means no text predicate at all — the browse case. Narrowed
    // to the viewer's own posts, because a database shared by the whole
    // parallel run has no other bound on "everything public".
    const solo = await seedPost(scope, {
      oxyUserId: VIEWER,
      authorship: [{ oxyUserId: VIEWER, role: 'owner', status: 'accepted' }],
      content: body('browse'),
    });

    expect(await idsFor({ query: 'from:me', limit: 50 })).toEqual([solo.id]);
  });
});

describe('GET /search — a cashtag', () => {
  it("finds a cashtag's posts under every alias, never the bare word fair", async () => {
    const author = scope.user('cashtag-author');
    const write = (text: string) =>
      seedPost(scope, {
        oxyUserId: author,
        authorship: [{ oxyUserId: author, role: 'owner', status: 'accepted' }],
        content: { variants: [{ source: 'author', text, tag: 'en' }] },
      });
    const included = [
      await write('Buying $FAIR today'),
      await write('Paid in ⊜FAIR'),
      await write('Love #FairCoin'),
      await write('What is FairCoin worth'),
      await write('Tagged #FAIR'),
    ];
    await write("That's not fair at all");
    await write('A fair price, Fair enough');
    await write('FairCoins and unfaircoin');
    mocks.getProfileByUsername.mockResolvedValue({ id: author });

    const expected = included.map((post) => post.id).sort();
    // `from:` keeps the shared database's other posts out; what is left of the query is the alias alone.
    for (const alias of ['$FAIR', '⊜FAIR', '#FairCoin', 'FairCoin', '$fair']) {
      expect((await idsFor({ query: `${alias} from:writer` })).sort()).toEqual(expected);
    }
  });
});

describe('GET /search — order and pagination', () => {
  it('previews a deeper subject match without leaking hidden candidates or changing normal paging', async () => {
    const now = Date.now();
    const publish = (text: string, age: number) =>
      seedPost(scope, {
        createdAt: new Date(now - age * 1000),
        content: body(text),
      });
    const good = await publish('My Thai food recipe', 100);
    const hidden = await publish('Italian food recipe', 80);
    mocks.hiddenIds.add(hidden.id);
    const muted = await publish('Japanese food recipe pineapple', 70);
    await mute(VIEWER, { value: 'pineapple', targets: ['content'] });
    const ids: string[] = [];
    for (let i = 0; i < 22; i++) ids.push((await publish('Need food and meds ' + i, i + 1)).id);
    // Other suites share this database. Use an isolated threshold because
    // the query must be a real topic, not our usual per-suite token.
    const minLikes = 1234567;
    await getDb()
      .update(posts)
      .set({ statsLikesCount: minLikes })
      .where(inArray(posts.id, [...ids, good.id, hidden.id, muted.id]));
    const plain = await search({ query: 'food', minLikes, limit: 5, sort: 'date' });
    expect(plain.posts.map((post) => post.id)).toEqual(ids.slice(0, 5));
    const preview = await search({ query: 'food', minLikes, preview: 'true' });
    expect(preview.posts.map((post) => post.id)).toEqual([good.id]);
    expect(preview.posts[0].id).toBe(good.id);
    expect(preview.posts.map((post) => post.id)).not.toContain(hidden.id);
    expect(preview.posts.map((post) => post.id)).not.toContain(muted.id);
    expect(preview.hasMore).toBe(false);
    expect(preview.nextCursor).toBeUndefined();
    expect(
      await idsFor({
        query: 'food',
        minLikes,
        preview: 'true',
        sort: 'date',
        limit: 5,
        cursor: plain.nextCursor ?? '',
      }),
    ).toEqual(ids.slice(5, 10));
  });

  it('ranks a term-dense post below a newer sparse one', async () => {
    // The whole no-`ts_rank` guarantee in one test. `dense` repeats the term
    // eight times and would win any relevance ordering; `sparse` is newer and
    // must come first, because the order is chronological.
    const dense = await seedPost(scope, {
      content: body(`${`${TERM} `.repeat(8)}dense`),
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    const sparse = await seedPost(scope, {
      content: body('sparse'),
      createdAt: new Date('2026-01-02T00:00:00.000Z'),
    });

    expect(await idsFor({ query: TERM })).toEqual([sparse.id, dense.id]);
  });

  it('orders visible matches inside the page without skipping a deferred result or changing date order', async () => {
    const rows = [];
    for (const [i, text] of [
      `${TERM} old`,
      `${TERM} main`,
      'Other text '.repeat(30) + TERM,
    ].entries()) {
      rows.push(
        await seedPost(scope, {
          createdAt: new Date(2026, 1, i + 1),
          content: { variants: [{ source: 'author', tag: 'en', text }] },
        }),
      );
    }
    const first = await search({ query: TERM, limit: 2 });
    expect(first.posts.map((row) => row.id)).toEqual([rows[1].id, rows[2].id]);
    expect(first.nextCursor).toBeTruthy();
    expect(await idsFor({ query: TERM, limit: 2, cursor: first.nextCursor ?? '' })).toEqual([
      rows[0].id,
    ]);
    expect(await idsFor({ query: TERM, sort: 'date', limit: 2 })).toEqual([rows[2].id, rows[1].id]);
  });

  it('walks every post exactly once across id shapes that interleave', async () => {
    // The four ids share ONE `createdAt`, so `created_at DESC` cannot separate
    // them and the whole walk rests on the `id DESC` tie-break. Two are
    // pre-cutover ObjectId hex and two are uuid v7 — under text collation every
    // uuid ('0…') sorts below every ObjectId ('6…'), which is precisely the
    // interleaving a same-shape fixture cannot reproduce.
    const SAME = new Date('2026-02-01T00:00:00.000Z');
    const ids = [
      '65fdc8c8c8c8c8c8c8c8c8c8',
      '65fdc8c8c8c8c8c8c8c8c8c9',
      '019616a0-0000-7000-8000-00000000000a',
      '019616a0-0000-7000-8000-00000000000b',
    ];
    for (const id of ids) {
      await seedPost(scope, { id, content: body('paged'), createdAt: SAME });
    }

    // Page size THREE, not two, and the ordering of these ids is LOAD-BEARING —
    // reshuffle either and the test silently stops testing anything.
    //
    // `id DESC` puts both ObjectIds ahead of both uuids. At a page size of two,
    // page one therefore ends on `65fd…c8`, a valid ObjectId, and page two needs
    // no cursor at all — so the walk never asks the encoder to describe a uuid
    // and passes green against an encoder that cannot. (Measured: it did.) At
    // three, the first page ends on a uuid, which is the anchor every page after
    // the cutover actually has.
    //
    // The assertion below states that as a fact rather than trusting the
    // arithmetic, so a future fixture change cannot quietly restore the blind
    // spot: whatever the page size and whatever ids are used, page one must end
    // on a POST-CUTOVER id or this test is not exercising the thing it names.
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 5; page += 1) {
      const body_: SearchBody = await search({
        query: `${TERM} paged`,
        limit: 3,
        ...(cursor ? { cursor } : {}),
      });
      const pageIds = body_.posts.map((post) => post.id);
      if (page === 0) {
        expect(
          pageIds[pageIds.length - 1],
          'page one must END on a uuid, or the cursor is never asked to encode one',
        ).toMatch(/^[0-9a-f]{8}-/);
      }
      seen.push(...pageIds);
      if (!body_.hasMore) break;
      expect(body_.nextCursor).toBeTruthy();
      cursor = body_.nextCursor;
    }

    expect(seen).toEqual([...ids].sort().reverse());
    expect(new Set(seen).size).toBe(ids.length);
  });

  it('refuses to store a created_at carrying precision a JS Date cannot hold', async () => {
    // This is what CLOSES the DESC skip, and it closes it by making the state
    // unrepresentable rather than by handling it.
    //
    // The skip: `timestamptz` carries microseconds and a `Date` carries
    // milliseconds, so a cursor read back from a row was SMALLER than the row.
    // On this DESC keyset that correctly excluded the anchor — and also excluded
    // every row between the truncated millisecond and the anchor's true
    // microsecond, which is a page boundary quietly losing rows rather than
    // looping. Nothing surfaces; the results are simply short.
    //
    // `posts_created_at_ms_precision_check` is why a stored value can no longer
    // sit between two milliseconds, so the window the skip needed does not
    // exist. Asserted here rather than inferred from the constraint's presence.
    const post = await seedPost(scope, { content: body('precision') });

    const failure = await getDb()
      .execute(
        sql`update ${posts} set created_at = created_at + interval '527 microseconds' where id = ${post.id}`,
      )
      .then(
        () => undefined,
        (error: unknown) => error,
      );

    expect(failure, 'the write must be REFUSED, not silently accepted').toBeDefined();
    // The CONSTRAINT NAME, not the message: drizzle wraps the driver error in a
    // "Failed query: …" of its own, so matching the message text asserts
    // drizzle's formatting rather than which rule rejected the row.
    expect((failure as { cause?: { constraint_name?: string } })?.cause?.constraint_name).toBe(
      'posts_created_at_ms_precision_check',
    );
  });

  it('walks a page boundary that falls INSIDE one millisecond', async () => {
    // Rows written in ONE transaction share `created_at` exactly — `now()` is
    // `transaction_timestamp()`, not `clock_timestamp()` (probed against the
    // server, not assumed). So this is the real, reachable state of a page
    // boundary landing between rows the timestamp cannot separate, and the
    // `id DESC` tie-break is the only thing carrying the walk.
    //
    // The single transaction is LOAD-BEARING, not tidiness: three separate
    // inserts would land on three different `transaction_timestamp()` values,
    // the timestamps would separate the rows on their own, and this would
    // quietly become an ordinary pagination test. Do not "simplify" it into
    // three `seedPost` calls — the `expect` below on a single shared stamp is
    // there to fail loudly if someone does.
    //
    // Page size ONE, so the boundary falls between the two of them rather than
    // around them.
    const created: string[] = [];
    await getDb().transaction(async (tx) => {
      for (let index = 0; index < 3; index += 1) {
        const record = await insertPostRecord(
          {
            oxyUserId: scope.user('author'),
            authorship: [{ oxyUserId: scope.user('author'), role: 'owner', status: 'accepted' }],
            type: PostType.TEXT,
            visibility: PostVisibility.PUBLIC,
            status: 'published',
            content: body(`sameinstant ${index}`),
          },
          tx,
        );
        created.push(record.id);
        track(scope, record.id);
      }
    });

    // The precondition this test rests on. Without it the walk below would be an
    // ordinary pagination test wearing a boundary's clothes.
    const stamps = await getDb()
      .select({ createdAt: posts.createdAt })
      .from(posts)
      .where(inArray(posts.id, created));
    expect(new Set(stamps.map((row) => row.createdAt.toISOString())).size).toBe(1);

    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 5; page += 1) {
      const body_: SearchBody = await search({
        query: `${TERM} sameinstant`,
        limit: 1,
        ...(cursor ? { cursor } : {}),
      });
      seen.push(...body_.posts.map((post) => post.id));
      if (!body_.hasMore) break;
      cursor = body_.nextCursor;
    }

    expect(seen.sort()).toEqual([...created].sort());
    expect(new Set(seen).size).toBe(created.length);
  });

  it('stitches its time windows newest first, with nothing skipped or repeated', async () => {
    // The text match is read one window at a time — the last day, the week
    // before, the month before that, then everything older
    // (`services/search/postSearch.ts`, #1158). One post in each, plus a second
    // in the week, so a page boundary falls inside a window as well as between
    // two. Every page must continue exactly where the last stopped.
    const now = Date.now();
    const hoursAgo = (hours: number): Date => new Date(now - hours * 60 * 60 * 1000);
    const inDay = await seedPost(scope, { content: body('windowed'), createdAt: hoursAgo(2) });
    const inWeekA = await seedPost(scope, {
      content: body('windowed'),
      createdAt: hoursAgo(3 * 24),
    });
    const inWeekB = await seedPost(scope, {
      content: body('windowed'),
      createdAt: hoursAgo(5 * 24),
    });
    const inMonth = await seedPost(scope, {
      content: body('windowed'),
      createdAt: hoursAgo(20 * 24),
    });
    const older = await seedPost(scope, {
      content: body('windowed'),
      createdAt: hoursAgo(90 * 24),
    });
    const expected = [inDay.id, inWeekA.id, inWeekB.id, inMonth.id, older.id];

    // One page, across all four windows.
    expect(await idsFor({ query: `${TERM} windowed`, limit: 10 })).toEqual(expected);

    // Pages of two: boundaries inside the week window and between windows, and
    // each page's windows re-anchored at its cursor.
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 5; page += 1) {
      const body_: SearchBody = await search({
        query: `${TERM} windowed`,
        limit: 2,
        ...(cursor ? { cursor } : {}),
      });
      seen.push(...body_.posts.map((post) => post.id));
      if (!body_.hasMore) break;
      cursor = body_.nextCursor;
    }
    expect(seen).toEqual(expected);
  });

  it('pages through smaller media windows without dropping boundary posts or ties', async () => {
    const expected: string[] = [];
    const now = Date.now();
    for (const days of [1, 7, 12, 12, 18, 24, 30, 45]) {
      const row = await seedPost(scope, {
        createdAt: new Date(now - days * 86_400_000),
        type: PostType.IMAGE,
        content: {
          ...body('mediawindows'),
          media: [{ id: 'media-' + expected.length, type: 'image' }],
        },
      });
      expected.push(row.id);
    }
    const seen: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 4; page++) {
      const result: SearchBody = await search({
        query: `${TERM} mediawindows has:media`,
        limit: 3,
        sort: 'date',
        ...(cursor ? { cursor } : {}),
      });
      seen.push(...result.posts.map((post) => post.id));
      if (!result.hasMore) break;
      cursor = result.nextCursor;
    }
    expected.splice(2, 2, ...expected.slice(2, 4).sort().reverse());
    expect(seen).toEqual(expected);
  });

  it('reports hasMore only when a further page exists', async () => {
    await seedPost(scope, { content: body('one') });
    await seedPost(scope, { content: body('two') });

    expect((await search({ query: `${TERM}`, limit: 2 })).hasMore).toBe(false);
    expect((await search({ query: `${TERM}`, limit: 1 })).hasMore).toBe(true);
  });

  it('derives hasMore and the cursor from readable posts only', async () => {
    // A matching post the viewer may not read must not show through the page
    // flags: neither as `hasMore` on an empty page nor as the cursor's anchor.
    const readable = await seedPost(scope, {
      content: body('readable'),
      createdAt: new Date('2026-04-02T00:00:00.000Z'),
    });
    const hidden = await seedPost(scope, {
      content: body('hidden'),
      createdAt: new Date('2026-04-01T00:00:00.000Z'),
    });
    mocks.hiddenIds.add(hidden.id);

    expect(await search({ query: `${TERM} hidden`, limit: 1 })).toEqual({
      posts: [],
      hasMore: false,
    });
    const page = await search({ query: TERM, limit: 1 });
    expect(page.posts.map((post) => post.id)).toEqual([readable.id]);
    expect(page.hasMore).toBe(false);
    expect(page.nextCursor).toBeUndefined();
  });

  it('rejects a legacy or malformed cursor instead of restarting page one', async () => {
    const post = await seedPost(scope, { content: body('cursorless') });

    await request(app)
      .get('/search')
      .query({ type: 'posts', cursor: '65fdc8c8c8c8c8c8c8c8c8c8' })
      .expect(400, { message: 'Invalid search cursor' });

    // The 400 is worth having only because page one WOULD have returned rows —
    // a handler that silently restarted would look identical to a caller.
    expect(await idsFor({ query: `${TERM} cursorless` })).toEqual([post.id]);
  });
});

describe('GET /search — operators', () => {
  it('matches from: against accepted authorship, not the denormalized owner', async () => {
    const collaborator = scope.user('collab');
    const owner = scope.user('owner');
    const collab = await seedPost(scope, {
      oxyUserId: owner,
      authorship: [
        { oxyUserId: owner, role: 'owner', status: 'accepted' },
        { oxyUserId: collaborator, role: 'collaborator', status: 'accepted' },
      ],
      content: body('collaborative'),
    });
    // A PENDING invite is not authorship: the invitee has not consented, so
    // their `from:` must not surface the post.
    await seedPost(scope, {
      oxyUserId: owner,
      authorship: [
        { oxyUserId: owner, role: 'owner', status: 'accepted' },
        { oxyUserId: collaborator, role: 'collaborator', status: 'pending' },
      ],
      content: body('pending invite'),
    });
    mocks.getProfileByUsername.mockResolvedValue({ id: collaborator });

    expect(await idsFor({ query: `${TERM} from:alice` })).toEqual([collab.id]);
    expect(mocks.getProfileByUsername).toHaveBeenCalledWith('alice');
  });

  it('strips a leading @ so from:@alice and from:alice name the same account', async () => {
    const author = scope.user('at-author');
    const post = await seedPost(scope, {
      oxyUserId: author,
      authorship: [{ oxyUserId: author, role: 'owner', status: 'accepted' }],
      content: body('handled'),
    });
    mocks.getProfileByUsername.mockResolvedValue({ id: author });

    expect(await idsFor({ query: `${TERM} from:@alice` })).toEqual([post.id]);
    // Handed a literal `@alice`, Oxy resolves nobody and the search answers "no
    // posts" — which reads as an empty account, not as bad input.
    expect(mocks.getProfileByUsername).toHaveBeenCalledWith('alice');
  });

  it('resolves from:me to the viewer without asking Oxy for an account named "me"', async () => {
    const mine = await seedPost(scope, {
      oxyUserId: VIEWER,
      authorship: [{ oxyUserId: VIEWER, role: 'owner', status: 'accepted' }],
      content: body('mine'),
    });
    await seedPost(scope, { content: body('someone elses') });

    expect(await idsFor({ query: `${TERM} from:me` })).toEqual([mine.id]);
    expect(mocks.getProfileByUsername).not.toHaveBeenCalled();
  });

  it('returns nothing rather than everything when from:me has no viewer', async () => {
    await seedPost(scope, { content: body('public to all') });

    const page = await search({ query: `${TERM} from:me` }, anonApp);

    // A DROPPED filter would answer a different question than the one asked,
    // and would look like a working search returning the whole corpus.
    expect(page).toEqual({ posts: [], hasMore: false });
  });

  it('returns nothing rather than dropping the filter when to: names an unknown user', async () => {
    await seedPost(scope, { content: body('mentions nobody') });
    mocks.getProfileByUsername.mockResolvedValue(null);

    expect(await search({ query: `${TERM} to:nobody` })).toEqual({ posts: [], hasMore: false });
  });

  it('matches to: against the resolved mention allowlist', async () => {
    const mentioned = scope.user('mentioned');
    const withMention = await seedPost(scope, {
      content: body('deadline'),
      mentions: [mentioned],
    });
    await seedPost(scope, { content: body('deadline elsewhere') });
    mocks.getProfileByUsername.mockResolvedValue({ id: mentioned });

    expect(await idsFor({ query: `${TERM} to:@alice deadline` })).toEqual([withMention.id]);
  });

  it('resolves to:me to the viewer', async () => {
    const atMe = await seedPost(scope, { content: body('for you'), mentions: [VIEWER] });
    await seedPost(scope, { content: body('for someone else'), mentions: ['oxy-other'] });

    expect(await idsFor({ query: `${TERM} to:me` })).toEqual([atMe.id]);
    expect(mocks.getProfileByUsername).not.toHaveBeenCalled();
  });

  it('combines from: and to: into one conjunctive filter', async () => {
    const other = scope.user('other');
    const both = await seedPost(scope, {
      oxyUserId: VIEWER,
      authorship: [{ oxyUserId: VIEWER, role: 'owner', status: 'accepted' }],
      content: body('both'),
      mentions: [other],
    });
    // Each of these satisfies exactly one half, so an OR would return them.
    await seedPost(scope, {
      oxyUserId: VIEWER,
      authorship: [{ oxyUserId: VIEWER, role: 'owner', status: 'accepted' }],
      content: body('mine only'),
    });
    await seedPost(scope, { content: body('mentions only'), mentions: [other] });
    mocks.getProfileByUsername.mockResolvedValue({ id: other });

    expect(await idsFor({ query: `${TERM} from:me to:alice` })).toEqual([both.id]);
    expect(mocks.getProfileByUsername).toHaveBeenCalledTimes(1);
  });

  it('selects has:media by a real media row, and mediaType by its type', async () => {
    const withVideo = await seedPost(scope, {
      type: PostType.VIDEO,
      content: {
        ...body('clip'),
        media: [{ id: 'file-video-1', type: 'video' }],
      },
    });
    const withImage = await seedPost(scope, {
      type: PostType.IMAGE,
      content: {
        ...body('photo'),
        media: [{ id: 'file-image-1', type: 'image' }],
      },
    });
    const textOnly = await seedPost(scope, { content: body('words only') });

    expect((await idsFor({ query: `${TERM} has:media`, limit: 50 })).sort()).toEqual(
      [withImage.id, withVideo.id].sort(),
    );
    expect(await idsFor({ query: TERM, mediaType: 'video', limit: 50 })).toEqual([withVideo.id]);
    expect(await idsFor({ query: `${TERM} has:media`, limit: 50 })).not.toContain(textOnly.id);
  });

  it('selects has:links from the stored flag rather than scanning the body', async () => {
    const linked = await seedPost(scope, { content: body('see https://example.test') });
    await seedPost(scope, { content: body('no link here') });

    expect(await idsFor({ query: `${TERM} has:links` })).toEqual([linked.id]);

    // The column, not the text. Both rows now lie about their own bodies, and
    // the filter follows the column both ways — which is the property that makes
    // `has:links` an index lookup instead of an unanchored regex over every
    // localized rendition.
    const unlinked = await seedPost(scope, { content: body('also no link here') });
    await setHasLinks(linked.id, false);
    await setHasLinks(unlinked.id, true);

    expect(await idsFor({ query: `${TERM} has:links` })).toEqual([unlinked.id]);
  });

  it('applies min_likes and min_reposts (and the deprecated min_boosts) against the stored counters', async () => {
    const popular = await seedPost(scope, { content: body('popular') });
    const quiet = await seedPost(scope, { content: body('quiet') });
    await setCounters(popular.id, { likes: 9, boosts: 4 });
    await setCounters(quiet.id, { likes: 1, boosts: 0 });

    expect(await idsFor({ query: `${TERM} min_likes:5` })).toEqual([popular.id]);
    expect(await idsFor({ query: `${TERM} min_reposts:3` })).toEqual([popular.id]);
    expect(await idsFor({ query: `${TERM} min_boosts:3` })).toEqual([popular.id]);
    expect((await idsFor({ query: `${TERM} min_likes:0`, limit: 50 })).sort()).toEqual(
      [popular.id, quiet.id].sort(),
    );
  });

  it('bounds the window with since: and until:', async () => {
    const old = await seedPost(scope, {
      content: body('older'),
      createdAt: new Date('2025-12-25T00:00:00.000Z'),
    });
    const recent = await seedPost(scope, {
      content: body('newer'),
      createdAt: new Date('2026-01-15T00:00:00.000Z'),
    });

    expect(await idsFor({ query: `${TERM} since:2026-01-01` })).toEqual([recent.id]);
    expect(await idsFor({ query: `${TERM} until:2026-01-01` })).toEqual([old.id]);
  });

  it('strips every operator token from the text it searches for', async () => {
    // A leaked token makes the search hunt for the literal `from:me`, which
    // matches nothing — indistinguishable from "no results" to a caller.
    const post = await seedPost(scope, {
      oxyUserId: VIEWER,
      authorship: [{ oxyUserId: VIEWER, role: 'owner', status: 'accepted' }],
      content: body('rust release https://example.test/rust'),
    });
    await setCounters(post.id, { likes: 7 });

    const ids = await idsFor({
      query: `${TERM} from:me has:links min_likes:5 since:2026-01-01 rust release`,
    });
    expect(ids).toEqual([post.id]);
  });

  it('accepts a quoted operand without leaking the quotes into the lookup', async () => {
    const author = scope.user('quoted');
    const post = await seedPost(scope, {
      oxyUserId: author,
      authorship: [{ oxyUserId: author, role: 'owner', status: 'accepted' }],
      content: body('news'),
    });
    mocks.getProfileByUsername.mockResolvedValue({ id: author });

    expect(await idsFor({ query: `${TERM} from:"alice" news` })).toEqual([post.id]);
    expect(mocks.getProfileByUsername).toHaveBeenCalledWith('alice');
  });

  it("filters by any of the post's detected languages, not only the primary", async () => {
    // The classifier VERSION is stamped deliberately. `backfillPostLanguages`
    // is a corpus-wide sweep with no scope, and its own suite runs it for real
    // in the same database — an unstamped row is one of the states it selects,
    // so it would re-derive these languages out from under this assertion.
    const stamped = { version: BASELINE_CLASSIFIER_VERSION };
    const bilingual = await seedPost(scope, {
      content: body('bilingual'),
      language: 'en',
      postClassification: { ...stamped, languages: ['en', 'es'] },
    });
    await seedPost(scope, {
      content: body('monolingual'),
      language: 'en',
      postClassification: { ...stamped, languages: ['en'] },
    });

    expect(await idsFor({ query: TERM, language: 'es' })).toEqual([bilingual.id]);
  });
});

describe('GET /search — sensitive-content gating', () => {
  /** Each independent signal that makes a post sensitive, one post apiece. */
  async function seedOneOfEachSensitiveShape(): Promise<string[]> {
    const classified = await seedPost(scope, {
      content: body('classified sensitive'),
      postClassification: { sensitive: true },
    });
    const flagged = await seedPost(scope, {
      content: body('author flagged'),
      metadata: { isSensitive: true },
    });
    const federated = await seedPost(scope, {
      content: body('remote flagged'),
      federation: { activityId: `https://remote.test/${scope.name}/1`, sensitive: true },
    });
    const nsfwTagged = await seedPost(scope, {
      content: body('tagged'),
      hashtags: ['nsfw'],
    });
    return [classified.id, flagged.id, federated.id, nsfwTagged.id];
  }

  it('excludes every sensitive shape for a viewer who has not opted in', async () => {
    const gated = await seedOneOfEachSensitiveShape();
    const safe = await seedPost(scope, { content: body('safe') });

    const ids = await idsFor({ query: TERM, limit: 50 });

    expect(ids).toEqual([safe.id]);
    for (const id of gated) expect(ids).not.toContain(id);
  });

  it('returns them all for a viewer who opted in', async () => {
    const gated = await seedOneOfEachSensitiveShape();
    const safe = await seedPost(scope, { content: body('safe') });
    await optInToSensitive(VIEWER);

    const ids = await idsFor({ query: TERM, limit: 50 });

    expect(ids.sort()).toEqual([...gated, safe.id].sort());
  });

  it('never drops an UNCLASSIFIED post from a safe-mode page', async () => {
    // The `is not true` half of the gate. Two of the three flag columns are
    // nullable, and `<> true` against NULL is NULL — so a literal translation of
    // the legacy store's `$ne: true` would silently hide every post that was never
    // classified, which is the overwhelming majority.
    const unclassified = await seedPost(scope, { content: body('never classified') });
    const [row] = await getDb()
      .select({
        classificationSensitive: posts.classificationSensitive,
        federationSensitive: posts.federationSensitive,
        hashtags: posts.hashtags,
      })
      .from(posts)
      .where(eq(posts.id, unclassified.id));

    expect(row.classificationSensitive).toBeNull();
    expect(row.federationSensitive).toBeNull();
    expect(await idsFor({ query: `${TERM} classified` })).toEqual([unclassified.id]);
  });

  it('gates an anonymous viewer, who has no opt-in to consult', async () => {
    const gated = await seedOneOfEachSensitiveShape();
    const safe = await seedPost(scope, { content: body('safe') });

    const ids = await idsFor({ query: TERM, limit: 50 }, anonApp);

    expect(ids).toContain(safe.id);
    for (const id of gated) expect(ids).not.toContain(id);
  });
});

describe('GET /search — muted words', () => {
  it('never returns a post whose body carries a term the viewer muted', async () => {
    const clean = await seedPost(scope, { content: body('a perfectly ordinary post') });
    await seedPost(scope, { content: body('massive spoilers for the finale') });
    await mute(VIEWER, { value: 'spoilers', targets: ['content', 'tag'] });

    const page = await search({ query: TERM, limit: 50 });

    expect(page.posts.map((post) => post.id)).toEqual([clean.id]);
    expect(JSON.stringify(page)).not.toContain('spoilers');
  });

  it('never returns a post carrying a hashtag the viewer muted', async () => {
    await seedPost(scope, { content: body('election night'), hashtags: ['politics'] });
    await mute(VIEWER, { value: 'politics', targets: ['tag'] });

    expect((await search({ query: TERM, limit: 50 })).posts).toEqual([]);
  });

  it('keeps a followed author when the rule excludes follows', async () => {
    const followed = scope.user('followed');
    const clean = await seedPost(scope, { content: body('ordinary') });
    const offending = await seedPost(scope, {
      oxyUserId: followed,
      authorship: [{ oxyUserId: followed, role: 'owner', status: 'accepted' }],
      content: body('spoilers for the finale'),
    });
    await mute(VIEWER, {
      value: 'spoilers',
      targets: ['content'],
      actorTarget: 'exclude-following',
    });
    mocks.getUserFollowing.mockResolvedValue([{ id: followed }]);

    const ids = (await search({ query: TERM, limit: 50 })).posts.map((post) => post.id);

    expect(mocks.getUserFollowing).toHaveBeenCalledWith(VIEWER);
    expect(ids.sort()).toEqual([clean.id, offending.id].sort());
  });

  it('does not pay for the follow-graph lookup when no rule needs it', async () => {
    await seedPost(scope, { content: body('ordinary') });
    await mute(VIEWER, { value: 'spoilers', targets: ['content'], actorTarget: 'all' });

    await search({ query: TERM, limit: 50 });

    expect(mocks.getUserFollowing).not.toHaveBeenCalled();
  });

  it('fills the page past a muted post, so a drop skips nothing', async () => {
    const first = await seedPost(scope, {
      content: body('ordinary one'),
      createdAt: new Date('2026-03-03T00:00:00.000Z'),
    });
    await seedPost(scope, {
      content: body('spoilers here'),
      createdAt: new Date('2026-03-02T00:00:00.000Z'),
    });
    const third = await seedPost(scope, {
      content: body('ordinary three'),
      createdAt: new Date('2026-03-01T00:00:00.000Z'),
    });
    await mute(VIEWER, { value: 'spoilers', targets: ['content'] });

    const page = await search({ query: `${TERM} ordinary OR ${TERM} spoilers`, limit: 2 });
    expect(page.posts.map((post) => post.id)).toEqual([first.id, third.id]);
    expect(page.hasMore).toBe(false);
  });
});

describe('GET /search — a sensitive post embedded in a result', () => {
  it('withholds a quote of a sensitive post until the viewer opts in', async () => {
    const quote = await seedPost(scope, { content: body('quoting something') });
    const plain = await seedPost(scope, { content: body('an ordinary post') });
    mocks.quotingSensitiveIds.add(quote.id);

    expect(await idsFor({ query: TERM })).toEqual([plain.id]);
    expect(await idsFor({ query: TERM }, anonApp)).toEqual([plain.id]);

    await optInToSensitive(VIEWER);
    expect((await idsFor({ query: TERM })).sort()).toEqual([plain.id, quote.id].sort());
  });
});

describe('GET /search — the viewer’s own sensitive posts', () => {
  it('finds them without the opt-in, as author or collaborator, and nobody else’s', async () => {
    const flagged = { metadata: { isSensitive: true } };
    const mine = await seedPost(scope, {
      content: body('my own'),
      oxyUserId: VIEWER,
      authorship: [{ oxyUserId: VIEWER, role: 'owner', status: 'accepted' }],
      ...flagged,
    });
    const shared = await seedPost(scope, {
      content: body('written together'),
      authorship: [
        { oxyUserId: scope.user('author'), role: 'owner', status: 'accepted' },
        { oxyUserId: VIEWER, role: 'collaborator', status: 'accepted' },
      ],
      ...flagged,
    });
    await seedPost(scope, { content: body('somebody else'), ...flagged });

    expect((await idsFor({ query: TERM })).sort()).toEqual([mine.id, shared.id].sort());
    expect(await idsFor({ query: TERM }, anonApp)).toEqual([]);
  });
});
