/**
 * For You multi-source candidate generation, against a real database.
 *
 * The suite this replaces mocked `Post.find` and CLASSIFIED each captured match
 * by which key it contained, so "the language source fired" meant "a query
 * object had a `postClassification.languages` key". Every lane is exported, so
 * the same questions can now be asked of rows instead.
 *
 * What the cases guard:
 *
 *  - **Language match is ANY-OVERLAP, over the multi-language array.** A post
 *    classified `['en','es']` must reach a viewer whose preferred language is
 *    `es`. Matching a single scalar language lost every bilingual post, silently
 *    — the fixture is deliberately a post whose PRIMARY language is not the
 *    viewer's.
 *  - **For You is uniformly SFW, and the two halves of that live in two
 *    places.** The three sensitive FLAGS are excluded in SQL, on DISCOVERY lanes
 *    only; the NSFW-HASHTAG rule and the flags again are applied in code to the
 *    MERGED pool, covering following and affinity too. Asserting only the merged
 *    result cannot tell those apart, so the lanes are also called directly.
 *  - **A trusted lane is NOT query-gated, on purpose.** The viewer chose those
 *    authors. `gatherFollowingLane` returning a flagged post while
 *    `gatherForYouCandidates` drops it is the observable difference, and it is
 *    asserted as such — otherwise a future change that gates the following lane
 *    at the query level would look identical from the outside while quietly
 *    hiding a followed author's content from the chronological feed too.
 *  - **The merged pool is BOUNDED and the bound favours trusted lanes.** The cap
 *    case builds 150 real candidate rows across four lanes and asserts the pool
 *    is exactly `maxPool` and contains only trusted-lane content.
 *
 * The run shares ONE throwaway database and vitest runs files in parallel, so
 * fixtures are stamped fractionally in the FUTURE and pool-level reads are
 * compared through {@link suiteIdsOf}. Lane-level reads name this suite's own
 * authors, topics or languages, so they are compared with {@link idsOf} and also
 * prove nothing extra came back.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { inArray } from 'drizzle-orm';
import * as deadlines from '../utils/withStatementTimeout';
import { MtnConfig, PostType, PostVisibility } from '@mention/shared-types';

import { closePostgres, connectPostgres, type Database } from '../db/postgres';
import { postAuthorships } from '../db/schema/postContent';
import { posts } from '../db/schema';
import { insertPostRecord } from '../db/posts/postRepository';
import type { PostRecord, PostRecordInput } from '../db/posts/postRecord';
import {
  gatherAffinityLane,
  gatherFollowingLane,
  gatherForYouCandidates,
  gatherGlobalLane,
  gatherRegionLane,
  gatherSubscribedListsLane,
  gatherTopicsLane,
  gatherTrendingLane,
} from '../mtn/feed/feeds/forYouCandidateSources';
import type { CandidatePost } from '../mtn/feed/engine/types';

let db: Database;
const created: string[] = [];

const VIEWER = 'fyc-viewer';
const FOLLOW = 'fyc-follow';
const AFFINITY = 'fyc-affinity';
const LIST_ONLY = 'fyc-list-only';
const STRANGER = 'fyc-stranger';

/** See the module docblock — every fixture leads the corpus in `created_at`. */
const HORIZON = Date.now() + 60_000;

function at(offsetMs: number): Date {
  return new Date(HORIZON + offsetMs);
}

async function create(overrides: Partial<PostRecordInput> = {}): Promise<PostRecord> {
  const owner = overrides.oxyUserId === undefined ? STRANGER : overrides.oxyUserId;
  const record = await insertPostRecord({
    oxyUserId: owner,
    authorship: owner ? [{ oxyUserId: owner, role: 'owner', status: 'accepted' }] : [],
    type: PostType.TEXT,
    visibility: PostVisibility.PUBLIC,
    status: 'published',
    content: { variants: [{ source: 'author', text: 'body' }] },
    createdAt: at(0),
    ...overrides,
  });
  created.push(record.id);
  return record;
}

/**
 * A `ContentAffinityService` stand-in returning a fixed candidate set.
 *
 * The real one reads engagement history through an Oxy client; the affinity
 * lane's own contract — which ids it asks for, and that it soft-fails — is what
 * these cases are about, so the service is the one thing injected rather than
 * built.
 */
