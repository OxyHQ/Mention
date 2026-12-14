/**
 * Trending CANDIDATE AGGREGATION, against real rows.
 *
 * The one pipeline that measures every term, and every property it carries
 * fails SILENTLY when it breaks — a sensitive post that reaches a trend, a term
 * space that quietly narrows back to hashtags, an author floor computed from
 * posts. None of them raises anything; they just produce a plausible list.
 *
 * The suite this replaces asserted the SHAPE of a legacy-store `$match`/`$group`
 * object. It could tell you the pipeline named `metadata.isSensitive`, and
 * nothing at all about whether a sensitive post ever reached a trend. Every
 * assertion below is on the returned MEASUREMENT, computed from rows.
 *
 * Terms are namespaced per run: sibling suites share one database and one
 * `posts` table, so a bare term like `news` is a claim about every other file in
 * the run. `mine()` narrows every assertion to this file's own terms.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { and, inArray } from 'drizzle-orm';
import { MtnConfig } from '@mention/shared-types';

// Trending pulls in side-effecting collaborators the aggregation never touches.
vi.mock('../../utils/socket', () => ({ emitTrendsUpdated: vi.fn() }));
vi.mock('../../utils/inference', () => ({
  inferenceChat: vi.fn(),
  isInferenceEnabled: () => false,
}));

import { closePostgres, connectPostgres, type Database } from '../../db/postgres';
import { posts } from '../../db/schema/posts';
import {
  trendTermMatchSql,
  TREND_CANDIDATE_COLUMNS,
  TREND_TERM_COLUMNS,
} from '../../services/trending/termSpace';
/**
 * The aggregation returns the candidates AND the co-occurrence graph behind
 * them. The graph is `null` when clustering is off — the only thing these cases
 * read is `candidates`, but destructuring it keeps the shape honest.
 */
import {
  aggregateTermCandidates,
  requiredAuthorsForTerm,
} from '../../services/trending/trendDetection';

describe('requiredAuthorsForTerm', () => {
  it('requires broader agreement for an untagged one-word entity', () => {
    expect(requiredAuthorsForTerm({ term: 'estado', hashtagVolume: 0 })).toBe(4);
  });

  it('keeps stronger author intent at the ordinary floor', () => {
    expect(requiredAuthorsForTerm({ term: 'donald trump', hashtagVolume: 0 })).toBe(3);
    expect(requiredAuthorsForTerm({ term: 'wordle', hashtagVolume: 1 })).toBe(3);
  });
});

/** The floor the aggregation applies before a candidate is returned at all. */
const MIN_VOLUME = MtnConfig.trending.detection.minVolume;

let db: Database;
const createdPostIds: string[] = [];
const RUN = randomUUID().slice(0, 8);

/** A term unique to this run. Lowercase — the aggregation groups on the stored value. */
function term(name: string): string {
  return `${name}${RUN}`;
}

/** Inside the 24-hour window and inside the six-hour recent one. */
function recently(minutesAgo = 30): Date {
  return new Date(Date.now() - minutesAgo * 60 * 1000);
}

interface SeedOptions {
  trendTerms?: string[];
  hashtags?: string[];
  classificationTopics?: string[];
  oxyUserId?: string | null;
  language?: string;
  createdAt?: Date;
  status?: 'published' | 'draft';
  visibility?: 'public' | 'private';
  classificationSensitive?: boolean;
  metadataIsSensitive?: boolean;
  federationSensitive?: boolean;
  spamScore?: number;
  isBoost?: boolean;
  crosspostCollapsed?: boolean;
}

async function seedPost(options: SeedOptions = {}): Promise<string> {
  const [row] = await db
    .insert(posts)
    .values({
      status: options.status ?? 'published',
      crosspostCollapsed: options.crosspostCollapsed ?? false,
      visibility: options.visibility ?? 'public',
      createdAt: options.createdAt ?? recently(),
      oxyUserId:
        options.oxyUserId === undefined
          ? `author-${RUN}-${createdPostIds.length}`
          : options.oxyUserId,
      language: options.language ?? 'en',
      classificationTrendTerms: options.trendTerms,
      hashtags: options.hashtags,
      classificationTopics: options.classificationTopics,
      classificationSensitive: options.classificationSensitive,
      metadataIsSensitive: options.metadataIsSensitive ?? false,
      federationSensitive: options.federationSensitive,
      ...(options.spamScore === undefined ? {} : { classificationScoreSpam: options.spamScore }),
    })
    .returning({ id: posts.id });
  createdPostIds.push(row.id);

  if (options.isBoost) {
    // A boost points at an original; the aggregation excludes anything that does.
    await db
      .update(posts)
      .set({ repostOf: row.id })
      .where(inArray(posts.id, [row.id]));
  }
  return row.id;
}

