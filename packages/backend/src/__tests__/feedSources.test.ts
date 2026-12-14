/**
 * The engine SOURCE modules, against a real database.
 *
 * The suite this replaces mocked `Post.find` and asserted the KEYS of the query
 * object each source built. That is dead twice over: there is no query object to
 * inspect any more, and a query shape never proved the rows were right — a
 * predicate that renders a correlated column BARE compiles, runs, matches
 * nothing and raises nothing. So every case below states an exact id set.
 *
 * Four guarantees are load-bearing here, and each is the reason its case exists:
 *
 *  1. **Authorship is a CORRELATED subquery.** `followedAuthorsSql` /
 *     `authorFeedSql` are `exists (select 1 from post_authorships where post_id
 *     = posts.id …)`. Mis-render the correlation and every author feed is simply
 *     EMPTY, with no error. Each case asserts a NON-EMPTY exact set, including a
 *     post the author only COLLABORATED on.
 *  2. **Root-vs-reply is the stored `is_reply`, in BOTH directions.** The
 *     profile `posts` tab used to let a federated reply — one whose parent
 *     Mention never imported, so `parent_post_id` is null — through as a thread
 *     root; the `replies` tab correspondingly lost it. Both directions are
 *     asserted, on one fixture set.
 *  3. **The author feed's sort axis and its cursor axis must be the SAME one.**
 *     A federated post is imported with a remote `created_at` and a
 *     locally-minted id, so id order is not time order. The paging case builds
 *     that disagreement explicitly: the older post carries the LARGER id, so an
 *     id-bounded keyset would skip it forever ("the boost disappears from the
 *     profile feed").
 *  4. **A profile-visibility gate covers EVERY tab.** Post-level `visibility:
 *     public` is not sufficient — a private profile is private on the media tab
 *     too.
 *
 * ## Two things about running against a SHARED database
 *
 * The harness gives the whole run ONE throwaway database, and vitest runs files
 * in parallel, so other suites are writing posts while these cases read. Two
 * consequences, both deliberate:
 *
 *  - Fixtures are stamped fractionally in the FUTURE ({@link HORIZON}). Several
 *    sources below are CAPPED newest-first reads over the entire corpus, and
 *    pinning this suite's rows ahead of every concurrently-written row is what
 *    makes "the capped page is exactly these" a determinate question instead of
 *    a race.
 *  - A corpus-wide read is compared through {@link suiteIdsOf}, which keeps only
 *    the ids this suite created. A naturally-scoped read (one whose predicate
 *    already names this suite's authors, hashtags or topics) is compared through
 *    {@link idsOf} instead, so it also proves NOTHING EXTRA came back.
 */

import { gatherTopicsLane } from '../mtn/feed/feeds/forYouCandidateSources';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'bun:test';
import { eq, inArray, sql } from 'drizzle-orm';
import { PostType, PostVisibility } from '@mention/shared-types';

import { config } from '../config';
import { closePostgres, connectPostgres, type Database } from '../db/postgres';
import { runWithQueryAccounting } from '../db/queryMetrics';
import { bookmarks, lanes, likes, postContentVariants, posts, userSettings } from '../db/schema';
import { insertPostRecord } from '../db/posts/postRepository';
import type { PostRecord, PostRecordInput } from '../db/posts/postRecord';
import {
  followingSource,
  globalDiscoverySource,
  trendingSource,
  topicSource,
} from '../mtn/feed/engine/sources/forYouSources';
import { videosSource } from '../mtn/feed/engine/sources/discoverySources';
import {
  authoredSource,
  keywordsSource,
  laneSource,
  savedSource,
} from '../mtn/feed/engine/sources/userSources';
import { standaloneNumberIds } from '../mtn/feed/recommendationEligibility';
import { encodeChronoCursor } from '../utils/chronoCursor';
import type { CandidatePost, FeedEngineContext } from '../mtn/feed/engine/types';

let db: Database;
let previousQueryMetrics: boolean;
const created: string[] = [];
const settingsOwners: string[] = [];
/** Lanes the suite created, deleted after its posts in the same `afterEach`. */
const laneIds: string[] = [];
const likedPostIds: string[] = [];
/** A lane name has a per-publisher unique index; a counter is enough. */
let laneSeq = 0;

const VIEWER = 'feedsrc-viewer';
const FOLLOW = 'feedsrc-follow';
const STRANGER = 'feedsrc-stranger';
/**
 * The two extremes this file needs, owned by this file.
 *
 * Only their ORDER matters — the fixture is "an older post carrying a larger
 * id" — so the values are free, and they must not be values another suite also
 * inserts as a post id: files run in parallel against one database and
 * `posts.id` is the primary key. `feedCursor.test.ts` used to insert both of
 * these, so whichever file got there second died on a duplicate key.
 */
const FEED_SOURCES_LOW_ID = '5e07ce0000000000000000a1';
const FEED_SOURCES_HIGH_ID = '5e07cefffffffffffffffff1';

const AUTHOR = 'feedsrc-author';

/** See the module docblock — every fixture leads the corpus in `created_at`. */
const HORIZON = Date.now() + 60_000;

/** A fixture timestamp, offset from {@link HORIZON} so orderings are explicit. */
function at(offsetMs: number): Date {
  return new Date(HORIZON + offsetMs);
}