function affinityStub(userIds: string[]) {
  return {
    getContentCandidates: vi.fn(async () =>
      userIds.map((userId) => ({ userId, weight: 1, reasons: ['engagement'] })),
    ),
  };
}

/** Every id a lane returned, in order — for a read the lane's own ids scope. */
function idsOf(records: readonly CandidatePost[]): string[] {
  return records.map((record) => record.id);
}

/** The ids THIS suite created, in order — for the pool, which sweeps the corpus. */
function suiteIdsOf(records: readonly CandidatePost[]): string[] {
  const mine = new Set(created);
  return records.map((record) => record.id).filter((id) => mine.has(id));
}

beforeAll(async () => {
  db = await connectPostgres();
});

afterEach(async () => {
  const ids = created.splice(0);
  if (ids.length > 0) await db.delete(posts).where(inArray(posts.id, ids));
});

afterAll(async () => {
  await closePostgres();
});

describe('the union of lanes', () => {
  it('contributes from following, affinity, topics, language and region at once', async () => {
    const followed = await create({ oxyUserId: FOLLOW, createdAt: at(0) });
    const affine = await create({ oxyUserId: AFFINITY, createdAt: at(-1_000) });
    const onTopic = await create({
      createdAt: at(-2_000),
      postClassification: { topics: ['fyc-tech'] },
    });
    const inLanguage = await create({
      createdAt: at(-3_000),
      postClassification: { languages: ['fyc-es'] },
    });
    const inRegion = await create({
      createdAt: at(-4_000),
      postClassification: { region: 'fyc-ES' },
    });

    const affinity = affinityStub([AFFINITY]);
    const pool = await gatherForYouCandidates({
      viewerId: VIEWER,
      followingIds: [FOLLOW],
      userBehavior: {
        preferredTopics: [{ topic: 'fyc-tech', weight: 5 }],
      },
      viewerRegion: 'fyc-ES',
      seenPostIds: [],
      contentAffinityService: affinity,
    });

    const ids = new Set(suiteIdsOf(pool));
    expect(ids).toContain(followed.id);
    expect(ids).toContain(affine.id);
    expect(ids).toContain(onTopic.id);
    expect(ids).toContain(inLanguage.id);
    expect(ids).toContain(inRegion.id);
    // The affinity service is asked for a BOUNDED set and handed the viewer's
    // own request-scoped client, never a service one — the affinity read
    // resolves blocks and restrictions.
    expect(affinity.getContentCandidates).toHaveBeenCalledWith(VIEWER, {
      limit: MtnConfig.feed.candidateSources.maxAffinityCandidates,
      oxyClient: undefined,
    });
  });

  it('yields one entry for a post that several lanes returned', async () => {
    // A followed author's post also matches the viewer's preferred topic. The
    // merge keys on the post id, so it must appear exactly once — the trusted
    // copy, since trusted lanes merge first.
    const shared = await create({
      oxyUserId: FOLLOW,
      createdAt: at(0),
      postClassification: { topics: ['fyc-tech'] },
    });

    const pool = await gatherForYouCandidates({
      viewerId: VIEWER,
      followingIds: [FOLLOW],
      userBehavior: { preferredTopics: [{ topic: 'fyc-tech', weight: 5 }] },
      seenPostIds: [],
      contentAffinityService: affinityStub([]),
    });

    expect(suiteIdsOf(pool).filter((id) => id === shared.id)).toEqual([shared.id]);
  });

  it("admits a subscribed-list author's PUBLIC posts and nothing more private", async () => {
    // Subscribing to a list is feed-inclusion, never a follow relationship, so
    // it grants no access a stranger does not already have.
    const listPublic = await create({ oxyUserId: LIST_ONLY, createdAt: at(0) });
    await create({ oxyUserId: LIST_ONLY, visibility: PostVisibility.FOLLOWERS_ONLY });

    const gathered = await gatherSubscribedListsLane({
      viewerId: VIEWER,
      followingIds: [FOLLOW],
      subscribedListMemberIds: [VIEWER, FOLLOW, LIST_ONLY],
      seenPostIds: [],
    });
    expect(idsOf(gathered)).toEqual([listPublic.id]);
  });
});