/** Seed `count` posts, each by a DIFFERENT author, all carrying `options`. */
async function seedMany(count: number, options: SeedOptions = {}): Promise<void> {
  for (let i = 0; i < count; i += 1) {
    await seedPost(options);
  }
}

/** This run's candidates only — a sibling suite's rows can never match. */
function mine(candidates: TermCandidateView[], terms: string[]): TermCandidateView[] {
  return candidates.filter((candidate) => terms.includes(candidate.measurement.term));
}

async function candidatesFor(terms: string[]): Promise<TermCandidateView[]> {
  const { candidates } = await aggregateTermCandidates(new Date());
  return mine(candidates, terms);
}

beforeAll(async () => {
  db = await connectPostgres();
});

afterEach(async () => {
  if (createdPostIds.length > 0) {
    await db.delete(posts).where(inArray(posts.id, createdPostIds));
    createdPostIds.length = 0;
  }
});

afterAll(async () => {
  await closePostgres();
});

describe('aggregateTermCandidates — what is allowed to count', () => {
  it('excludes collapsed source variants from term volume', async () => {
    const crosspost = term('crosspost');
    await seedMany(MIN_VOLUME, { trendTerms: [crosspost] });
    await seedMany(MIN_VOLUME, { trendTerms: [crosspost], crosspostCollapsed: true });
    const [candidate] = await candidatesFor([crosspost]);
    expect(candidate.measurement.volume).toBe(MIN_VOLUME);
    expect(candidate.measurement.recentVolume).toBe(MIN_VOLUME);
  });

  it('excludes every sensitive flag independently, and each is nullable', async () => {
    /**
     * The three flags are INDEPENDENTLY sufficient and each is nullable, so a
     * predicate written as `= false` would silently drop every post that has
     * never been classified — the overwhelming majority. Seeding one post per
     * flag beside a clean cohort is what tells "excluded the sensitive ones"
     * apart from "excluded everything".
     */
    const clean = term('clean');
    await seedMany(MIN_VOLUME, { trendTerms: [clean] });
    await seedPost({ trendTerms: [clean], classificationSensitive: true });
    await seedPost({ trendTerms: [clean], metadataIsSensitive: true });
    await seedPost({ trendTerms: [clean], federationSensitive: true });

    const [candidate] = await candidatesFor([clean]);

    expect(candidate).toBeDefined();
    expect(candidate.measurement.volume).toBe(MIN_VOLUME);
  });

  it('excludes drafts, non-public posts and boosts', async () => {
    const gated = term('gated');
    await seedMany(MIN_VOLUME, { trendTerms: [gated] });
    await seedPost({ trendTerms: [gated], status: 'draft' });
    await seedPost({ trendTerms: [gated], visibility: 'private' });
    await seedPost({ trendTerms: [gated], isBoost: true });

    const [candidate] = await candidatesFor([gated]);

    expect(candidate.measurement.volume).toBe(MIN_VOLUME);
  });

  it('excludes a post the deterministic classifier already scored as spam', async () => {
    /**
     * The clause has to be TOTAL. The legacy store's `{ $not: { $gte: n } }` matched a post
     * with no spam score at all; SQL's `< n` would DROP those, shrinking every
     * count. The unclassified post below is the one that proves `is not true`
     * was written rather than `<`.
     */
    const scored = term('scored');
    const reject = MtnConfig.feed.discoveryGate.spamRejectThreshold;
    await seedMany(MIN_VOLUME - 1, { trendTerms: [scored], spamScore: 0 });
    await seedPost({ trendTerms: [scored] }); // never classified — must still count
    await seedPost({ trendTerms: [scored], spamScore: reject });

    const [candidate] = await candidatesFor([scored]);

    expect(candidate.measurement.volume).toBe(MIN_VOLUME);
  });

  it('drops blocklisted NSFW terms but keeps ordinary ones from the same posts', async () => {
    const ordinary = term('ordinary');
    // `porn` is on the NSFW blocklist and is NOT namespaced — that is the point:
    // the blocklist matches the bare term, so it must be seeded bare.
    await seedMany(MIN_VOLUME, { trendTerms: [ordinary, 'porn'] });

    const { candidates } = await aggregateTermCandidates(new Date());

    expect(candidates.map((c) => c.measurement.term)).toContain(ordinary);
    expect(candidates.map((c) => c.measurement.term)).not.toContain('porn');
  });

  it('applies the volume floor, so a term below it never becomes a candidate', async () => {
    const thin = term('thin');
    await seedMany(MIN_VOLUME - 1, { trendTerms: [thin] });

    expect(await candidatesFor([thin])).toEqual([]);
  });
});