async function create(overrides: Partial<PostRecordInput> = {}): Promise<PostRecord> {
  const owner = overrides.oxyUserId === undefined ? AUTHOR : overrides.oxyUserId;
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

/** Give `oxyUserId` a profile-visibility setting for the author-feed gate. */
async function setProfileVisibility(
  oxyUserId: string,
  visibility: 'public' | 'private' | 'followers_only',
): Promise<void> {
  settingsOwners.push(oxyUserId);
  await db.insert(userSettings).values({ oxyUserId, privacyProfileVisibility: visibility });
}

/** Every id a source returned, in order — for a read the predicate already scopes. */
function idsOf(records: readonly CandidatePost[]): string[] {
  return records.map((record) => record.id);
}

/** The ids THIS suite created, in order — for a read that sweeps the whole corpus. */
function suiteIdsOf(records: readonly CandidatePost[]): string[] {
  const mine = new Set(created);
  return records.map((record) => record.id).filter((id) => mine.has(id));
}

beforeAll(async () => {
  previousQueryMetrics = config.postgres.queryMetricsEnabled;
  config.postgres.queryMetricsEnabled = true;
  db = await connectPostgres();
});

afterEach(async () => {
  const ids = created.splice(0);
  // Child rows (authorships, media, bookmarks) go with the post by cascade.
  if (ids.length > 0) await db.delete(posts).where(inArray(posts.id, ids));
  const liked = likedPostIds.splice(0);
  if (liked.length > 0) await db.delete(likes).where(inArray(likes.postId, liked));
  // After the posts — see `laneIds`.
  const usedLanes = laneIds.splice(0);
  if (usedLanes.length > 0) await db.delete(lanes).where(inArray(lanes.id, usedLanes));
  const owners = settingsOwners.splice(0);
  if (owners.length > 0)
    await db.delete(userSettings).where(inArray(userSettings.oxyUserId, owners));
});

afterAll(async () => {
  await closePostgres();
  config.postgres.queryMetricsEnabled = previousQueryMetrics;
});

describe('the following source', () => {
  /**
   * The correlated authorship subquery, asserted on rows.
   *
   * Mutation: break the correlation in `followedAuthorsSql` (compare
   * `post_authorships.post_id` to anything but `posts.id`) and this goes red
   * with an EMPTY result — the exact silent failure it guards.
   */
  it("gathers a followed author's public posts, including ones they only collaborated on", async () => {
    const own = await create({ oxyUserId: FOLLOW, createdAt: at(0) });
    const collaborated = await create({
      oxyUserId: STRANGER,
      authorship: [
        { oxyUserId: STRANGER, role: 'owner', status: 'accepted' },
        { oxyUserId: FOLLOW, role: 'collaborator', status: 'accepted' },
      ],
      createdAt: at(-1_000),
    });
    // Each of the following must NOT appear.
    await create({
      oxyUserId: STRANGER,
      authorship: [
        { oxyUserId: STRANGER, role: 'owner', status: 'accepted' },
        // An invitee is not an author until they consent.
        { oxyUserId: FOLLOW, role: 'collaborator', status: 'pending' },
      ],
    });
    await create({ oxyUserId: FOLLOW, visibility: PostVisibility.FOLLOWERS_ONLY });
    await create({
      oxyUserId: FOLLOW,
      type: PostType.REPOST,
      boostOf: own.id,
      content: { variants: [] },
    });
    await create({ oxyUserId: FOLLOW, createdAt: new Date(HORIZON - 30 * 24 * 60 * 60 * 1000) });
    await create({ oxyUserId: STRANGER });

    const ctx: FeedEngineContext = {
      currentUserId: VIEWER,
      followingIds: [FOLLOW],
      seenPostIds: [],
    };
    // Naturally scoped: the predicate names FOLLOW, so nothing else can match.
    expect(idsOf(await followingSource.gather(ctx, {}, 60))).toEqual([own.id, collaborated.id]);
  });

  it('serves the timeline variant followers-only posts the For You lane withholds', async () => {
    /**
     * The two variants of ONE source differ in exactly this: the ranked For You
     * lane is PUBLIC-only, the chronological Following feed also carries
     * followers-only posts from authors the viewer actually follows (and the
     * viewer's own).
     */
    const followPublic = await create({ oxyUserId: FOLLOW, createdAt: at(0) });
    const followPrivateToFollowers = await create({
      oxyUserId: FOLLOW,
      visibility: PostVisibility.FOLLOWERS_ONLY,
      createdAt: at(-1_000),
    });
    const ownFollowersOnly = await create({
      oxyUserId: VIEWER,
      visibility: PostVisibility.FOLLOWERS_ONLY,
      createdAt: at(-2_000),
    });
    await create({ oxyUserId: STRANGER });

    const ctx: FeedEngineContext = {
      currentUserId: VIEWER,
      followingIds: [FOLLOW],
      subscribedListMemberIds: [],
    };
    expect(idsOf(await followingSource.gather(ctx, { timeline: true }, 31))).toEqual([
      followPublic.id,
      followPrivateToFollowers.id,
      ownFollowersOnly.id,
    ]);
  });

  it('includes community-only subscriptions but keeps Following Direct to authors', async () => {
    const own = await create({ oxyUserId: VIEWER, createdAt: at(-1_000) });
    const community = await create({
      oxyUserId: STRANGER,
      communityOxyUserId: 'feedsrc-community',
    });
    const ctx: FeedEngineContext = {
      currentUserId: VIEWER,
      followingIds: [],
      subscribedListMemberIds: [],
      followedCommunityIds: ['feedsrc-community'],
    };
    expect(idsOf(await followingSource.gather(ctx, { timeline: true }, 31))).toEqual([
      community.id,
      own.id,
    ]);
    expect(idsOf(await followingSource.gather(ctx, {}, 31))).toEqual([community.id]);
    expect(
      idsOf(await followingSource.gather(ctx, { timeline: true, directOnly: true }, 31)),
    ).toEqual([]);
  });

  it('bounds ranked source windows at the session clock and advances through excluded candidates', async () => {
    const visible: PostRecord[] = [];
    for (let n = 0; n < 4; n += 1)
      visible.push(await create({ oxyUserId: FOLLOW, createdAt: at(-1000 * (n + 1)) }));
    await create({ oxyUserId: FOLLOW, createdAt: at(10_000) });
    const ctx: FeedEngineContext = {
      currentUserId: VIEWER,
      followingIds: [FOLLOW],
      paginationSession: true,
      rankingAsOf: HORIZON,
      seenPostIds: [visible[3].id],
    };
    const first = await followingSource.gather(ctx, {}, 2);
    expect(idsOf(first)).toEqual(visible.slice(0, 2).map((p) => p.id));
    const second = await followingSource.gather(
      { ...ctx, seenPostIds: [...(ctx.seenPostIds ?? []), ...first.map((p) => p.id)] },
      {},
      2,
    );
    expect(idsOf(second)).toEqual([visible[2].id]);
  });

  it('returns nothing for an anonymous viewer', async () => {
    await create({ oxyUserId: FOLLOW });
    expect(await followingSource.gather({ seenPostIds: [] }, {}, 60)).toEqual([]);
  });
});

describe('the topic source', () => {
  /**
   * Regression: "a topic trends but its page shows no posts".
   *
   * `TrendingService` counts a topic from the registry-linked
   * `postClassification.topicRefs` OR the slug-only `postClassification.topics`.
   * The topic feed used to match only the latter, so a post classified with a
   * canonical `topicRefs` entry and no matching slug was counted as trending yet
   * never returned. `topicSlugSql` unions indexed topic-reference and
   * array-containment identities — both halves
   * are asserted, on posts that carry only ONE of the two encodings.
   */
  it('matches a topic through topicRefs alone and through the slug list alone', async () => {
    const viaRefs = await create({
      createdAt: at(0),
      postClassification: { topics: ['feedsrc-news'], topicRefs: [{ name: 'feedsrc-tech' }] },
    });
    const viaSlug = await create({
      createdAt: at(-1_000),
      postClassification: { topics: ['feedsrc-tech'] },
    });
    await create({
      postClassification: { topics: ['feedsrc-sports'], topicRefs: [{ name: 'feedsrc-sports' }] },
    });
    await create({
      visibility: PostVisibility.FOLLOWERS_ONLY,
      postClassification: { topics: ['feedsrc-tech'] },
    });
    await create({ status: 'draft', postClassification: { topics: ['feedsrc-tech'] } });

    // The slug arrives from a URL segment and is normalized once, in
    // `normalizeTopicSlug` — a mixed-case request must find the stored slugs.
    const gathered = await topicSource.gather(
      { currentUserId: VIEWER },
      { slug: 'FEEDSRC-Tech' },
      31,
    );
    expect(idsOf(gathered)).toEqual([viaRefs.id, viaSlug.id]);
  });

  it('recovers older unlabelled posts in the requested language and rechecks cached ids after edits', async () => {
    const article = (text: string, language: string) =>
      create({
        content: { variants: [{ source: 'author', tag: language, text }] },
        postClassification: { topics: [], languages: [language] },
      });
    const science = await article('Un telescopio para observar las estrellas', 'es');
    const sports = await article('El equipo de fútbol presenta su nueva camiseta', 'es');
    const foreign = await article('An astronomy telescope', 'en');
    await article('Puedes compartir fotos, texto, música y dibujos', 'es');
    await article('#presentación Me gusta viajar y tocar la guitarra', 'es');
    const song = await article('Fotos, música y dibujos. Mi nuevo concierto en directo', 'es');
    const tagged = await article('#presentación Mi proyecto de #Música', 'es');
    const changed = await article('Un nuevo telescopio en el observatorio', 'es');
    const read = async (slug: string) =>
      idsOf(await topicSource.gather({ viewerBaseLanguages: ['es', 'ca'] }, { slug }, 30)).filter(
        (id) => created.includes(id),
      );
    expect((await read('science')).sort()).toEqual([science.id, changed.id].sort());
    expect((await read('music')).sort()).toEqual([song.id, tagged.id].sort());
    expect(await read('sports')).toEqual([sports.id]);
    expect(await read('fútbol')).toEqual([sports.id]);
    await db
      .update(postContentVariants)
      .set({ body: 'Una tarde en la playa' })
      .where(eq(postContentVariants.postId, sports.id));
    expect(await read('sports')).toEqual([]);
    expect(await read('astronomy')).not.toContain(foreign.id);
    await db.update(posts).set({ visibility: 'private' }).where(eq(posts.id, changed.id));
    expect(await read('science')).toEqual([science.id]);
    await db
      .update(posts)
      .set({ classificationLanguages: ['en'] })
      .where(eq(posts.id, science.id));
    expect(await read('science')).toEqual([]);
  });

  it('recovers specific science feeds from parent-only records without matching sibling topics', async () => {
    const article = (text: string) =>
      create({
        createdAt: at(7200000),
        content: { variants: [{ source: 'author', tag: 'es', text }] },
        postClassification: { topics: ['science'], languages: ['es'] },
      });
    const physics = await article('Un láser de neutrinos');
    const biology = await article('Un mecanismo biológico recién descubierto');
    await article('Un estudio sobre actividad física');
    const read = async (slug: string) =>
      idsOf(
        await topicSource.gather({ viewerBaseLanguages: ['es', 'gl', 'eu', 'it'] }, { slug }, 30),
      ).filter((id) => created.includes(id));
    expect(await read('Física')).toEqual([physics.id]);
    expect(await read('biology')).toEqual([biology.id]);
  });

  it('requires real news evidence in both stored and inferred results and drops alert floods', async () => {
    const article = (text: string, topics: string[]) =>
      create({
        createdAt: at(7200000),
        content: { variants: [{ source: 'author', tag: 'es', text }] },
        postClassification: { topics, languages: ['es'] },
      });
    await article('En otras noticias, cambié de móvil', ['news']);
    await article('Tenemos noticias para ti en el podcast', []);
    await article('🚨🔥🚨 '.repeat(7) + 'ÚLTIMA HORA #noticias', ['news']);
    await article('🚨🔥🚨 '.repeat(7) + 'El nuevo telescopio', ['science']);
    await article('Los investigadores de la policía analizan las pruebas', ['science']);
    await article('Mi novela favorita de ciencia ficción', ['science']);
    const research = await article('De la ciencia ficción al telescopio espacial', ['science']);
    const headline = await article('En otras noticias, última hora desde París', ['news']);
    const tagged = await article('Tengo noticias para ti #Noticias', []);
    const read = async (slug: string) =>
      idsOf(
        await topicSource.gather({ viewerBaseLanguages: ['es', 'nl', 'eu'] }, { slug }, 30),
      ).filter((id) => created.includes(id));
    expect((await read('news')).sort()).toEqual([headline.id, tagged.id].sort());
    expect(await read('science')).toEqual([research.id]);
  });

  it('requires a topic signal beyond conversational prose in localized subject feeds', async () => {
    const make = async (text: string, parentPostId?: string) =>
      create({
        parentPostId,
        createdAt: at(7200000),
        content: { variants: [{ source: 'author', tag: 'es', text }] },
        postClassification: { topics: [], languages: ['es'] },
      });
    const root = await make('Los resultados del torneo de tenis');
    const shoe = await make('Recuperó los tenis');
    const group = await make('[@Uno](uno@masto.es) [@Dos](dos@masto.es) ¿Y el tenis?');
    const reply = await make('Ya lo hablamos al salir del tenis', root.id);
    const tagged = await make('Nuestro vídeo de hoy #tenis', root.id);
    const ids = idsOf(
      await topicSource.gather({ viewerBaseLanguages: ['es', 'pt'] }, { slug: 'tennis' }, 15),
    );
    expect(ids).toContain(root.id);
    expect(ids).toContain(tagged.id);
    for (const post of [shoe, group, reply]) expect(ids).not.toContain(post.id);
  });

  it('keeps auto-classified chatter off curated pages while preserving explicit hashtags', async () => {
    const make = async (text: string) =>
      create({
        createdAt: at(9600000),
        content: { variants: [{ source: 'author', tag: 'es', text }] },
        postClassification: { topics: ['music'], languages: ['es'] },
      });
    const address = '[@Uno](uno@masto.es) [@Dos](dos@masto.es)';
    const chatter = await make(address + ' no recuerdo las canciones');
    const tagged = await make(address + ' nuestra nueva canción #música');
    const ids = idsOf(
      await topicSource.gather({ viewerBaseLanguages: ['es', 'fr'] }, { slug: 'music' }, 15),
    );
    expect(ids).not.toContain(chatter.id);
    expect(ids).toContain(tagged.id);
  });

  it('reuses localized evidence in personalized discovery and rechecks edits, privacy and exclusions', async () => {
    const languages = ['es', 'eu', 'gl'];
    const article = (text: string, language = 'es') =>
      create({
        createdAt: at(-90000),
        content: { variants: [{ source: 'author', tag: language, text }] },
        postClassification: { topics: [], languages: [language] },
      });
    const good = await article('Un telescopio para observar las estrellas');
    const seen = await article('Astronomía y astrofísica');
    const foreign = await article('Astronomy and physics', 'en');
    const politics = await article('El debate electoral sobre la investigación científica');
    const changed = await article('El telescopio en el observatorio');
    await topicSource.gather({ viewerBaseLanguages: languages }, { slug: 'science' }, 20);
    await db
      .update(posts)
      .set({ visibility: PostVisibility.FOLLOWERS_ONLY })
      .where(eq(posts.id, changed.id));
    const read = async () =>
      idsOf(
        await gatherTopicsLane({
          viewerId: VIEWER,
          followingIds: [],
          selectedTopics: ['Ciencia'],
          seenPostIds: [seen.id],
          viewerLanguages: languages,
          candidateLimit: 12,
        }),
      );
    const ids = await read();
    expect(ids).toContain(good.id);
    for (const post of [foreign, seen, changed, politics]) expect(ids).not.toContain(post.id);
    await db
      .update(postContentVariants)
      .set({ body: 'Una receta familiar de cocina' })
      .where(eq(postContentVariants.postId, good.id));
    expect(await read()).not.toContain(good.id);
  });

  it.each([1, 12])(
    'recovers missing choices when twelve indexed hits come from %i authors',
    async (writers) => {
      const language = 'feedsrc-subjects-' + writers;
      const article = (author: string, text: string, topics: string[], offset: number) =>
        create({
          createdAt: at(9500000 + offset),
          oxyUserId: author,
          content: { variants: [{ source: 'author', tag: 'es', text }] },
          postClassification: { topics, languages: [language] },
        });
      const music = await article('music-composer', 'La partitura de mi nuevo concierto', [], 0);
      const independent = await article(
        'observatory',
        'Observando con el telescopio espacial',
        [],
        1,
      );
      for (let i = 0; i < 18; i++) {
        await article(
          'publisher-' + (i % writers),
          'Nueva imagen de una nave espacial',
          ['astronomy'],
          i + 2,
        );
      }
      const viewerLanguages = [language];
      await topicSource.gather({ viewerBaseLanguages: viewerLanguages }, { slug: 'music' }, 20);
      const read = (selectedTopics: string[], seenPostIds: string[] = []) =>
        gatherTopicsLane({
          viewerId: VIEWER,
          followingIds: [],
          viewerLanguages,
          selectedTopics,
          seenPostIds,
          candidateLimit: 12,
        });
      const result = await read(['Ciencia', 'Música']);
      expect(result).toHaveLength(12);
      expect(new Set(idsOf(result)).size).toBe(12);
      expect(idsOf(result)).toContain(music.id);
      if (writers === 1) expect(idsOf(result)).toContain(independent.id);
      expect(idsOf(await read(['Ciencia']))).not.toContain(music.id);
      expect(idsOf(await read(['Ciencia', 'Música'], [music.id]))).not.toContain(music.id);
    },
  );

  it('reaches another publisher beyond a prolific author without disturbing chronology', async () => {
    const owner = 'feedsrc-localized-publisher';
    try {
      await db.execute(sql`
        insert into posts (id, oxy_user_id, created_at, classification_languages, classification_topics)
        select left(md5('feedsrc-prolific-' || n),24), ${owner},
          ${at(86400000).toISOString()}::timestamptz, array['es'],
          case when n <= 12 then array['science'] end
        from generate_series(1,512) n
      `);
      const next = await create({
        createdAt: at(86000000),
        content: { variants: [{ source: 'author', tag: 'es', text: 'Telescopio espacial' }] },
        postClassification: { topics: [], languages: ['es'] },
      });
      const result = await topicSource.gather(
        { viewerBaseLanguages: ['es', 'it'] },
        { slug: 'science' },
        20,
      );
      expect(result[12]?.id).toBe(next.id);
    } finally {
      await db.delete(posts).where(eq(posts.oxyUserId, owner));
    }
  });

  it('checks the focus of classified lists and incidental details without dropping concerts or tags', async () => {
    const make = async (text: string, topics = ['music']) =>
      create({
        createdAt: at(7200000),
        content: { variants: [{ source: 'author', tag: 'es', text }] },
        postClassification: { topics, languages: ['es'] },
      });
    const links = Array.from(
      { length: 5 },
      (_, i) => `- Documental ${i === 3 ? 'Hip hop' : 'Paisaje'}\nhttps://example.org/${i}`,
    ).join('\n');
    const list = await make('Una colección de documentales\n' + links, [
      'movies',
      'hip-hop',
      'music',
    ]);
    const player = await make('He actualizado el reproductor de música en mi web');
    const film = await make('La película destaca por su fotografía y música y su dirección');
    const welcome = await make('Con flores y música de banda recibieron a la delegación');
    const release = await make('Actualicé el reproductor de música para el nuevo concierto');
    const author = await make('Acabo de publicar la partitura de mi última obra', []);
    const tagged = await make('Mi reproductor de música #Música');
    const scope = { viewerBaseLanguages: ['es', 'pt', 'ca'] };
    const read = async (slug: string) => idsOf(await topicSource.gather(scope, { slug }, 20));
    const music = await read('music');
    for (const post of [list, player, film, welcome]) expect(music).not.toContain(post.id);
    for (const post of [release, author, tagged]) expect(music).toContain(post.id);
    expect(await read('documentaries')).toContain(list.id);
    expect(await read('hip-hop')).not.toContain(list.id);
  });

  it('continues inferred subjects past a full language window and tied timestamps', async () => {
    const owner = 'feedsrc-localized-gap';
    const options = { viewerBaseLanguages: ['es', 'gl'] };
    const article = async (text: string) =>
      create({
        createdAt: at(-600000),
        content: { variants: [{ source: 'author', tag: 'es', text }] },
        postClassification: { topics: [], languages: ['es'] },
      });
    try {
      await db.execute(sql`
        insert into posts (id, oxy_user_id, created_at, classification_languages)
        select 'feedsrc-language-' || n, ${owner}, ${at(0).toISOString()}::timestamptz, array['es']
        from generate_series(1,512) n
      `);
      const a = await article('LaLiga presenta la nueva temporada');
      const b = await article('Dos goles en la Copa Libertadores');
      const other = await article('Resultado de la Euroliga de baloncesto');
      const slug = { slug: 'football' };
      const [first, second] = [a, b].sort((a, b) => (a.id > b.id ? -1 : 1));
      const read = async (cursor?: string) =>
        idsOf(await topicSource.gather({ ...options, cursor }, slug, 1));
      expect(await read()).toEqual([first.id]);
      expect(await read(encodeChronoCursor(first.createdAt, first.id))).toEqual([second.id]);
      expect(await read(first.id)).toEqual([second.id]);
      expect(await read(encodeChronoCursor(second.createdAt, second.id))).not.toContain(first.id);
      expect(idsOf(await topicSource.gather(options, { slug: 'basketball' }, 1))).toEqual([
        other.id,
      ]);
      await db
        .update(posts)
        .set({ visibility: PostVisibility.FOLLOWERS_ONLY })
        .where(eq(posts.id, first.id));
      expect(await read()).toEqual([second.id]);
    } finally {
      await db.delete(posts).where(eq(posts.oxyUserId, owner));
    }
  });

  it('preserves a continuation even when two language windows have no subject hits', async () => {
    const owner = 'feedsrc-localized-continuation';
    const options = { viewerBaseLanguages: ['es', 'ca', 'gl'] };
    const topic = { slug: 'basketball' };
    let cursor: string | undefined;
    try {
      await db.execute(sql`
        insert into posts (id, oxy_user_id, created_at, classification_languages)
        select left(md5('feedsrc-continuation-' || n),24), ${owner},
          ${at(86400000).toISOString()}::timestamptz, array['es']
        from generate_series(1,1024) n
      `);
      const article = await create({
        createdAt: at(86000000),
        content: { variants: [{ source: 'author', tag: 'es', text: 'Baloncesto en Madrid' }] },
        postClassification: { topics: [], languages: ['es'] },
      });
      const first = await topicSource.gather(
        {
          ...options,
          onScanLimit(edge) {
            cursor = encodeChronoCursor(edge.createdAt, edge.id);
          },
        },
        topic,
        1,
      );
      expect(first).toHaveLength(0);
      expect(cursor).toBeDefined();
      expect(idsOf(await topicSource.gather({ ...options, cursor }, topic, 1))).toEqual([
        article.id,
      ]);
    } finally {
      await db.delete(posts).where(eq(posts.oxyUserId, owner));
    }
  });

  it('includes children when reading a subject without expanding a child into siblings', async () => {
    const child = await create({
      createdAt: at(0),
      postClassification: { topics: ['astronomy'], languages: ['es'] },
    });
    const sibling = await create({
      createdAt: at(-1000),
      postClassification: { topics: [], topicRefs: [{ name: 'biology' }], languages: ['es'] },
    });
    const read = async (slug: string) =>
      idsOf(await topicSource.gather({ viewerBaseLanguages: ['es'] }, { slug }, 30)).filter(
        (i) => i === child.id || i === sibling.id,
      );
    expect(await read('science')).toEqual([child.id, sibling.id]);
    expect(await read('astronomy')).toEqual([child.id]);
  });

  it('keeps topic pages readable, including translations and sparse historical matches', async () => {
    const slug = 'topic-language-scope';
    const make = async (language: string, n: number) =>
      create({
        createdAt: at(-n * 1000),
        postClassification: { topics: [slug], languages: [language] },
      });
    const en = await make('en', 0);
    const es = await make('es', 1);
    const translated = await make('fr', 2);
    await db
      .update(posts)
      .set({ translatedLanguages: ['es'] })
      .where(eq(posts.id, translated.id));
    const read = async (lang: string, cap: number) =>
      idsOf(await topicSource.gather({ viewerBaseLanguages: [lang] }, { slug }, cap));
    expect(await read('es', 1)).toEqual([es.id]);
    expect(await read('es', 8)).toEqual([es.id, translated.id]);
    expect(await read('en', 8)).toEqual([en.id]);
    expect(await read('ja', 8)).toEqual([]);
  });

  it('reaches a historically common topic after a full recent window with no hits', async () => {
    const slug = 'feedsrc-history';
    // Just beyond the 4096 recent rows with enough older matches to
    // saturate the 257-id probe. Larger fixtures pay for every FK cascade.
    const owner = 'feedsrc-historical-probe';
    try {
      await db.execute(sql`
        insert into posts (id, oxy_user_id, created_at, classification_topics)
        select 'feedsrc-history-' || n, ${owner}, ${at(0).toISOString()}::timestamptz - n * interval '1 second',
           case when n > 4100 then array[${slug}::text] end
        from generate_series(1,4400) n
      `);
      // No matching language in the newest band of originals. The
      // second band still recovers an unlabelled post via its body.
      const older = await create({
        createdAt: at(-4500000),
        content: { variants: [{ source: 'author', tag: 'es', text: 'Baloncesto en Madrid' }] },
        postClassification: { topics: [], languages: ['es'] },
      });
      const sports = await topicSource.gather(
        { viewerBaseLanguages: ['es', 'eu'] },
        { slug: 'sports' },
        10,
      );
      expect(idsOf(sports)).toContain(older.id);
      const result = await topicSource.gather({}, { slug }, 3);
      expect(idsOf(result)).toEqual([
        'feedsrc-history-4101',
        'feedsrc-history-4102',
        'feedsrc-history-4103',
      ]);
      await runWithQueryAccounting(async (queries) => {
        const next = await topicSource.gather(
          { currentUserId: VIEWER },
          { slug: slug.toUpperCase() },
          3,
        );
        expect(idsOf(next)).toEqual(idsOf(result));
        expect(queries.count).toBe(2);
      });
      // An id is only a hint. Honor a privacy change, a reclassification
      // and a new post, and continue below the old boundary to refill.
      await db
        .update(posts)
        .set({ visibility: PostVisibility.FOLLOWERS_ONLY })
        .where(eq(posts.id, result[0].id));
      await db.update(posts).set({ classificationTopics: [] }).where(eq(posts.id, result[1].id));
      const fresh = await create({ createdAt: at(1000), postClassification: { topics: [slug] } });
      const refreshed = await topicSource.gather({}, { slug }, 3);
      expect(idsOf(refreshed)).toEqual([fresh.id, result[2].id, 'feedsrc-history-4104']);
    } finally {
      await db.delete(posts).where(eq(posts.oxyUserId, owner));
    }
  }, 30000);

  it('deduplicates both topic encodings and preserves nullable arrays and chronological cursors', async () => {
    const newest = await create({
      createdAt: at(0),
      postClassification: {
        topics: ['feedsrc-topic-page'],
        topicRefs: [{ name: 'feedsrc-topic-page' }],
      },
    });
    const refsOnly = await create({
      createdAt: at(-1_000),
      postClassification: { topicRefs: [{ name: 'feedsrc-topic-page' }] },
    });
    await db.update(posts).set({ classificationTopics: null }).where(eq(posts.id, refsOnly.id));
    const oldest = await create({
      createdAt: at(-2_000),
      postClassification: { topics: ['feedsrc-topic-page'] },
    });
    const params = { slug: 'feedsrc-topic-page' };
    await runWithQueryAccounting(async (queries) => {
      const first = await topicSource.gather({}, params, 2);
      expect(idsOf(first)).toEqual([newest.id, refsOnly.id]);
      // One bounded window plus one assembly. Missing the refs-only row here
      // would silently pass correctness via the slower historical fallback.
      expect(queries.count).toBe(2);
    });
    expect(
      idsOf(
        await topicSource.gather(
          { cursor: encodeChronoCursor(refsOnly.createdAt, refsOnly.id) },
          params,
          2,
        ),
      ),
    ).toEqual([oldest.id]);
    expect(await topicSource.gather({}, { slug: 'feedsrc-absent-topic' }, 2)).toEqual([]);
  });
});

describe('public discovery modules', () => {
  for (const source of [globalDiscoverySource, trendingSource]) {
    it(`${source.id} works without a viewer and enforces language, visibility, safety and seen IDs`, async () => {
      const language = 'feedsrc-es';
      const postClassification = { languages: [language] };
      const visible = await create({ postClassification });
      const seen = await create({ postClassification });
      await create({ postClassification, visibility: PostVisibility.FOLLOWERS_ONLY });
      await create({ postClassification, metadata: { isSensitive: true } });
      await create({ postClassification: { languages: ['feedsrc-en'] } });
      const result = await source.gather(
        {
          viewerBaseLanguages: [language],
          seenPostIds: [seen.id],
          paginationSession: true,
          rankingAsOf: HORIZON + 1000,
        },
        {},
        20,
      );
      expect(suiteIdsOf(result)).toEqual([visible.id]);
    });
  }
});

describe('the global discovery source', () => {
  /**
   * The discovery lane's QUERY-level safety is the three sensitive FLAGS only.
   * The NSFW-hashtag half is applied in code to the merged pool
   * (`forYouCandidateSources`), so a hashtag-only post is expected HERE and
   * absent THERE — asserting both halves in their own place is what keeps a
   * future "simplification" from collapsing them into one.
   */
  it('excludes every flavour of flagged-sensitive post but not an NSFW hashtag', async () => {
    const clean = await create({ createdAt: at(0) });
    const nsfwTagOnly = await create({ createdAt: at(-1_000), hashtags: ['nsfw'] });
    await create({ postClassification: { sensitive: true } });
    await create({ metadata: { isSensitive: true } });
    await create({
      federation: { activityId: `https://remote.example/notes/${Date.now()}`, sensitive: true },
    });

    const gathered = await globalDiscoverySource.gather(
      { currentUserId: VIEWER, followingIds: [], seenPostIds: [] },
      {},
      20,
    );
    expect(suiteIdsOf(gathered)).toEqual([clean.id, nsfwTagOnly.id]);
  });
});

describe('the videos source', () => {
  /** A post carrying one video media row, with the metadata the filter reads. */
  function videoPost(
    media: {
      durationSec?: number;
      orientation?: 'portrait' | 'landscape';
      width?: number;
      height?: number;
    },
    overrides: Partial<PostRecordInput> = {},
  ): Promise<PostRecord> {
    return create({
      type: PostType.VIDEO,
      content: {
        variants: [{ source: 'author', text: 'clip' }],
        media: [{ id: 'feedsrc-media', type: 'video', ...media }],
      },
      ...overrides,
    });
  }

  const PORTRAIT = { durationSec: 30, orientation: 'portrait' as const, width: 1080, height: 1920 };

  it('keeps portrait videos of known-sufficient duration and drops the rest', async () => {
    const portrait = await videoPost(PORTRAIT, { createdAt: at(0) });
    // UNKNOWN IS NOT A VALUE: `durationSec` is absent on ~94% of production
    // video items, so the duration rule applies when known and ABSTAINS when
    // not. A plain `>=` here discarded the corpus rather than enforcing a policy.
    const unknownDuration = await videoPost(
      { orientation: 'portrait', width: 1080, height: 1920 },
      { createdAt: at(-1_000) },
    );
    const seen = await videoPost(PORTRAIT);
    await videoPost({ ...PORTRAIT, orientation: 'landscape' });
    await videoPost({ ...PORTRAIT, durationSec: 5 });
    // No persisted dimensions — `width > 0` is NULL, which excludes the row.
    await videoPost({ durationSec: 30, orientation: 'portrait' });
    await videoPost(PORTRAIT, { postClassification: { sensitive: true } });
    await videoPost(PORTRAIT, { visibility: PostVisibility.FOLLOWERS_ONLY });
    await create({
      type: PostType.IMAGE,
      content: {
        variants: [{ source: 'author', text: 'pic' }],
        media: [
          { id: 'feedsrc-img', type: 'image', width: 800, height: 600, orientation: 'portrait' },
        ],
      },
    });

    const gathered = await videosSource.gather(
      { currentUserId: VIEWER, seenPostIds: [seen.id] },
      {},
      500,
    );
    expect(suiteIdsOf(gathered)).toEqual([portrait.id, unknownDuration.id]);
  });

  it('honours the orientation and duration filters the client can send', async () => {
    const portrait = await videoPost(PORTRAIT, { createdAt: at(0) });
    const landscape = await videoPost(
      { ...PORTRAIT, orientation: 'landscape' },
      { createdAt: at(-1_000) },
    );
    const short = await videoPost({ ...PORTRAIT, durationSec: 12 }, { createdAt: at(-2_000) });
    // Under 10 s a video is GIF-like (`isGifLikeMedia`): no floor a client sends brings it back.
    await videoPost({ ...PORTRAIT, durationSec: 5 }, { createdAt: at(-3_000) });

    const wide = await videosSource.gather(
      { currentUserId: VIEWER, seenPostIds: [], videoFilters: { orientation: 'landscape' } },
      {},
      500,
    );
    expect(suiteIdsOf(wide)).toEqual([landscape.id]);

    const shortAllowed = await videosSource.gather(
      { currentUserId: VIEWER, seenPostIds: [], videoFilters: { minDurationSec: 3 } },
      {},
      500,
    );
    expect(suiteIdsOf(shortAllowed)).toEqual([portrait.id, short.id]);
  });
});

describe('the keywords source', () => {
  it('matches a hashtag case-insensitively against the stored canonical array', async () => {
    const tagged = await create({ createdAt: at(0), hashtags: ['feedsrccats'] });
    await create({ hashtags: ['feedsrcdogs'] });
    await create({ hashtags: [] });
    const untagged = await create();
    await db.update(posts).set({ hashtags: null }).where(eq(posts.id, untagged.id));

    // The caller's tag is lowercased; the stored array is already canonical.
    const gathered = await keywordsSource.gather({}, { hashtags: ['FeedsrcCats'] }, 31);
    expect(idsOf(gathered)).toEqual([tagged.id]);
  });

  /**
   * The body lives in `post_content_variants`, so a keyword match is a
   * correlated EXISTS over that child table — the same shape as the authorship
   * subquery and the same silent failure if the correlation is lost.
   */
  it("matches a keyword in ANY rendition's body, or in the hashtag array", async () => {
    const inPrimaryBody = await create({
      createdAt: at(0),
      content: { variants: [{ source: 'author', tag: 'en', text: 'about feedsrcwidgets today' }] },
    });
    const inTranslation = await create({
      createdAt: at(-1_000),
      content: {
        variants: [
          { source: 'author', tag: 'en', text: 'nothing to see' },
          { source: 'machine', tag: 'es', text: 'sobre feedsrcwidgets hoy' },
        ],
      },
    });
    const inHashtags = await create({ createdAt: at(-2_000), hashtags: ['feedsrcwidgets'] });
    await create({ content: { variants: [{ source: 'author', text: 'unrelated' }] } });
    // A nullable overlap must not hide a true body-match branch of the OR.
    await db.update(posts).set({ hashtags: null }).where(eq(posts.id, inPrimaryBody.id));

    const gathered = await keywordsSource.gather({}, { keywords: ['FeedsrcWidgets'] }, 31);
    expect(idsOf(gathered)).toEqual([inPrimaryBody.id, inTranslation.id, inHashtags.id]);
  });

  it('returns nothing when given neither hashtags nor keywords', async () => {
    await create({ hashtags: ['feedsrccats'] });
    expect(await keywordsSource.gather({}, {}, 31)).toEqual([]);
  });
});

describe('the authored source (the profile feed)', () => {
  /**
   * THE reply-classification regression, asserted in BOTH directions on one
   * fixture set.
   *
   * A federated reply arrives with `federation.inReplyTo` set and no
   * `parent_post_id` (Mention never imported the parent). Reading "is a root" as
   * `parent_post_id IS NULL` promoted it onto the profile's main tab AND lost it
   * from the replies tab. The stored `is_reply` answers for both encodings, so
   * both tabs are checked against the same posts.
   */
  it('splits roots from replies under both parent encodings', async () => {
    const root = await create({ oxyUserId: AUTHOR, createdAt: at(0) });
    const nativeReply = await create({
      oxyUserId: AUTHOR,
      createdAt: at(-1_000),
      parentPostId: root.id,
    });
    const federatedReply = await create({
      oxyUserId: AUTHOR,
      createdAt: at(-2_000),
      parentPostId: null,
      federation: {
        activityId: `https://remote.example/notes/feedsrc-${Date.now()}`,
        inReplyTo: 'https://remote.example/notes/parent',
      },
    });

    const rootTab = await authoredSource.gather(
      { currentUserId: VIEWER },
      { authorId: AUTHOR, filter: 'posts' },
      31,
    );
    expect(idsOf(rootTab)).toEqual([root.id]);

    const replyTab = await authoredSource.gather(
      { currentUserId: VIEWER },
      { authorId: AUTHOR, filter: 'replies' },
      31,
    );
    expect(idsOf(replyTab)).toEqual([nativeReply.id, federatedReply.id]);
  });

  it("serves the author's boosts on the boosts tab and on the main tab", async () => {
    // A boost is a top-level post, so it belongs on both — which is why the
    // `author` definition hydrates at depth 1 (a boost's own body is empty).
    const original = await create({ oxyUserId: STRANGER });
    const repost = await create({
      oxyUserId: AUTHOR,
      createdAt: at(0),
      type: PostType.REPOST,
      boostOf: original.id,
      content: { variants: [] },
    });
    const plain = await create({ oxyUserId: AUTHOR, createdAt: at(-1_000) });

    const repostTab = await authoredSource.gather(
      { currentUserId: VIEWER },
      { authorId: AUTHOR, filter: 'boosts' },
      31,
    );
    expect(idsOf(repostTab)).toEqual([repost.id]);

    const mainTab = await authoredSource.gather(
      { currentUserId: VIEWER },
      { authorId: AUTHOR, filter: 'posts' },
      31,
    );
    expect(idsOf(mainTab)).toEqual([repost.id, plain.id]);
  });

  describe('the mentions tab', () => {
    /**
     * Driven by `post_mentions`, not by the author's own posts — so it lists
     * OTHER people's posts, and post visibility is judged for the VIEWER.
     */
    it("serves other people's posts that mention the author, newest first", async () => {
      const newer = await create({ oxyUserId: STRANGER, createdAt: at(0), mentions: [AUTHOR] });
      const older = await create({
        oxyUserId: FOLLOW,
        createdAt: at(-1_000),
        mentions: [AUTHOR, VIEWER],
      });
      // Each of the following must NOT appear.
      await create({ oxyUserId: STRANGER, mentions: [VIEWER] });
      await create({ oxyUserId: AUTHOR, mentions: [AUTHOR] });
      await create({ oxyUserId: STRANGER, mentions: [AUTHOR], status: 'draft' });
      await create({ oxyUserId: AUTHOR });

      const tab = await authoredSource.gather(
        { currentUserId: VIEWER },
        { authorId: AUTHOR, filter: 'mentions' },
        31,
      );
      expect(idsOf(tab)).toEqual([newer.id, older.id]);
    });

    it('shows a followers-only mention only to a follower of whoever wrote it', async () => {
      const gated = await create({
        oxyUserId: FOLLOW,
        visibility: PostVisibility.FOLLOWERS_ONLY,
        mentions: [AUTHOR],
      });
      await create({ oxyUserId: STRANGER, visibility: PostVisibility.PRIVATE, mentions: [AUTHOR] });

      const stranger = await authoredSource.gather(
        { currentUserId: VIEWER, followingIds: [] },
        { authorId: AUTHOR, filter: 'mentions' },
        31,
      );
      expect(stranger).toEqual([]);

      const follower = await authoredSource.gather(
        { currentUserId: VIEWER, followingIds: [FOLLOW] },
        { authorId: AUTHOR, filter: 'mentions' },
        31,
      );
      expect(idsOf(follower)).toEqual([gated.id]);
    });

    it('is withheld with the rest of a private profile', async () => {
      await setProfileVisibility(AUTHOR, 'private');
      await create({ oxyUserId: STRANGER, mentions: [AUTHOR] });

      const ctx: FeedEngineContext = { currentUserId: VIEWER, followingIds: [STRANGER] };
      expect(
        await authoredSource.gather(ctx, { authorId: AUTHOR, filter: 'mentions' }, 31),
      ).toEqual([]);
    });
  });

  it('accepts all three media shapes on the media tab, and no boost or reply', async () => {
    const typedMedia = await create({ oxyUserId: AUTHOR, createdAt: at(0), type: PostType.IMAGE });
    const withMediaRow = await create({
      oxyUserId: AUTHOR,
      createdAt: at(-1_000),
      content: {
        variants: [{ source: 'author', text: 'pic' }],
        media: [{ id: 'feedsrc-media', type: 'image', width: 10, height: 10 }],
      },
    });
    const withAttachment = await create({
      oxyUserId: AUTHOR,
      createdAt: at(-2_000),
      content: {
        variants: [{ source: 'author', text: 'pic' }],
        attachments: [{ type: 'media', id: 'feedsrc-media', mediaType: 'image' }],
      },
    });
    await create({ oxyUserId: AUTHOR, createdAt: at(-3_000) });
    await create({
      oxyUserId: AUTHOR,
      type: PostType.IMAGE,
      parentPostId: typedMedia.id,
    });
    await create({
      oxyUserId: AUTHOR,
      type: PostType.REPOST,
      boostOf: typedMedia.id,
      content: { variants: [] },
    });

    const gathered = await authoredSource.gather(
      { currentUserId: VIEWER },
      { authorId: AUTHOR, filter: 'media' },
      31,
    );
    expect(idsOf(gathered)).toEqual([typedMedia.id, withMediaRow.id, withAttachment.id]);
  });

  /**
   * The profile VIDEOS tab is deliberately narrower than the media tab and wider
   * than the global videos feed.
   *
   * Narrower than `media`: only the two shapes `videoOnlyFilter.keep`
   * recognizes, with no attachment branch — an attachment-only post would be
   * fetched and then dropped by the filter, paying for a page that arrives
   * short. Wider than `FeedQueryBuilder.buildVideosQuery`, which additionally
   * gates on duration and orientation: a profile grid shows the author's videos,
   * not a reel lane's selection of them, so a two-second landscape clip belongs
   * here and not there.
   */
  it('keeps both video shapes on the videos tab, and no attachment, reply or boost', async () => {
    const typedVideo = await create({ oxyUserId: AUTHOR, createdAt: at(0), type: PostType.VIDEO });
    const withVideoRow = await create({
      oxyUserId: AUTHOR,
      createdAt: at(-1_000),
      content: {
        variants: [{ source: 'author', text: 'clip' }],
        // Short and landscape on purpose: the reel lane would reject both, and
        // the profile grid must not.
        media: [{ id: 'feedsrc-video', type: 'video', width: 40, height: 20, durationSec: 2 }],
      },
    });
    await create({
      oxyUserId: AUTHOR,
      createdAt: at(-2_000),
      content: {
        variants: [{ source: 'author', text: 'clip' }],
        attachments: [{ type: 'media', id: 'feedsrc-video', mediaType: 'video' }],
      },
    });
    await create({ oxyUserId: AUTHOR, createdAt: at(-3_000), type: PostType.IMAGE });
    await create({
      oxyUserId: AUTHOR,
      type: PostType.VIDEO,
      parentPostId: typedVideo.id,
    });
    await create({
      oxyUserId: AUTHOR,
      type: PostType.REPOST,
      boostOf: typedVideo.id,
      content: { variants: [] },
    });

    const gathered = await authoredSource.gather(
      { currentUserId: VIEWER },
      { authorId: AUTHOR, filter: 'videos' },
      31,
    );
    expect(idsOf(gathered)).toEqual([typedVideo.id, withVideoRow.id]);
  });

  it('degrades an unrecognized filter to the posts tab rather than erroring', async () => {
    const root = await create({ oxyUserId: AUTHOR, createdAt: at(0) });
    await create({ oxyUserId: AUTHOR, parentPostId: root.id });

    const gathered = await authoredSource.gather(
      { currentUserId: VIEWER },
      { authorId: AUTHOR, filter: 'bogus' },
      31,
    );
    expect(idsOf(gathered)).toEqual([root.id]);
  });

  /**
   * Regression: "a boost disappears from the profile feed".
   *
   * A federated post is imported with the REMOTE `created_at` and a
   * locally-minted id, so an OLD post routinely carries a LARGE id. The fixture
   * makes that explicit — the older post's id sorts ABOVE the newer one's — so
   * an id-bounded keyset behind a `created_at` sort drops it on the page
   * boundary and can never bring it back.
   *
   * Mutation: page on `posts.id` instead of `created_at` in `chronoCursorSql`
   * and the second page comes back EMPTY.
   */
  it('sorts and pages on created_at even when the id order disagrees', async () => {
    const newer = await create({
      oxyUserId: AUTHOR,
      id: FEED_SOURCES_LOW_ID,
      createdAt: at(0),
    });
    const older = await create({
      oxyUserId: AUTHOR,
      id: FEED_SOURCES_HIGH_ID,
      createdAt: at(-60_000),
    });

    const firstPage = await authoredSource.gather(
      { currentUserId: VIEWER },
      { authorId: AUTHOR, filter: 'posts' },
      31,
    );
    expect(idsOf(firstPage)).toEqual([newer.id, older.id]);

    const secondPage = await authoredSource.gather(
      { currentUserId: VIEWER, cursor: encodeChronoCursor(newer.createdAt, newer.id) },
      { authorId: AUTHOR, filter: 'posts' },
      31,
    );
    expect(idsOf(secondPage)).toEqual([older.id]);
  });

  describe('the profile-visibility gate', () => {
    it('withholds a private profile from a non-follower on every tab', async () => {
      await setProfileVisibility(AUTHOR, 'private');
      await create({ oxyUserId: AUTHOR, type: PostType.IMAGE });

      const ctx: FeedEngineContext = { currentUserId: VIEWER, followingIds: [STRANGER] };
      expect(await authoredSource.gather(ctx, { authorId: AUTHOR, filter: 'posts' }, 31)).toEqual(
        [],
      );
      // The media tab is gated too — the posts are `visibility: public`, so
      // post-level visibility alone would have served them.
      expect(await authoredSource.gather(ctx, { authorId: AUTHOR, filter: 'media' }, 31)).toEqual(
        [],
      );
    });

    it('withholds a followers-only profile from an anonymous viewer', async () => {
      await setProfileVisibility(AUTHOR, 'followers_only');
      await create({ oxyUserId: AUTHOR });
      expect(await authoredSource.gather({}, { authorId: AUTHOR, filter: 'posts' }, 31)).toEqual(
        [],
      );
    });

    it('serves a private profile to a follower and to its owner', async () => {
      await setProfileVisibility(AUTHOR, 'private');
      const post = await create({ oxyUserId: AUTHOR, createdAt: at(0) });

      const follower = await authoredSource.gather(
        { currentUserId: VIEWER, followingIds: [AUTHOR] },
        { authorId: AUTHOR, filter: 'posts' },
        31,
      );
      expect(idsOf(follower)).toEqual([post.id]);

      const owner = await authoredSource.gather(
        { currentUserId: AUTHOR },
        { authorId: AUTHOR, filter: 'posts' },
        31,
      );
      expect(idsOf(owner)).toEqual([post.id]);
    });
  });

  /**
   * The author's own lane curation.
   *
   * The SQL here is not a transliteration of the legacy-store `$nin` it replaces, and
   * the difference is the whole reason these are row assertions. `$nin` matched
   * a document with NO `laneId` at all; `lane_id not in (…)` evaluates to NULL —
   * not true — for a NULL column and would drop every post outside every lane,
   * which is nearly the entire profile. That failure has no error and no partial
   * symptom: the tab is simply empty. The `carries no lane` case below is the one
   * that catches it, and it is why the exclusion is written as a disjunction with
   * `is null`.
   */
  describe('lane curation', () => {
    /** One lane owned by `AUTHOR`, cleaned up with the suite's other rows. */
    async function lane(displayMode: 'mixed' | 'tab' | 'hidden'): Promise<string> {
      const name = `feedsrc-${displayMode}-${laneSeq++}`;
      const [row] = await db
        .insert(lanes)
        .values({ ownerId: AUTHOR, name, nameLower: name, displayMode })
        .returning({ id: lanes.id });
      laneIds.push(row.id);
      return row.id;
    }

    it('drops the curated-away lanes and KEEPS every post that carries no lane', async () => {
      const tabbed = await create({ laneId: await lane('tab'), createdAt: at(3) });
      const hidden = await create({ laneId: await lane('hidden'), createdAt: at(2) });
      const mixed = await create({ laneId: await lane('mixed'), createdAt: at(1) });
      const laneless = await create({ createdAt: at(0) });

      const main = await authoredSource.gather(
        { currentUserId: VIEWER },
        { authorId: AUTHOR, filter: 'posts' },
        31,
      );
      // `mixed` belongs on the main tab; `tab` and `hidden` do not; and the
      // laneless post — the common case — must survive the exclusion.
      expect(idsOf(main)).toEqual([mixed.id, laneless.id]);
      expect(idsOf(main)).not.toContain(tabbed.id);
      expect(idsOf(main)).not.toContain(hidden.id);
    });

    it('removes only `hidden` from a non-main tab — `tab` posts belong on theirs', async () => {
      // `is_reply` is DERIVED by the repository from the parent link, never set
      // by a writer, so a reply fixture needs a real parent.
      const root = await create({ createdAt: at(9) });
      const tabbed = await create({
        laneId: await lane('tab'),
        parentPostId: root.id,
        createdAt: at(1),
      });
      const hidden = await create({
        laneId: await lane('hidden'),
        parentPostId: root.id,
        createdAt: at(0),
      });

      const replies = await authoredSource.gather(
        { currentUserId: VIEWER },
        { authorId: AUTHOR, filter: 'replies' },
        31,
      );
      expect(idsOf(replies)).toEqual([tabbed.id]);
      expect(idsOf(replies)).not.toContain(hidden.id);
    });

    it("leaves the likes tab alone — it lists other people's posts", async () => {
      // The profile owner's curation has no bearing on posts they did not write,
      // so the likes tab never loads their lanes at all.
      await lane('hidden');
      const liked = await create({ oxyUserId: STRANGER, createdAt: at(0) });
      await db.insert(likes).values({ userId: AUTHOR, postId: liked.id });
      likedPostIds.push(liked.id);

      const tab = await authoredSource.gather(
        { currentUserId: AUTHOR },
        { authorId: AUTHOR, filter: 'likes' },
        31,
      );
      expect(idsOf(tab)).toEqual([liked.id]);
    });

    it('pages the likes tab across a bridged like whose id is an AT-URI', async () => {
      // A bridged Bluesky like keeps its AT-URI as `likes.id`, which no cursor can
      // carry; the tab pages on `(created_at, post_id)` instead.
      settingsOwners.push(AUTHOR);
      await db.insert(userSettings).values({ oxyUserId: AUTHOR, privacyShowLikes: true });
      const older = await create({ oxyUserId: STRANGER, createdAt: at(0) });
      const newer = await create({ oxyUserId: STRANGER, createdAt: at(1_000) });
      await db.insert(likes).values([
        { userId: AUTHOR, postId: older.id, createdAt: at(-2_000) },
        {
          id: 'at://did:plc:abc/app.bsky.feed.like/3mzlkh6j5em27',
          userId: AUTHOR,
          postId: newer.id,
          createdAt: at(-1_000),
        },
      ]);
      likedPostIds.push(older.id, newer.id);
      const gather = (cursor?: string) =>
        authoredSource.gather(
          { currentUserId: VIEWER, pageLimit: 1, cursor },
          { authorId: AUTHOR, filter: 'likes' },
          2,
        );

      const pageOne = await gather();
      expect(idsOf(pageOne)).toEqual([newer.id]);
      expect(await gather(pageOne[0]._feedCursor).then(idsOf)).toEqual([older.id]);
    });

    it('shows what an account liked to others only once it opts in', async () => {
      const liked = await create({ oxyUserId: STRANGER, createdAt: at(0) });
      await db.insert(likes).values({ userId: AUTHOR, postId: liked.id });
      likedPostIds.push(liked.id);
      const gather = () =>
        authoredSource.gather({ currentUserId: VIEWER }, { authorId: AUTHOR, filter: 'likes' }, 31);

      // No settings row at all is the default: private.
      expect(idsOf(await gather())).toEqual([]);

      settingsOwners.push(AUTHOR);
      await db.insert(userSettings).values({ oxyUserId: AUTHOR, privacyShowLikes: true });
      expect(idsOf(await gather())).toEqual([liked.id]);
    });
  });
});

/**
 * `laneSource` — ONE lane's own tab, and the two gates without which the
 * descriptor is a back door.
 *
 * Note what is NOT here: an "a malformed id serves nothing" case. The guard that
 * would have made one meaningful (`ObjectId.isValid`) was REMOVED, because on
 * this branch `posts.id` and `lanes.id` are `text` holding uuid v7 — it answered
 * `false` for every lane created since the cutover, which is an empty tab and no
 * error. A `text` id that names no row already returns no rows, which the
 * unknown-lane case states.
 */
describe('the lane source', () => {
  async function lane(displayMode: 'mixed' | 'tab' | 'hidden', ownerId: string): Promise<string> {
    const name = `feedsrc-src-${laneSeq++}`;
    const [row] = await db
      .insert(lanes)
      .values({ ownerId, name, nameLower: name, displayMode })
      .returning({ id: lanes.id });
    laneIds.push(row.id);
    return row.id;
  }

  it('serves a `tab` lane, scoped to its publisher', async () => {
    const laneId = await lane('tab', AUTHOR);
    const mine = await create({ laneId, createdAt: at(1) });
    // Same lane id, DIFFERENT publisher. Unreachable through the write path
    // (`assertLaneAssignable` refuses the pairing), which is exactly why the
    // scope term is worth pinning: it is the narrowing nothing else enforces.
    await create({ oxyUserId: STRANGER, laneId, createdAt: at(0) });

    const served = await laneSource.gather({ currentUserId: VIEWER }, { laneId }, 31);
    expect(idsOf(served)).toEqual([mine.id]);
  });

  it.each(['mixed', 'hidden'] as const)('serves nothing for a `%s` lane', async (displayMode) => {
    const laneId = await lane(displayMode, AUTHOR);
    await create({ laneId });

    // The gate that stops this descriptor being the way to read a lane its owner
    // took off the showcase.
    expect(await laneSource.gather({ currentUserId: VIEWER }, { laneId }, 31)).toEqual([]);
  });

  it("withholds a private publisher's lane from a non-follower", async () => {
    await setProfileVisibility(AUTHOR, 'private');
    const laneId = await lane('tab', AUTHOR);
    await create({ laneId });

    expect(
      await laneSource.gather({ currentUserId: VIEWER, followingIds: [STRANGER] }, { laneId }, 31),
    ).toEqual([]);
    expect(await laneSource.gather({ currentUserId: AUTHOR }, { laneId }, 31)).toHaveLength(1);
  });

  it("serves a CHANNEL account's lane through the same publisher gate", async () => {
    // A channel is an Oxy account, so its lane tab answers to `canViewAuthorFeed`
    // exactly as a person's does — ONE publisher, one check, no second branch and
    // no channel table to consult. `CHANNEL_ACCOUNT` is an ordinary `oxyUserId`
    // here precisely because that is all a channel is now.
    const CHANNEL_ACCOUNT = 'feedsrc-channel-account';
    const laneId = await lane('tab', CHANNEL_ACCOUNT);
    const post = await create({ oxyUserId: CHANNEL_ACCOUNT, laneId, createdAt: at(0) });

    const served = await laneSource.gather({ currentUserId: VIEWER }, { laneId }, 31);
    expect(idsOf(served)).toEqual([post.id]);
  });

  it('serves nothing for an unknown lane id or no id at all', async () => {
    expect(await laneSource.gather({}, { laneId: 'feedsrc-no-such-lane' }, 31)).toEqual([]);
    expect(await laneSource.gather({}, {}, 31)).toEqual([]);
  });

  /**
   * `main` carried a case here asserting the lane query's legacy-store `$or` keyset
   * literal (`{createdAt: {$lt}}` / `{createdAt, _id: {$lt}}`). It is NOT ported:
   * its subject was the SHAPE of a legacy-store match object, and `laneSource` builds no
   * match object — it calls the shared `fetchChrono`, so the keyset is
   * `chronoCursorSql` + `chronoOrderBy` and is exercised for every source at once
   * by `feedCursor.test.ts` and `chronoCursor.test.ts`. Re-expressing it here
   * would assert that drizzle emits the SQL drizzle emits.
   */
});

describe('the saved source', () => {
  /** Bookmark `postId` for `VIEWER`, with an explicit instant so order is stated. */
  async function bookmark(postId: string, createdAt: Date): Promise<void> {
    await db.insert(bookmarks).values({ userId: VIEWER, postId, createdAt });
  }

  /**
   * The saved feed pages over the RELATIONSHIP, not the post: its order is the
   * bookmark's `(created_at, post_id)`. The legacy-store original filtered `_id < cursor`
   * while sorting by `createdAt` — two different axes, which only appeared to
   * work because an ObjectId encodes creation time. Neither half survives, so
   * this asserts the whole two-page walk.
   */
  it('returns bookmarks newest-first and continues from the cursor it stamped', async () => {
    const first = await create({ createdAt: at(-3_000) });
    const second = await create({ createdAt: at(-2_000) });
    const third = await create({ createdAt: at(-1_000) });
    await bookmark(first.id, at(-3_000));
    await bookmark(second.id, at(-2_000));
    await bookmark(third.id, at(-1_000));

    const pageOne = await savedSource.gather({ currentUserId: VIEWER, pageLimit: 2 }, {}, 3);
    expect(idsOf(pageOne)).toEqual([third.id, second.id]);

    // The last item of a page carries the token that continues it.
    const cursor = pageOne[pageOne.length - 1]._feedCursor;
    expect(cursor).toBeTruthy();

    const pageTwo = await savedSource.gather(
      { currentUserId: VIEWER, pageLimit: 2, cursor },
      {},
      3,
    );
    expect(idsOf(pageTwo)).toEqual([first.id]);
    // The last page has no more to give, so it stamps no cursor.
    expect(pageTwo[0]._feedCursor).toBeUndefined();
  });

  it('drops a bookmark whose post is no longer published', async () => {
    const published = await create({ createdAt: at(-1_000) });
    const draft = await create({ createdAt: at(-2_000), status: 'draft' });
    await bookmark(published.id, at(-1_000));
    await bookmark(draft.id, at(-2_000));

    const gathered = await savedSource.gather({ currentUserId: VIEWER, pageLimit: 30 }, {}, 31);
    expect(idsOf(gathered)).toEqual([published.id]);
  });

  it('returns nothing for an anonymous viewer', async () => {
    const post = await create();
    await bookmark(post.id, at(0));
    expect(await savedSource.gather({ pageLimit: 30 }, {}, 31)).toEqual([]);
  });
});

describe('relationship feed pages', () => {
  it.each(['likes', 'saved'] as const)(
    'continues %s after a filtered relationship slot',
    async (kind) => {
      const newest = await create({ oxyUserId: STRANGER });
      const filtered = await create({
        oxyUserId: STRANGER,
        ...(kind === 'likes' ? { visibility: PostVisibility.PRIVATE } : { status: 'draft' }),
      });
      const oldest = await create({ oxyUserId: STRANGER });
      const relationRows = [newest, filtered, oldest].map((post, index) => ({
        userId: kind === 'likes' ? AUTHOR : VIEWER,
        postId: post.id,
        createdAt: at(-1_000 * (index + 1)),
      }));

      if (kind === 'likes') {
        settingsOwners.push(AUTHOR);
        await db.insert(userSettings).values({ oxyUserId: AUTHOR, privacyShowLikes: true });
        await db.insert(likes).values(relationRows);
        likedPostIds.push(...relationRows.map((row) => row.postId));
      } else {
        await db.insert(bookmarks).values(relationRows);
      }

      const gather = (cursor?: string) => {
        const ctx = { currentUserId: VIEWER, pageLimit: 2, cursor };
        return kind === 'likes'
          ? authoredSource.gather(ctx, { authorId: AUTHOR, filter: 'likes' }, 3)
          : savedSource.gather(ctx, {}, 3);
      };

      const first = await runWithQueryAccounting(async (queries) => {
        const page = await gather();
        // Relationship and post rows arrive together, then child rows are loaded
        // in one statement. Viewing someone else's likes adds the profile gate.
        expect(queries.count).toBe(kind === 'likes' ? 3 : 2);
        return page;
      });

      expect(idsOf(first)).toEqual([newest.id]);
      expect(first[0]._feedCursor).toBe(encodeChronoCursor(relationRows[1].createdAt, filtered.id));
      const second = await gather(first[0]._feedCursor);
      expect(idsOf(second)).toEqual([oldest.id]);
      expect(second[0]._feedCursor).toBeUndefined();
    },
  );
});

describe('a deleted bookmark anchor', () => {
  it('does not resurrect its post', async () => {
    // A guard against the cascade being weakened: `bookmarks.post_id` is
    // `ON DELETE CASCADE`, so deleting the post must take the bookmark with it
    // rather than leaving the saved feed pointing at a row it can never load.
    const post = await create();
    await db.insert(bookmarks).values({ userId: VIEWER, postId: post.id, createdAt: at(0) });
    await db.delete(posts).where(eq(posts.id, post.id));

    const remaining = await db
      .select({ id: bookmarks.id })
      .from(bookmarks)
      .where(eq(bookmarks.postId, post.id));
    expect(remaining).toEqual([]);
  });
});

describe('standalone numeric recommendations from database shells', () => {
  it('assembles numeric candidates before deciding, preserving photos and conversation context', async () => {
    const bare = await create({ content: { variants: [{ source: 'author', text: '3' }] } });
    const photo = await create({
      content: {
        variants: [{ source: 'author', text: '3' }],
        media: [{ id: 'numeric-photo', type: 'image', width: 10, height: 10 }],
      },
    });
    const reply = await create({
      parentPostId: bare.id,
      content: { variants: [{ source: 'author', text: '3' }] },
    });
    const useful = await create({
      content: { variants: [{ source: 'author', text: 'PHP security warning https://php.net/' }] },
    });
    const shells: CandidatePost[] = [bare, photo, reply, useful].map((p) => ({
      ...p,
      _unassembled: true,
      content: { variants: [] },
    }));
    expect(await standaloneNumberIds(shells)).toEqual(new Set([bare.id]));
  });
});