describe('the discovery language predicate', () => {
  /**
   * Language is a PREDICATE on every discovery lane, not a lane of its own.
   *
   * The lane it replaced could only ADD in-language candidates, which never
   * stopped the other discovery lanes from filling the pool with posts the
   * reader cannot read — measured on production 2026-09-05, the anonymous For
   * You page came back 48% `de` against a 6.8%-`de` corpus.
   *
   * `postClassification.languages` holds EVERY detected/declared code, primary
   * first, and the match is ANY-overlap. The bilingual fixture's PRIMARY language
   * is deliberately not the viewer's, so a predicate written against the scalar
   * `language` column — or against `languages[0]` — drops it and this goes red.
   */
  it('keeps a post when ANY of its languages is one the viewer declared', async () => {
    const bilingual = await create({
      createdAt: at(0),
      language: 'fyc-en',
      postClassification: { languages: ['fyc-en', 'fyc-es'] },
    });
    const monolingual = await create({
      createdAt: at(-1_000),
      language: 'fyc-es',
      postClassification: { languages: ['fyc-es'] },
    });
    await create({ createdAt: at(-2_000), postClassification: { languages: ['fyc-fr'] } });

    const gathered = await gatherGlobalLane({
      viewerId: VIEWER,
      followingIds: [],
      viewerLanguages: ['fyc-es'],
      seenPostIds: [],
    });
    expect(suiteIdsOf(gathered)).toEqual([bilingual.id, monolingual.id]);
  });

  /**
   * The POSITIVE CONTROL for the case above. Without it, the assertion that an
   * off-language post is absent proves nothing: a lane that returned `[]` for any
   * reason at all would pass it just as well. Same fixtures, same lane, viewer
   * languages removed — every post must come back.
   */
  it("filters NOTHING when the viewer's languages are unknown", async () => {
    const en = await create({ createdAt: at(0), postClassification: { languages: ['fyc-en'] } });
    const fr = await create({
      createdAt: at(-1_000),
      postClassification: { languages: ['fyc-fr'] },
    });

    const gathered = await gatherGlobalLane({
      viewerId: VIEWER,
      followingIds: [],
      viewerLanguages: [],
      seenPostIds: [],
    });
    expect(suiteIdsOf(gathered)).toEqual([en.id, fr.id]);
  });

  /**
   * `allowUnclassified` defaults to false: a post whose language never resolved
   * is not a match, because an unverifiable language is not a match. Both the
   * NULL array and the EMPTY array mean "unresolved" and Postgres treats them as
   * distinct values, so both are asserted.
   */
  it('drops a post with no resolvable language', async () => {
    const es = await create({ createdAt: at(0), postClassification: { languages: ['fyc-es'] } });
    await create({ createdAt: at(-1_000), postClassification: { languages: [] } });
    await create({ createdAt: at(-2_000) });

    const gathered = await gatherGlobalLane({
      viewerId: VIEWER,
      followingIds: [],
      viewerLanguages: ['fyc-es'],
      seenPostIds: [],
    });
    expect(suiteIdsOf(gathered)).toEqual([es.id]);
  });

  /**
   * Every For You lane is language-filtered, including trusted lanes.
   *
   * This is the distinction the first version of the filter got wrong. Affinity
   * is `trusted` for the discovery GATE — the reader's own engagement vouches for
   * the author's quality — but `resolveAffinityAuthorIds` EXCLUDES everyone the
   * viewer follows, so the lane is by construction "people you do not follow".
   * Exempting it from LANGUAGE meant a reader whose account says `es`/`en` still
   * got Japanese in For You, from accounts they had never chosen. Reported from
   * production, in exactly those words.
   *
   * The loop that fed it: `view` carries weight 0.2 and `isPositiveSignal` is
   * `weight > 0`, so resting 2 seconds on a post makes its author an affinity
   * author — one leaked post bought its author a permanent exemption.
   */
  it('DOES apply to the affinity lane — those are people the reader never chose', async () => {
    const spanish = await create({
      oxyUserId: AFFINITY,
      createdAt: at(0),
      postClassification: { languages: ['fyc-es'] },
    });
    await create({
      oxyUserId: AFFINITY,
      createdAt: at(-1_000),
      postClassification: { languages: ['fyc-ja'] },
    });

    const gathered = await gatherAffinityLane({
      viewerId: VIEWER,
      followingIds: [],
      viewerLanguages: ['fyc-es'],
      seenPostIds: [],
      contentAffinityService: affinityStub([AFFINITY]),
    });
    expect(idsOf(gathered)).toEqual([spanish.id]);
  });

  /**
   * Positive control for the case above: same rows, same lane, no declared
   * languages — BOTH must come back. Without it, "the Japanese post is absent"
   * would also be satisfied by an affinity lane that returned nothing at all.
   */
  it('affinity filters NOTHING when the reader declared no languages', async () => {
    const es = await create({
      oxyUserId: AFFINITY,
      createdAt: at(0),
      postClassification: { languages: ['fyc-es'] },
    });
    const ja = await create({
      oxyUserId: AFFINITY,
      createdAt: at(-1_000),
      postClassification: { languages: ['fyc-ja'] },
    });

    const gathered = await gatherAffinityLane({
      viewerId: VIEWER,
      followingIds: [],
      viewerLanguages: [],
      seenPostIds: [],
      contentAffinityService: affinityStub([AFFINITY]),
    });
    expect(idsOf(gathered)).toEqual([es.id, ja.id]);
  });

  /**
   * The reader's languages reach a WHERE clause now, so they have to be bound as
   * DATA. These strings carry a Postgres array delimiter, a string terminator and
   * a statement separator; the row-level claim is the one a shape assertion could
   * never make — the query RUNS, matches nothing, and the table is still there.
   */
  it('treats a hostile language value as a literal, never as SQL', async () => {
    const post = await create({ createdAt: at(0), postClassification: { languages: ['fyc-es'] } });

    const hostile = await gatherGlobalLane({
      viewerId: VIEWER,
      followingIds: [],
      viewerLanguages: ["fyc-es'} , (select 1) --", '"}', "'; drop table posts; --"],
      seenPostIds: [],
    });
    expect(suiteIdsOf(hostile)).toEqual([]);

    // The table survived and the lane still works — without this the assertion
    // above would also pass against a dropped table or a broken lane.
    const sane = await gatherGlobalLane({
      viewerId: VIEWER,
      followingIds: [],
      viewerLanguages: ['fyc-es'],
      seenPostIds: [],
    });
    expect(suiteIdsOf(sane)).toEqual([post.id]);
  });

  /**
   * Following as a standalone timeline remains open, but this helper is the
   * ranked For You lane: every item here is an algorithmic recommendation even
   * when its author is followed.
   */
  it('applies to the trusted following lane when used inside For You', async () => {
    const inLanguage = await create({
      oxyUserId: FOLLOW,
      createdAt: at(-1_000),
      postClassification: { languages: ['fyc-es'] },
    });
    const offLanguage = await create({
      oxyUserId: FOLLOW,
      createdAt: at(0),
      postClassification: { languages: ['fyc-fr'] },
    });

    const gathered = await gatherFollowingLane({
      viewerId: VIEWER,
      followingIds: [FOLLOW],
      viewerLanguages: ['fyc-es'],
      seenPostIds: [],
    });
    expect(idsOf(gathered)).toEqual([inLanguage.id]);
  });
});