describe('aggregateTermCandidates — ONE term space', () => {
  it('groups a hashtag and the bare word into a SINGLE candidate', async () => {
    /**
     * The whole reason the three columns are unioned: the previous design ranked
     * hashtags and topics in separate lanes, so the lane that was cheapest to
     * fill decided the output and trending read as a hashtag ranking.
     */
    const unified = term('unified');
    await seedMany(3, { trendTerms: [unified] });
    await seedMany(3, { hashtags: [unified] });

    const candidates = await candidatesFor([unified]);

    expect(candidates).toHaveLength(1);
    expect(candidates[0].measurement.volume).toBe(6);
  });

  it('counts a post once even when it carries the term in two columns', async () => {
    const doubled = term('doubled');
    await seedMany(MIN_VOLUME, { trendTerms: [doubled], hashtags: [doubled] });

    const [candidate] = await candidatesFor([doubled]);

    expect(candidate.measurement.volume).toBe(MIN_VOLUME);
  });

  it('reaches a post that predates term extraction through its hashtags alone', async () => {
    // A post written before the classifier emitted `trendTerms` has a NULL
    // column; the union must not turn that into "no terms at all".
    const legacy = term('legacy');
    await seedMany(MIN_VOLUME, { hashtags: [legacy] });

    const [candidate] = await candidatesFor([legacy]);

    expect(candidate.measurement.volume).toBe(MIN_VOLUME);
  });
});

describe('aggregateTermCandidates — authors are people, not posts', () => {
  it('DISCOUNTS one loud author instead of counting their posts', async () => {
    /**
     * The floor is applied to volume, and posts are the thing one account can
     * manufacture: fifty posts from one author is not a trend, and counting
     * posts alone made that indistinguishable from fifty people agreeing.
     *
     * Every author now counts at most `authorPostCap` times, so this term's
     * volume is 2 however many times the one account said it — below the floor,
     * so it never becomes a candidate at all. Nothing has to be identified as a
     * bot for that to work, which is the whole point of discounting rather than
     * refusing.
     */
    const shouty = term('shouty');
    for (let i = 0; i < MIN_VOLUME + 2; i += 1) {
      await seedPost({ trendTerms: [shouty], oxyUserId: `one-author-${RUN}` });
    }

    expect(await candidatesFor([shouty])).toEqual([]);
  });

  it('CONTROL: the same post count spread across authors DOES clear the floor', async () => {
    // The discriminating pair. Same number of posts as the case above, the only
    // difference being how many people said it — which is exactly what volume is
    // now measuring.
    const widely = term('widely');
    for (let i = 0; i < MIN_VOLUME + 2; i += 1) {
      await seedPost({ trendTerms: [widely], oxyUserId: `spread-${RUN}-${i}` });
    }

    const [candidate] = await candidatesFor([widely]);

    expect(candidate.measurement.volume).toBe(MIN_VOLUME + 2);
    expect(candidate.measurement.authorCount).toBe(MIN_VOLUME + 2);
  });

  it('counts an author TWICE, not once — saying something twice is ordinary', async () => {
    // The cap is 2 rather than 1 deliberately: at 1 the volume floor would be a
    // second copy of `minAuthors`, and a person repeating themselves carries
    // real signal about what they are engaged with.
    const twice = term('twice');
    for (let i = 0; i < 2; i += 1) {
      await seedPost({ trendTerms: [twice], oxyUserId: `pair-a-${RUN}` });
      await seedPost({ trendTerms: [twice], oxyUserId: `pair-b-${RUN}` });
    }

    const [candidate] = await candidatesFor([twice]);

    expect(candidate.measurement.volume).toBe(4);
    expect(candidate.measurement.authorCount).toBe(2);
  });

  it('does not let orphan posts with no author inflate the author count', async () => {
    // A legacy orphan federated post is a real post and counts toward volume,
    // but it cannot testify to WHO is posting — which would be the one way to
    // walk straight past the author floor.
    const orphaned = term('orphaned');
    await seedMany(2, { trendTerms: [orphaned] });
    for (let i = 0; i < MIN_VOLUME; i += 1) {
      await seedPost({ trendTerms: [orphaned], oxyUserId: null });
    }

    const [candidate] = await candidatesFor([orphaned]);

    // Volume 4: one from each real author, plus the orphans capped at 2 — they
    // share a single NULL author group, so a flood of authorless posts cannot
    // walk past the floor either.
    expect(candidate.measurement.volume).toBe(MIN_VOLUME);
    expect(candidate.measurement.authorCount).toBe(2);
    expect(candidate.actorIds).toHaveLength(2);
  });

  it('caps the stored actor sample at maxActors', async () => {
    const crowded = term('crowded');
    const authors = MtnConfig.trending.detection.maxActors + 3;
    await seedMany(authors, { trendTerms: [crowded] });

    const [candidate] = await candidatesFor([crowded]);

    expect(candidate.measurement.authorCount).toBe(authors);
    expect(candidate.actorIds).toHaveLength(MtnConfig.trending.detection.maxActors);
  });
});

describe('aggregateTermCandidates — the languages a term is DISCUSSED in', () => {
  /**
   * The reported bug, reproduced.
   *
   * `languages` was `array_agg(distinct language)` — the UNION over every post
   * carrying the term — and audience selection tests ANY overlap. So a single
   * English post was enough to mark a term English for
   * every English reader. Measured on production 2026-09-05: the Japanese term
   * `にゃんぷっぷー` was served to an `es,en` reader tagged `[en,ja]`.
   *
   * Nine Japanese posts against one English one is the shape that matters: the
   * English share is 10%, under the 20% floor, so it drops — and the assertion
   * is on the ABSENCE of `en`, which the union could never satisfy.
   */
  it('recovers the original locale of legacy imports without counting translations or future rows', async () => {
    const t = term('locales');
    const ids: string[] = [];
    for (const language of ['es-MX', 'es_ES', 'und', 'es']) {
      ids.push(await seedPost({ trendTerms: [t], language }));
    }
    await db
      .update(posts)
      .set({ language: null })
      .where(inArray(posts.id, [ids[3]]));
    await db
      .update(posts)
      .set({ classificationLanguages: ['es'], translatedLanguages: ['de'] })
      .where(inArray(posts.id, ids));
    await seedMany(5, {
      trendTerms: [t],
      language: 'ja',
      createdAt: new Date(Date.now() + 86400000),
    });
    const [candidate] = await candidatesFor([t]);
    expect(candidate.languages).toEqual(['es']);
    expect(candidate.measurement.volume).toBe(4);
  });

  it('keeps an independent local discussion below the global share, ignoring one prolific author', async () => {
    const t = term('smallcommunity');
    await seedMany(18, { trendTerms: [t], language: 'en' });
    await seedMany(4, { trendTerms: [t], language: 'es' });
    await seedMany(10, { trendTerms: [t], language: 'fr', oxyUserId: 'publisher-' + t });
    const [candidate] = await candidatesFor([t]);
    expect(candidate.languages).toEqual(['en', 'es']);
  });

  it('drops a language carried by a single post against a clear majority', async () => {
    const t = term('nyanpuppu');
    await seedMany(9, { trendTerms: [t], language: 'ja' });
    await seedMany(1, { trendTerms: [t], language: 'en' });

    const [candidate] = await candidatesFor([t]);

    expect(candidate).toBeDefined();
    expect(candidate.languages).toEqual(['ja']);
  });

  /**
   * The other half, and the reason this is a SHARE test rather than a
   * single-dominant-language one: a term genuinely discussed in two languages
   * keeps both. `afd` is the live example — a German party that English
   * speakers also post about — and collapsing it to German alone would hide a
   * real trend from an English reader who follows it.
   */
  it('keeps every language that carries a real share of the term', async () => {
    const t = term('afd');
    await seedMany(6, { trendTerms: [t], language: 'de' });
    await seedMany(4, { trendTerms: [t], language: 'en' });

    const [candidate] = await candidatesFor([t]);

    expect(candidate.languages).toEqual(['de', 'en']);
  });

  /**
   * Ordering is part of the contract: the reader-facing partition reads the
   * array, and a caller that wants "the term's language" should get the
   * dominant one first rather than whatever the aggregate happened to emit.
   */
  it('orders the languages by share, strongest first', async () => {
    const t = term('mixed');
    await seedMany(3, { trendTerms: [t], language: 'en' });
    await seedMany(7, { trendTerms: [t], language: 'es' });

    const [candidate] = await candidatesFor([t]);

    expect(candidate.languages).toEqual(['es', 'en']);
  });

  /**
   * Posts whose language never resolved must not invent one, and must not
   * suppress the languages that ARE known — the share is computed over the
   * posts that declared something.
   */
  it('ignores posts with no resolvable language', async () => {
    const t = term('partial');
    await seedMany(5, { trendTerms: [t], language: 'es' });
    // `language: null` is not expressible through the helper's default, so the
    // rows are nulled after the fact.
    const nullIds: string[] = [];
    for (let i = 0; i < 3; i += 1) nullIds.push(await seedPost({ trendTerms: [t] }));
    await db.update(posts).set({ language: null }).where(inArray(posts.id, nullIds));

    const [candidate] = await candidatesFor([t]);

    expect(candidate.languages).toEqual(['es']);
  });
});