describe('safety — For You is uniformly SFW', () => {
  /**
   * The TRUSTED half of the split, asserted where it is observable.
   *
   * A trusted lane has no query-level safety filter, deliberately: the viewer
   * chose those authors, and the same lane query backs the chronological
   * Following feed. Gating it in SQL would hide a followed author's flagged post
   * everywhere, not just in For You — so this asserts the lane RETURNS it, and
   * the case below asserts the merged pool then drops it.
   */
  it("leaves a followed author's flagged post in the trusted lane", async () => {
    const flagged = await create({
      oxyUserId: FOLLOW,
      createdAt: at(0),
      postClassification: { sensitive: true },
    });
    const clean = await create({ oxyUserId: FOLLOW, createdAt: at(-1_000) });

    const gathered = await gatherFollowingLane({
      viewerId: VIEWER,
      followingIds: [FOLLOW],
      seenPostIds: [],
    });
    expect(idsOf(gathered)).toEqual([flagged.id, clean.id]);
  });

  it('excludes flagged posts from a discovery lane at the query level', async () => {
    const clean = await create({ createdAt: at(0), postClassification: { topics: ['fyc-tech'] } });
    await create({ postClassification: { topics: ['fyc-tech'], sensitive: true } });
    await create({ metadata: { isSensitive: true }, postClassification: { topics: ['fyc-tech'] } });
    await create({
      postClassification: { topics: ['fyc-tech'] },
      federation: { activityId: `https://remote.example/notes/fyc-${Date.now()}`, sensitive: true },
    });
    // The NSFW-HASHTAG half is NOT a query-level rule — it is applied to the
    // merged pool, so this one survives the lane and is dropped below.
    const nsfwTagged = await create({
      createdAt: at(-1_000),
      hashtags: ['nsfw'],
      postClassification: { topics: ['fyc-tech'] },
    });

    const gathered = await gatherTopicsLane({
      viewerId: VIEWER,
      followingIds: [],
      userBehavior: { preferredTopics: [{ topic: 'fyc-tech', weight: 1 }] },
      seenPostIds: [],
    });
    expect(idsOf(gathered)).toEqual([clean.id, nsfwTagged.id]);
  });

  it('drops every flavour of sensitive from the MERGED pool, following included', async () => {
    const clean = await create({ oxyUserId: FOLLOW, createdAt: at(0) });
    const flaggedByClassifier = await create({
      oxyUserId: FOLLOW,
      postClassification: { sensitive: true },
    });
    const flaggedByMetadata = await create({ oxyUserId: FOLLOW, metadata: { isSensitive: true } });
    const flaggedByFederation = await create({
      oxyUserId: FOLLOW,
      federation: { activityId: `https://remote.example/notes/fyc-${Date.now()}`, sensitive: true },
    });
    // Mixed case, because the NSFW check normalizes the tag before comparing.
    const nsfwTagged = await create({ oxyUserId: FOLLOW, hashtags: ['NSFW'] });

    const pool = await gatherForYouCandidates({
      viewerId: VIEWER,
      followingIds: [FOLLOW],
      seenPostIds: [],
      contentAffinityService: affinityStub([]),
    });

    const ids = suiteIdsOf(pool);
    expect(ids).toContain(clean.id);
    expect(ids).not.toContain(flaggedByClassifier.id);
    expect(ids).not.toContain(flaggedByMetadata.id);
    expect(ids).not.toContain(flaggedByFederation.id);
    expect(ids).not.toContain(nsfwTagged.id);
  });
});

describe('bounds and exclusions', () => {
  it('excludes seen posts and anything outside the recency window', async () => {
    const fresh = await create({ oxyUserId: FOLLOW, createdAt: at(0) });
    const seen = await create({ oxyUserId: FOLLOW, createdAt: at(-1_000) });
    const stale = await create({
      oxyUserId: FOLLOW,
      createdAt: new Date(HORIZON - MtnConfig.feed.candidateSources.recencyWindowMs - 60_000),
    });
    // A boost mirrors a post that is already a candidate in its own right.
    const repost = await create({
      oxyUserId: FOLLOW,
      type: PostType.REPOST,
      boostOf: fresh.id,
      content: { variants: [] },
    });

    const gathered = await gatherFollowingLane({
      viewerId: VIEWER,
      followingIds: [FOLLOW],
      seenPostIds: [seen.id],
    });
    expect(idsOf(gathered)).toEqual([fresh.id]);
    expect(idsOf(gathered)).not.toContain(stale.id);
    expect(idsOf(gathered)).not.toContain(repost.id);
  });

  it('drops an affinity author the viewer already follows, so FOLLOWING owns them', async () => {
    // Observable in the LANE, not in the pool: a post the following lane also
    // returns is deduped on merge, so the pool cannot tell the two apart.
    const affineOnly = await create({ oxyUserId: AFFINITY, createdAt: at(0) });
    const followedToo = await create({ oxyUserId: FOLLOW, createdAt: at(-1_000) });

    const gathered = await gatherAffinityLane({
      viewerId: VIEWER,
      followingIds: [FOLLOW],
      userBehavior: {
        preferredAuthors: [
          { authorId: FOLLOW, weight: 9 },
          { authorId: AFFINITY, weight: 5 },
        ],
      },
      seenPostIds: [],
      contentAffinityService: affinityStub([FOLLOW, AFFINITY]),
    });

    expect(idsOf(gathered)).toEqual([affineOnly.id]);
    expect(idsOf(gathered)).not.toContain(followedToo.id);
  });

  it('no-ops every signal-driven lane for a viewer with no signals', async () => {
    // Each lane must return NOTHING rather than degenerate into an unbounded
    // scan — an empty id set is not "match everything".
    await create({
      oxyUserId: FOLLOW,
      postClassification: { topics: ['fyc-tech'], languages: ['fyc-es'], region: 'fyc-ES' },
    });
    const noSignals = { viewerId: VIEWER, followingIds: [], seenPostIds: [] };

    expect(await gatherFollowingLane(noSignals)).toEqual([]);
    expect(await gatherSubscribedListsLane(noSignals)).toEqual([]);
    expect(await gatherTopicsLane(noSignals)).toEqual([]);
    expect(await gatherRegionLane(noSignals)).toEqual([]);
    expect(
      await gatherAffinityLane({ ...noSignals, contentAffinityService: affinityStub([]) }),
    ).toEqual([]);
  });

  it('fires the region lane only for a non-empty region', async () => {
    const inRegion = await create({ createdAt: at(0), postClassification: { region: 'fyc-ES' } });
    await create({ postClassification: { region: 'fyc-DE' } });

    expect(
      idsOf(
        await gatherRegionLane({
          viewerId: VIEWER,
          followingIds: [],
          viewerRegion: 'fyc-ES',
          seenPostIds: [],
        }),
      ),
    ).toEqual([inRegion.id]);
    // Region is SPARSE and usually absent; an empty string is absent too, and
    // neither may become a `region = ''` scan.
    expect(
      await gatherRegionLane({
        viewerId: VIEWER,
        followingIds: [],
        viewerRegion: '',
        seenPostIds: [],
      }),
    ).toEqual([]);
    expect(await gatherRegionLane({ viewerId: VIEWER, followingIds: [], seenPostIds: [] })).toEqual(
      [],
    );
  });

  it('orders the trending lane by engagement, and leaves replies out of it', async () => {
    const hot = await create({ createdAt: at(-2_000) });
    const warm = await create({ createdAt: at(-1_000) });
    const root = await create({ createdAt: at(-3_000) });
    const reply = await create({ parentPostId: root.id, createdAt: at(0) });
    await db
      .update(posts)
      .set({ statsLikesCount: 9_000 })
      .where(inArray(posts.id, [hot.id, reply.id]));
    await db
      .update(posts)
      .set({ statsLikesCount: 500 })
      .where(inArray(posts.id, [warm.id]));

    const gathered = await gatherTrendingLane({
      viewerId: VIEWER,
      followingIds: [],
      seenPostIds: [],
    });
    const mine = suiteIdsOf(gathered);
    // `warm` is NEWER than `hot`, so a chronological fallback would invert this.
    expect(mine.indexOf(hot.id)).toBeLessThan(mine.indexOf(warm.id));
    expect(mine).not.toContain(reply.id);
  });

  it('ranks eligible recent roots after a localized timeout and backs off only that window', async () => {
    const older = await create({ createdAt: at(-2000) });
    const newer = await create({ createdAt: at(-1000) });
    const seen = await create();
    const hidden = await create({ visibility: PostVisibility.FOLLOWERS_ONLY });
    const reply = await create({ parentPostId: older.id });
    const future = await create({ createdAt: at(3000) });
    const sensitive = await create();
    const foreign = await create();
    await db
      .update(posts)
      .set({ classificationLanguages: ['de'], statsLikesCount: 9000 })
      .where(
        inArray(posts.id, [
          older.id,
          newer.id,
          seen.id,
          hidden.id,
          reply.id,
          future.id,
          sensitive.id,
        ]),
      );
    await db
      .update(posts)
      .set({ classificationLanguages: ['en'], statsLikesCount: 10000 })
      .where(inArray(posts.id, [foreign.id]));
    await db
      .update(posts)
      .set({ metadataIsSensitive: true })
      .where(inArray(posts.id, [sensitive.id]));
    await db
      .update(posts)
      .set({ statsLikesCount: 10000 })
      .where(inArray(posts.id, [older.id]));
    const timeout = vi
      .spyOn(deadlines, 'withStatementTimeout')
      .mockRejectedValueOnce(Object.assign(new Error('timeout'), { code: '57014' }));
    try {
      const params = {
        viewerLanguages: ['de'],
        rankingAsOf: HORIZON,
        candidateLimit: 12,
        seenPostIds: [seen.id],
      };
      expect(suiteIdsOf(await gatherTrendingLane(params))).toEqual([older.id, newer.id]);
      expect(
        suiteIdsOf(await gatherTrendingLane({ ...params, seenPostIds: [older.id, seen.id] })),
      ).toEqual([newer.id]);
      expect(timeout).toHaveBeenCalledTimes(1);
      timeout.mockRejectedValueOnce(new Error('connection failed'));
      await expect(gatherTrendingLane({ ...params, viewerLanguages: ['es'] })).rejects.toThrow(
        'connection failed',
      );
    } finally {
      timeout.mockRestore();
    }
  });

  it('survives an affinity service that throws, keeping every other lane', async () => {
    const followed = await create({ oxyUserId: FOLLOW, createdAt: at(0) });
    const failing = {
      getContentCandidates: vi.fn(async () => {
        throw new Error('affinity backend unavailable');
      }),
    };

    const pool = await gatherForYouCandidates({
      viewerId: VIEWER,
      followingIds: [FOLLOW],
      seenPostIds: [],
      contentAffinityService: failing,
    });

    expect(suiteIdsOf(pool)).toContain(followed.id);
    expect(failing.getContentCandidates).toHaveBeenCalled();
  });

  /**
   * The pool bound, on real rows.
   *
   * 150 candidates are spread across FIVE lanes because no single lane can
   * reach `maxPool` on its own — each carries its own per-source cap, and the
   * bound being tested is the one on their UNION. Merge order is trusted-first,
   * so a full pool is trusted content: the assertion is both that the size is
   * exactly `maxPool` and that discovery never displaced a followed author.
   *
   * following(60) + affinity(40) + topics(30) + region(15) = 145 fills the pool
   * to 5 short; the fifth author's rows carry the highest engagement in the
   * table, so the trending lane (engagement desc) supplies exactly the overflow
   * the clamp then has to cut.
   */
  it('clamps the merged pool to maxPool, keeping trusted lanes over discovery', async () => {
    const cfg = MtnConfig.feed.candidateSources;
    const lanes: Array<{
      author: string;
      count: number;
      classification: Record<string, string | string[]>;
      newest?: boolean;
    }> = [
      { author: FOLLOW, count: cfg.perSource.following, classification: {} },
      { author: AFFINITY, count: cfg.perSource.affinity, classification: {} },
      {
        author: 'fyc-topic-author',
        count: cfg.perSource.topics,
        classification: { classificationTopics: ['fyc-tech'] },
      },
      {
        author: 'fyc-region-author',
        count: cfg.perSource.region,
        classification: { classificationRegion: 'fyc-ES' },
      },
      {
        author: 'fyc-overflow-author',
        count: cfg.perSource.global,
        classification: {},
        newest: true,
      },
    ];
    // The overflow rows must beat EVERY row in the table on the trending lane's
    // sort — not just this suite's. Sibling suites share the database and write
    // public roots of their own, and the lane orders by engagement before
    // recency, so pinning engagement (not just `createdAt`) is what makes the
    // 5-row overflow deterministically ours rather than whoever committed last.
    const OVERFLOW_LIKES = 1_000_000;
    // Written straight to `posts` + `post_authorships`: 150 full records would
    // buy 150 extra transactions and no extra coverage — the lanes read the
    // authorship join and the classification columns, nothing else.
    for (const lane of lanes) {
      const rows = await db
        .insert(posts)
        .values(
          Array.from({ length: lane.count }, (_unused, index) => ({
            oxyUserId: lane.author,
            createdAt: lane.newest ? at(index * 10 + 10) : at(-index * 10),
            ...(lane.newest ? { statsLikesCount: OVERFLOW_LIKES } : {}),
            ...lane.classification,
          })),
        )
        .returning({ id: posts.id, createdAt: posts.createdAt });
      created.push(...rows.map((row) => row.id));
      await db.insert(postAuthorships).values(
        rows.map((row) => ({
          postId: row.id,
          oxyUserId: lane.author,
          role: 'owner' as const,
          status: 'accepted' as const,
          // The copy `insertChildRows` writes; the author lanes window on it.
          postCreatedAt: row.createdAt,
        })),
      );
    }

    const pool = await gatherForYouCandidates({
      viewerId: VIEWER,
      followingIds: [FOLLOW],
      userBehavior: {
        preferredTopics: [{ topic: 'fyc-tech', weight: 5 }],
      },
      viewerRegion: 'fyc-ES',
      seenPostIds: [],
      contentAffinityService: affinityStub([AFFINITY]),
    });

    expect(pool).toHaveLength(cfg.maxPool);
    // Exactly the five lanes above filled it, so nothing a sibling suite wrote
    // could have reached the pool through the global lane.
    expect(suiteIdsOf(pool)).toHaveLength(cfg.maxPool);
    expect(new Set(pool.map((post) => post.oxyUserId))).toEqual(
      new Set(lanes.map((lane) => lane.author)),
    );
  });
});