describe('aggregateTermCandidates — provenance is carried, not scored', () => {
  it('counts how often the term arrived as a hashtag and as a topic slug', async () => {
    // Provenance decides the row's `type` and gates the topic-registry lookup.
    // Nothing about the score depends on it, which is why it travels separately.
    //
    // Note the shape of the fixture: the topic-slug posts ALSO carry the term as
    // an extracted one. A post carrying it only as a slug we assigned is not a
    // candidate at all — see the two cases below — so seeding one here would
    // measure the candidate rule rather than the provenance counters.
    const mixed = term('mixed');
    await seedMany(2, { hashtags: [mixed] });
    await seedMany(2, { trendTerms: [mixed], classificationTopics: [mixed] });
    await seedMany(2, { trendTerms: [mixed] });

    const [candidate] = await candidatesFor([mixed]);

    expect(candidate.measurement.volume).toBe(6);
    expect(candidate.hashtagVolume).toBe(2);
    expect(candidate.topicVolume).toBe(2);
  });

  it('does NOT let our own topic slugs propose a trend', async () => {
    // A topic slug is a drawer WE file a post into, so its count answers "how
    // many posts did we shelve here" rather than "how many people are talking
    // about this". Counted as a candidate it put `News` and `Politics` on the
    // live list with five posts and no burst — a bookshop announcing that its
    // bestseller is "Fiction". The category still LABELS a trend; it is not one.
    const shelved = term('shelved');
    await seedMany(MIN_VOLUME + 2, { classificationTopics: [shelved] });

    expect(await candidatesFor([shelved])).toEqual([]);
    expect(TREND_CANDIDATE_COLUMNS).not.toContain(posts.classificationTopics);
  });

  it('still MATCHES a topic slug when serving a trend it did not propose', async () => {
    // The asymmetry is the point, and only in this direction: a feed matching
    // less than detection counted would open a trend onto a screen missing the
    // posts that made it trend. Matching more can only add posts that are about
    // it — one we filed under `ukraine` belongs in Ukraine's feed whether or not
    // its author ever typed the word.
    const served = term('served');
    await seedPost({ classificationTopics: [served] });

    const rows = await db
      .select({ id: posts.id })
      .from(posts)
      .where(and(inArray(posts.id, createdPostIds), trendTermMatchSql(served)));
    expect(rows).toHaveLength(1);
    expect(TREND_TERM_COLUMNS).toContain(posts.classificationTopics);
  });

  it('carries the primary languages of the posts behind the term, ignoring the unset ones', async () => {
    const bilingual = term('bilingual');
    await seedMany(3, { trendTerms: [bilingual], language: 'es' });
    await seedMany(2, { trendTerms: [bilingual], language: 'en' });

    const [candidate] = await candidatesFor([bilingual]);

    expect([...candidate.languages].sort()).toEqual(['en', 'es']);
  });

  it('separates the recent window from the trailing one', async () => {
    // `recentVolume` is the numerator of the burst statistic; counting the whole
    // window into it would make every term look like it is breaking now.
    const bursty = term('bursty');
    await seedMany(3, { trendTerms: [bursty], createdAt: recently(10) });
    await seedMany(2, {
      trendTerms: [bursty],
      // Inside the 24-hour window, outside the six-hour one.
      createdAt: new Date(Date.now() - 12 * 60 * 60 * 1000),
    });

    const [candidate] = await candidatesFor([bursty]);

    expect(candidate.measurement.volume).toBe(5);
    expect(candidate.measurement.recentVolume).toBe(3);
  });
});