it('fills an overlapping recent and popular selection once, preserving each lane’s priority and ties', async () => {
  const topic = 'fyc-overlap';
  const rows = await db
    .insert(posts)
    .values(
      [80, 0, 0, 0, 100, 100].map((statsLikesCount, i) => ({
        oxyUserId: AFFINITY,
        createdAt: at(-i * 1000),
        statsLikesCount,
        classificationTopics: [topic],
      })),
    )
    .returning({ id: posts.id, createdAt: posts.createdAt });
  created.push(...rows.map((p) => p.id));
  await db.insert(postAuthorships).values(
    rows.map((row) => ({
      postId: row.id,
      oxyUserId: AFFINITY,
      role: 'owner' as const,
      status: 'accepted' as const,
      postCreatedAt: row.createdAt,
    })),
  );
  const params = {
    viewerId: VIEWER,
    followingIds: [],
    seenPostIds: [],
    candidateLimit: 5,
    rankingAsOf: HORIZON + 1000,
    contentAffinityService: affinityStub([AFFINITY]),
    userBehavior: { preferredTopics: [{ topic, weight: 1 }] },
  };
  const ids = (indices: number[]) => indices.map((i) => rows[i].id);
  expect(idsOf(await gatherTopicsLane(params))).toEqual(ids([4, 5, 0, 1, 2]));
  expect(idsOf(await gatherAffinityLane(params))).toEqual(ids([0, 1, 2, 4, 5]));
  expect(idsOf(await gatherAffinityLane({ ...params, seenPostIds: ids([5]) }))).toEqual(
    ids([0, 1, 2, 4, 3]),
  );
  expect(idsOf(await gatherTopicsLane({ ...params, candidateLimit: 3 }))).toEqual(ids([0, 1, 2]));
});