describe('aggregateTermCandidates — one story written in different words', () => {
  const minutesAgo = (minutes: number): Date => new Date(Date.now() - minutes * 60 * 1000);
  const MIN_CORPUS_PER_HOUR = 20;

  it('joins terms that rise together without sharing most posts, and leaves out one that does not', async () => {
    const story = term('storyalpha');
    const fragment = term('storybeta');
    const bystander = term('storygamma');

    // An hour only counts toward a term's SHARE when the corpus had enough posts
    // in it, as every hour of a real network does.
    for (const minutes of [80, 140, 200, 280, 340]) {
      await seedMany(MIN_CORPUS_PER_HOUR, { createdAt: minutesAgo(minutes) });
    }

    // `fragment` is mostly written WITHOUT `story` (0.4 co-occurrence, below the
    // 0.6 bar) but rises hour for hour with it: 20/40/60 against 10/20/30.
    for (const [minutes, alone, other, both] of [
      [80, 16, 6, 4],
      [140, 32, 12, 8],
      [200, 48, 18, 12],
    ] as const) {
      await seedMany(alone, { trendTerms: [story], createdAt: minutesAgo(minutes) });
      await seedMany(other, { trendTerms: [fragment], createdAt: minutesAgo(minutes) });
      await seedMany(both, { trendTerms: [story, fragment], createdAt: minutesAgo(minutes) });
    }
    // The control shares 8 posts with `story` — enough overlap to be considered —
    // but peaks in the hours where `story` is quiet.
    await seedMany(8, { trendTerms: [story, bystander], createdAt: minutesAgo(280) });
    await seedMany(12, { trendTerms: [bystander], createdAt: minutesAgo(340) });

    const rows = await candidatesFor([story, fragment, bystander]);
    const byName = new Map(rows.map((row) => [row.measurement.term, row]));

    expect(byName.get(story)?.members.sort()).toEqual([story, fragment].sort());
    expect(byName.has(fragment)).toBe(false);
    expect(byName.get(bystander)?.members).toEqual([bystander]);
  });
});

describe('aggregateTermCandidates — a short form joins the fuller name it belongs to', () => {
  it('joins `mason` to `chris mason` on one shared post, and leaves a dwarfing word alone', async () => {
    const fragment = term('mason');
    const container = `chris ${fragment}`;
    const generic = term('house');
    const genericContainer = `white ${generic}`;

    await seedMany(1, { trendTerms: [fragment, container] });
    await seedMany(5, { trendTerms: [fragment] });
    await seedMany(3, { trendTerms: [container] });
    // A word with many uses beside a name that holds it: far past the size guard.
    await seedMany(1, { trendTerms: [generic, genericContainer] });
    await seedMany(19, { trendTerms: [generic] });
    await seedMany(4, { trendTerms: [genericContainer] });

    const rows = await candidatesFor([fragment, container, generic, genericContainer]);
    const byName = new Map(rows.map((row) => [row.measurement.term, row]));

    const merged = [...byName.values()].find((row) => row.members.includes(fragment));
    expect(merged?.members.sort()).toEqual([fragment, container].sort());
    expect(byName.get(generic)?.members).toEqual([generic]);
    expect(byName.get(genericContainer)?.members).toEqual([genericContainer]);
  });
});