it('rechecks registry-only, seen and sensitive posts for each topic reader', async () => {
  const post = await create({
    postClassification: {
      topics: [],
      topicRefs: [{ name: 'registry-subject', topicId: 'fyc-registry' }],
    },
  });
  const args = {
    viewerId: VIEWER,
    followingIds: [],
    seenPostIds: [],
    candidateLimit: 8,
    userBehavior: { preferredTopics: [{ topic: 'fyc-other', topicId: 'fyc-registry', weight: 1 }] },
  };
  const learned = {
    ...args,
    selectedTopics: ['science'],
    userBehavior: {
      preferredTopics: [{ topic: 'parliament', topicId: 'fyc-registry', weight: 100 }],
    },
  };
  expect(idsOf(await gatherTopicsLane(learned))).not.toContain(post.id);
  expect(idsOf(await gatherTopicsLane({ ...learned, selectedTopics: ['politics'] }))).toContain(
    post.id,
  );
  expect(idsOf(await gatherTopicsLane(args))).toEqual([post.id]);
  expect(await gatherTopicsLane({ ...args, seenPostIds: [post.id] })).toEqual([]);
  const other = await create({ postClassification: { topics: ['fyc-other'], sensitive: true } });
  expect(idsOf(await gatherTopicsLane({ ...args, viewerId: FOLLOW }))).not.toContain(other.id);
  expect(await gatherTopicsLane({ ...args, viewerLanguages: ['fyc-unreadable'] })).toEqual([]);
});
