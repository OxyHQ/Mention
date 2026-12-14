import { toBaseLanguages } from '@mention/shared-types';
import { localizedSubjectPosts } from '../../mtn/feed/localizedSubjectPosts';
import { isTopicSlug } from '../moderation/contentClassification/taxonomy';
import { notARepostSql, notCollapsedCrosspostSql } from '../../utils/feedQueryBuilder';
import { recentCoverage } from '../accounts/publicCoverage';
import { topicName } from '../topics/topicNames';
import { isExcludedUserTopic, withoutExcludedUserTopics } from '../topics/excludedUserTopics';
import {
  type RequestLanguages,
  languageLadder,
  loadViewerLanguages,
} from '../../utils/viewerLanguage';
/**
 * ContentAffinityService — Phase-2 (increment 1) of the recommendation engine.
 *
 * Computes viewer-scoped "content affinity" candidate authors: Oxy user ids the
 * viewer would likely want to FOLLOW because they already enjoy that author's
 * CONTENT. These ids are contributed to the Oxy ranking call as `boosts` (Oxy
 * injects them into its candidate pool, subject to eligibility, and weights them
 * via the `appBoost` signal). Mention only COMPUTES good candidates; Oxy ranks.
 *
 * Four Mention-only content signals, summed per author:
 *
 *  1. HASHTAG AFFINITY (weaker) — for each hashtag the viewer follows
 *     (`EntityFollow` entityType `'hashtag'`), the recent, active, PUBLIC authors
 *     posting under it. An author scores higher the more of the viewer's followed
 *     hashtags they cover (distinct-tag coverage), with a per-author post-volume
 *     bonus that saturates so a single prolific author cannot dominate.
 *
 *  2. TOPIC AFFINITY (weaker) — for each topic the viewer has demonstrably
 *     engaged with (`UserBehavior.preferredTopics`, populated from the AI
 *     `postClassification.topicRefs`), the recent PUBLIC authors posting under
 *     that topic. Like hashtag affinity but driven by INFERRED interest rather
 *     than explicit follows, and each topic is scaled by the viewer's maintained
 *     per-topic weight so strongly-preferred topics matter more.
 *
 *  3. ENGAGEMENT AFFINITY (stronger) — authors of posts the viewer LIKED, REPLIED
 *     TO, or BOOSTED. A direct, intentional signal, so it is weighted well above
 *     topic/hashtag co-occurrence.
 *
 *  4. PREFERRED-AUTHOR AFFINITY (strongest) — authors the viewer has a maintained
 *     relationship with (`UserBehavior.preferredAuthors`), carrying a
 *     recency-decayed relationship weight (0..1) that already folds in like/boost/
 *     comment/save/share counts AND the video-surface dampener. This is the single
 *     best "who to follow" signal: it is the long-horizon, decayed roll-up of the
 *     viewer's real engagement, so it is weighted highest.
 *
 * Aggregation is bounded and viewer-scoped (every query is index-served and
 * limited), so this is cheap enough to run per recommendation request. Results
 * are additionally cached per-viewer in Redis with a short TTL.
 *
 * NEGATIVE SIGNALS: authors the viewer has hidden/muted/blocked (Oxy-owned
 * block/restrict relations, Mention-local mutes, AND
 * `UserBehavior.hiddenAuthors`/`mutedAuthors`/`blockedAuthors`) are excluded
 * from candidates, and topics the viewer has hidden (`UserBehavior.hiddenTopics`)
 * are removed from the topic-affinity input so we never recommend "more of what
 * you told us to stop showing you".
 *
 * SOFT-FAIL CONTRACT: this service is additive. The caller
 * ({@link RecommendationService}) wraps it in try/catch and proceeds with no
 * boosts on any error. The service itself also degrades each individual signal
 * to empty on error so a single failing query never sinks the whole computation.
 */

import { MtnConfig, isVideoSurface } from '@mention/shared-types';
import { and, arrayOverlaps, desc, eq, gte, inArray, isNotNull, sql, type SQL } from 'drizzle-orm';
import { config } from '../../config';
import { loadQualityEvidence } from '../quality/consume/evidence';
import { cachedTextWeight } from '../quality/store/accountHistory';
import { accountWeight } from '../quality/standing';
import { ethosLift, topicActivity } from '../accounts/accountExpertise';
import { topicCoverage } from '../moderation/contentClassification/topicHierarchy';
import { profileEvidence } from './topicProfiles';
import { federatedActors } from '../../db/schema/federation';
import { getDb } from '../../db/postgres';
import { entityFollows, likes } from '../../db/schema/engagement';
import { userSettings } from '../../db/schema/userProfile';
import { posts } from '../../db/schema/posts';
import { topicAffinityPosts } from '../../db/schema/discovery';
import type { UserBehaviorRecord } from '../../db/userProfile/userBehaviorRecord';
import { loadUserBehavior } from '../../db/userProfile/userBehaviorRepository';
import { resolvePageLimit } from '@oxy.so/utils/paging';
import { getRedisClient } from '../../utils/redis';
import { logger } from '../../utils/logger';
import {
  getFollowingIdSet,
  ProfileVisibility,
  requiresAccessCheck,
  type OxyClient,
} from '../../utils/privacyHelpers';
import { UserPrivacyManager } from '../../mtn/UserPrivacyManager';
import { typeIsNotRepost, typeIsRepost } from '../../utils/repostType';

/** Recency window for content signals (days). */
const WINDOW_DAYS = 30;
const WINDOW_MS = WINDOW_DAYS * 24 * 60 * 60 * 1000;

/** Default cap on returned candidate authors. */
export const DEFAULT_CONTENT_CANDIDATE_LIMIT = 30;

/** Hard cap regardless of caller-requested limit. */
const MAX_CONTENT_CANDIDATE_LIMIT = 50;

/**
 * Bounded scan sizes. Every query that fans out over the viewer's history is
 * capped so the per-request cost stays predictable no matter how active the
 * viewer is or how many people post under a followed hashtag.
 */
// Widened modestly so a very active viewer's history is less likely to be
// truncated before it can produce candidates, while staying bounded for a
// predictable per-request cost (every query below is index-served).
const MAX_FOLLOWED_HASHTAGS = 40; // was 25
const MAX_AUTHORS_PER_HASHTAG = 200;
const MAX_LIKES_SCANNED = 500; // was 300
const MAX_VIEWER_INTERACTIONS_SCANNED = 500; // was 300

/**
 * Top-N maintained `preferredTopics` consulted for the TOPIC-affinity signal.
 * The model keeps up to {@link MtnConfig.preferences.maxPreferredTopics}; we only
 * fan out over the strongest few so a topic the viewer barely touched does not
 * pull in a wide, weakly-related author set.
 */
const MAX_PREFERRED_TOPICS = 20;

/** Per-topic author scan cap for the topic-affinity aggregation (mirrors hashtag). */
const MAX_AUTHORS_PER_TOPIC = 200;
// A popular topic's first 200 posts often come from a single day.
const RECURRING_TOPIC_SCAN_LIMIT = 2000;

/** Per-viewer Redis cache TTL (seconds). Short so affinity stays fresh. */
const CACHE_TTL_SECONDS = 120;

/** Redis key namespace for cached content-affinity candidates. */
const CACHE_PREFIX = 'rec:affinity:v3:';

/**
 * Base weights per signal. Engagement is a direct, intentional signal and is
 * therefore weighted well above hashtag co-occurrence.
 */
const HASHTAG_TAG_WEIGHT = 1; // per distinct followed hashtag an author covers
const HASHTAG_VOLUME_BONUS_MAX = 1; // saturating bonus for posting volume under tags
const ENGAGEMENT_LIKE_WEIGHT = 3;
const ENGAGEMENT_REPLY_WEIGHT = 4;
const ENGAGEMENT_BOOST_WEIGHT = 5;

/**
 * TOPIC AFFINITY. Per topic the viewer engaged with, an author covering it earns
 * this weight scaled by the viewer's maintained per-topic weight (0..1), plus the
 * same saturating volume bonus the hashtag signal uses. Kept on par with hashtag
 * affinity (both are weak co-occurrence signals).
 */
const TOPIC_TAG_WEIGHT = 1;
const TOPIC_VOLUME_BONUS_MAX = 1;

/**
 * PREFERRED-AUTHOR AFFINITY base. The maintained relationship `weight` is already
 * a recency-decayed, surface-aware roll-up in [0, 1], so the contributed score is
 * `weight * PREFERRED_AUTHOR_WEIGHT`. Set so a fully-saturated relationship
 * (weight ≈ 1) slightly outscores a single boost — the strongest single "who to
 * follow" signal — while a faint relationship stays modest.
 */
const PREFERRED_AUTHOR_WEIGHT = 6;

/** A single content-affinity candidate author. */
export interface ContentCandidate {
  /** Candidate author's Oxy user id. */
  userId: string;
  /** Aggregated, normalized affinity weight (>0). */
  weight: number;
  /** Human-readable signal reasons (e.g. `'hashtag'`, `'engagement'`). */
  reasons: string[];
  /** Apply the same adjustment to any additional evidence from Oxy. */
  qualityWeight?: number;
}

/** Options for {@link ContentAffinityService.getContentCandidates}. */
export interface GetContentCandidatesOptions {
  /** Authoritative privacy read from this recommendation request only. Never cached or taken from request input. */
  privacy?: { viewerId: string; excludedIds: readonly string[] };
  /** Limit to authors repeatedly covering this explicit topic, independent of history. */
  topic?: string;
  requestLanguages?: RequestLanguages;
  /** Max candidates to return (clamped to [1, MAX_CONTENT_CANDIDATE_LIMIT]). */
  limit?: number;
  /** Authenticated per-request client for Oxy-owned privacy and graph reads. */
  oxyClient?: OxyClient;
}

/** Mutable per-author accumulator used while aggregating signals. */
interface AuthorAccumulator {
  weight: number;
  reasons: Set<string>;
}

// Prefer recurring publication in the reader's own languages ahead
// of activity tie breaks. Never substitute language for topic evidence.
function languageLift(preferred: string[], published?: string[]) {
  if (!published?.length) return 0;
  const rank = preferred.findIndex((language) => published.includes(language));
  return rank === 0 ? 1 : rank > 0 ? 0.5 : 0;
}

function coverageTerms(topic: string, hidden: Set<string>) {
  const terms = topicCoverage(topic, hidden);
  // News coverage alone never proves journalism. Require a second signal
  // from that account's profile before showing related authors.
  if (terms.length && topic === 'journalism' && !hidden.has('news')) terms.push('news');
  return terms;
}

export class ContentAffinityService {
  // Share only the public evidence while the same topic is being scanned.
  // The caller copies it before applying any viewer-specific rules.
  private readonly inFlightTopics = new Map<string, Promise<Map<string, AuthorAccumulator>>>();

  private recurringAuthors(terms: string[], since: Date) {
    const topic = JSON.stringify(terms);
    const active = this.inFlightTopics.get(topic);
    if (active) return active;
    const pending = this.computeTopicAffinity(
      undefined,
      since,
      terms.map((topic) => ({ topic, weight: 1 })),
      true,
    ).finally(() => this.inFlightTopics.delete(topic));
    this.inFlightTopics.set(topic, pending);
    return pending;
  }

  /** Recover recurring authors of unlabelled original posts for a sparse
   * topic chip. A fresh public sample must stand on its own across two
   * different days. Exclusions and profile visibility still run below. */
  private async localizedAuthors(
    topic: string,
    languages: string[],
    since: Date,
    hidden: Set<string>,
    existing: ReadonlyMap<string, AuthorAccumulator>,
  ) {
    const rows = await localizedSubjectPosts({
      use: 'authors',
      languages,
      subjects: [topic],
      hidden,
      exclude: new Set(),
      cap: 36,
      conditions: [
        eq(posts.visibility, 'public'),
        eq(posts.status, 'published'),
        eq(posts.isReply, false),
        notARepostSql(),
        notCollapsedCrosspostSql(),
        gte(posts.createdAt, since),
        sql`${posts.createdAt} <= now()`,
        arrayOverlaps(posts.classificationLanguages, languages),
      ],
    });
    const dates = new Map<string, Set<number>>();
    const result = new Map<string, AuthorAccumulator>();
    const now = Date.now();
    for (const row of rows) {
      const author = row.oxyUserId;
      if (!author || existing.has(author)) continue;
      const days = dates.get(author) ?? new Set<number>();
      days.add(Math.floor(row.createdAt.getTime() / 86400000));
      dates.set(author, days);
      if (days.size >= 2) {
        result.set(author, {
          weight: TOPIC_TAG_WEIGHT + topicActivity(days.size, Math.max(...days) * 86400000, now),
          reasons: new Set(['topic']),
        });
      }
    }
    return result;
  }

  /** One indexed read over the shortlist, never a scan of all remote profiles.
   * Give specialists a chance before truncating to the list sent to Oxy. */
  private async weighRemoteProfiles(topic: string, authors: Map<string, AuthorAccumulator>) {
    if (!authors.size) return;
    try {
      const rows = await getDb()
        .selectDistinctOn([federatedActors.oxyUserId], {
          id: federatedActors.oxyUserId,
          type: federatedActors.type,
          bio: sql<string>`left(${federatedActors.summary}, 1000)`,
        })
        .from(federatedActors)
        .where(
          and(
            inArray(federatedActors.oxyUserId, [...authors.keys()]),
            eq(federatedActors.suspended, false),
            isNotNull(federatedActors.summary),
          ),
        )
        .orderBy(
          federatedActors.oxyUserId,
          sql`${federatedActors.lastFetchedAt} desc nulls last`,
          federatedActors.id,
        );
      for (const { id, bio, type } of rows) {
        const author = id && authors.get(id);
        if (!author) continue;
        const relevance = profileEvidence(bio, topic, type);
        if (!relevance && author.reasons.has('related')) {
          authors.delete(id);
          continue;
        }
        if (relevance) {
          author.weight += 0.5 * relevance;
          author.reasons.add('profile');
        }
      }
    } catch (error) {
      logger.warn(
        '[ContentAffinity] profile evidence unavailable, retaining topic evidence',
        error,
      );
    }
  }

  /**
   * Compute content-affinity candidate authors for a viewer. Always resolves;
   * any internal error degrades the offending signal to empty (and, in the worst
   * case, the whole result to `[]`). Returns `[]` when the viewer has no followed
   * hashtags and no engagement.
   */
  async getContentCandidates(
    viewerId: string,
    opts: GetContentCandidatesOptions = {},
  ): Promise<ContentCandidate[]> {
    if (!viewerId) return [];
    const limit = resolvePageLimit(opts.limit, {
      fallback: DEFAULT_CONTENT_CANDIDATE_LIMIT,
      max: MAX_CONTENT_CANDIDATE_LIMIT,
    });

    // Explicit topic chips use only recurring subject evidence. Share the
    // privacy and ranking path, never a cached page for a different selection.
    const cacheKey = opts.topic ? undefined : `${CACHE_PREFIX}${viewerId}:l:${limit}`;
    if (cacheKey) {
      const cached = await this.readCache(cacheKey);
      if (cached) return cached;
    }

    const since = new Date(Date.now() - WINDOW_MS);
    const behavior = await this.loadBehavior(viewerId);
    const hiddenTopics = this.collectHiddenTopics(behavior);
    const canonical = opts.topic && topicName(opts.topic);
    const topic = canonical && isTopicSlug(canonical) ? canonical : opts.topic;
    const terms = topic ? coverageTerms(topic, hiddenTopics) : [];
    if (opts.topic && !terms.length) return [];
    const signals = opts.topic
      ? [this.recurringAuthors(terms, since)]
      : [
          this.computeHashtagAffinity(viewerId, since),
          this.computeTopicAffinity(
            viewerId,
            since,
            this.collectPreferredTopics(behavior, hiddenTopics),
          ),
          this.computeEngagementAffinity(viewerId, since),
          this.computePreferredAuthorAffinity(behavior),
        ];
    const [relationExcluded, sources, locales] = await Promise.all([
      opts.privacy?.viewerId === viewerId
        ? opts.privacy.excludedIds
        : this.resolveExcludeIds(viewerId, opts.oxyClient),
      Promise.all(signals),
      opts.topic && opts.requestLanguages ? loadViewerLanguages(viewerId, opts.oxyClient) : [],
    ]);

    const languages = opts.topic
      ? toBaseLanguages(languageLadder(opts.requestLanguages, locales))
      : [];
    // Do not mutate the shared in-flight result with reader-language evidence.
    if (topic && isTopicSlug(topic) && languages.length && sources[0].size < Math.min(limit, 12)) {
      sources.push(await this.localizedAuthors(topic, languages, since, hiddenTopics, sources[0]));
    }

    // The full exclusion set = relation models (block/mute/restrict + self) PLUS
    // the behavior-tracked negative authors (hidden/muted/blocked from the feed).
    // A hidden author must never resurface as a follow recommendation.
    const excluded = new Set<string>(relationExcluded);
    for (const id of this.collectNegativeAuthors(behavior)) excluded.add(id);

    // Merge the per-author accumulators from all signals.
    const merged = new Map<string, AuthorAccumulator>();
    for (const source of sources) {
      for (const [authorId, acc] of source) {
        if (!authorId || authorId === viewerId || excluded.has(authorId)) continue;
        const existing = merged.get(authorId);
        if (existing) {
          existing.weight += acc.weight;
          for (const r of acc.reasons) existing.reasons.add(r);
        } else {
          merged.set(authorId, { weight: acc.weight, reasons: new Set(acc.reasons) });
        }
      }
    }

    await this.filterCandidateProfileAccess(viewerId, merged, opts.oxyClient);

    // Blend in a MODEST author-authority lift (follower count + reach), with a
    // popularity floor: content affinity stays the dominant signal, established
    // candidates get a small bounded boost, and small creators stay ~neutral.
    // Oxy already ranks profiles for reach. Topic chips need subject evidence
    // instead of another remote follower-count lookup.
    const [quality, coverage] = await Promise.all([
      config.quality.signals === 'enforce' && merged.size
        ? loadQualityEvidence('recommendation', { authorIds: [...merged.keys()], postIds: [] })
        : undefined,
      languages.length ? recentCoverage([...merged.keys()]) : undefined,
      topic ? this.weighRemoteProfiles(topic, merged) : this.applyAuthorityBlend(merged),
    ]);

    const candidates: ContentCandidate[] = Array.from(merged.entries())
      .map(([userId, acc]) => {
        const qualityWeight = Math.min(
          cachedTextWeight(userId),
          accountWeight(quality?.notes.get(userId), quality?.jury.accounts.get(userId)),
        );
        return {
          userId,
          weight:
            (acc.weight + languageLift(languages, coverage?.get(userId)?.languages)) *
            qualityWeight,
          reasons: Array.from(acc.reasons).sort(),
          ...(opts.topic && qualityWeight !== 1 ? { qualityWeight } : {}),
        };
      })
      // Highest affinity first; tie-break on id for deterministic output.
      .sort((a, b) => b.weight - a.weight || (a.userId < b.userId ? -1 : 1))
      .slice(0, limit);

    if (cacheKey) await this.writeCache(cacheKey, candidates);
    return candidates;
  }

  /**
   * Load the viewer's maintained {@link UserBehaviorRecord} aggregate (preferred
   * authors/topics + negative-signal lists). Returns null on a miss or any error
   * so every behavior-derived signal simply runs empty — the service stays
   * additive and never throws on a behavior read.
   */
  private async loadBehavior(viewerId: string): Promise<UserBehaviorRecord | null> {
    try {
      return await loadUserBehavior(viewerId);
    } catch (error) {
      logger.warn('[ContentAffinity] behavior load failed', error);
      return null;
    }
  }

  /**
   * The viewer's hidden-topic slugs (lowercased) from the behavior doc. Used to
   * strip suppressed topics out of the topic-affinity input.
   */
  private collectHiddenTopics(behavior: UserBehaviorRecord | null): Set<string> {
    const set = new Set<string>();
    for (const t of withoutExcludedUserTopics(behavior?.hiddenTopics ?? [])) {
      if (typeof t === 'string' && t.length > 0) {
        set.add(t.toLowerCase());
        set.add(topicName(t));
      }
    }
    return set;
  }

  /**
   * The viewer's behavior-tracked negative AUTHORS — hidden, muted, and blocked
   * from the feed — as a flat id list. These join the relation-model exclusions so
   * an author the viewer suppressed is never recommended as someone to follow.
   */
  private collectNegativeAuthors(behavior: UserBehaviorRecord | null): string[] {
    if (!behavior) return [];
    const ids: string[] = [];
    for (const list of [behavior.hiddenAuthors, behavior.mutedAuthors, behavior.blockedAuthors]) {
      for (const id of list ?? []) {
        if (typeof id === 'string' && id.length > 0) ids.push(id);
      }
    }
    return ids;
  }

  /**
   * The viewer's strongest engaged topics (top {@link MAX_PREFERRED_TOPICS} by
   * maintained weight), minus any hidden topics, as `{ topic, weight }`. `weight`
   * is the maintained per-topic relationship strength in [0, 1] — it scales the
   * topic-affinity contribution so a strongly-preferred topic pulls authors in
   * harder than a barely-touched one.
   */
  private collectPreferredTopics(
    behavior: UserBehaviorRecord | null,
    hiddenTopics: Set<string>,
  ): Array<{ topic: string; weight: number }> {
    const prefs = behavior?.preferredTopics ?? [];
    return (
      prefs
        .map((p) => ({
          topic: typeof p.topic === 'string' ? p.topic.trim().toLowerCase() : '',
          weight:
            typeof p.weight === 'number' && Number.isFinite(p.weight)
              ? Math.max(0, Math.min(1, p.weight))
              : 0,
        }))
        .filter(
          (p) =>
            p.topic.length > 0 &&
            p.weight > 0 &&
            !hiddenTopics.has(p.topic) &&
            !isExcludedUserTopic(p.topic),
        )
        // The model already keeps preferredTopics sorted by weight desc, but sort
        // defensively so the cap takes the genuinely strongest topics.
        .sort((a, b) => b.weight - a.weight)
        .slice(0, MAX_PREFERRED_TOPICS)
    );
  }

  /**
   * PREFERRED-AUTHOR AFFINITY. Turn the maintained `preferredAuthors` roll-up into
   * per-author accumulators. Each author's contribution is its recency-decayed
   * relationship `weight` (0..1, already surface-aware) times
   * {@link PREFERRED_AUTHOR_WEIGHT}. This is the strongest single "who to follow"
   * signal because it is the long-horizon decayed summary of the viewer's real
   * engagement. Zero/invalid weights contribute nothing. Pure in-memory — the
   * behavior doc was already fetched.
   */
  private computePreferredAuthorAffinity(
    behavior: UserBehaviorRecord | null,
  ): Map<string, AuthorAccumulator> {
    const result = new Map<string, AuthorAccumulator>();
    for (const pref of behavior?.preferredAuthors ?? []) {
      const authorId = typeof pref.authorId === 'string' ? pref.authorId : '';
      const weight =
        typeof pref.weight === 'number' && Number.isFinite(pref.weight) ? pref.weight : 0;
      if (authorId.length === 0 || weight <= 0) continue;
      result.set(authorId, {
        weight: Math.max(0, Math.min(1, weight)) * PREFERRED_AUTHOR_WEIGHT,
        reasons: new Set(['preferred-author']),
      });
    }
    return result;
  }

  /**
   * TOPIC AFFINITY. For the viewer's strongest engaged topics, aggregate the
   * recent PUBLIC, published authors posting under any of them (matched on the AI
   * `postClassification.topics` slugs, index-served). Each author's weight rises
   * with how many of the viewer's preferred topics they cover — weighted by the
   * viewer's per-topic strength — plus a saturating post-volume bonus. Mirrors
   * {@link computeHashtagAffinity} but driven by inferred interest.
   */
  private async computeTopicAffinity(
    viewerId: string | undefined,
    since: Date,
    preferredTopics: Array<{ topic: string; weight: number }>,
    requireRecurring = false,
  ): Promise<Map<string, AuthorAccumulator>> {
    const result = new Map<string, AuthorAccumulator>();
    if (preferredTopics.length === 0) return result;

    const topicWeight = new Map<string, number>();
    for (const p of preferredTopics) topicWeight.set(p.topic, p.weight);
    const topics = Array.from(topicWeight.keys());

    try {
      // One aggregation: recent public posts whose classified topics intersect the
      // viewer's preferred topics, grouped by author, tracking which preferred
      // topics they covered and their post volume.
      //
      // The posts come from `topic_affinity_posts`, a narrow table of exactly
      // the eligible rows (public, published, authored, non-boost, with topics,
      // last 30 days) that triggers on `posts` keep current in the writing
      // transaction. Reading `posts` itself cost up to ~17k heap pages per call —
      // pages the engagement counters keep rewriting, so never all-visible and
      // rarely cached: slow-query median 18 s in a normal week (2026-10-03..09).
      // The table's eligibility filter replaces the one this query used to
      // carry; the `since` window still applies here, so a row the expiry sweep
      // has not reached yet is never read.
      //
      // The bounded scan is an inner subquery so the row cap applies BEFORE the
      // grouping — grouping the whole corpus
      // and capping afterwards would be a different (and unbounded) query.
      //
      // `count(distinct id)` and NOT `count(*)`: the lateral `unnest` emits one
      // row per (post, topic) pair, so `count(*)` would score a post covering
      // three preferred topics as three posts; the unit is posts.
      const scanned = getDb()
        .select({
          id: topicAffinityPosts.postId,
          createdAt: topicAffinityPosts.createdAt,
          oxyUserId: topicAffinityPosts.oxyUserId,
          classificationTopics: topicAffinityPosts.topics,
        })
        .from(topicAffinityPosts)
        .where(
          and(
            arrayOverlaps(topicAffinityPosts.topics, topics),
            gte(topicAffinityPosts.createdAt, since),
          ),
        )
        .orderBy(
          sql`${topicAffinityPosts.createdAt} desc nulls last`,
          sql`${topicAffinityPosts.postId} desc nulls last`,
        )
        .limit(
          requireRecurring ? RECURRING_TOPIC_SCAN_LIMIT : MAX_AUTHORS_PER_TOPIC * topics.length,
        )
        .as('scanned');

      if (requireRecurring) {
        // The overlap already established one subject. Avoid expanding the
        // arrays and counting every parent/child combination again.
        const days = sql<number>`count(distinct (${scanned.createdAt} at time zone 'UTC')::date)::int`;
        const last = sql<number>`extract(epoch from max(${scanned.createdAt}))*1000`.mapWith(
          Number,
        );
        const relatedNews = topics.includes('journalism') && topics.includes('news');
        const direct = relatedNews
          ? sql<boolean>`count(distinct (${scanned.createdAt} at time zone 'UTC')::date) filter (where ${arrayOverlaps(
              scanned.classificationTopics,
              topics.filter((t) => t !== 'news'),
            )}) >= 2`
          : sql<boolean>`true`;
        const authors = await getDb()
          .select({ id: scanned.oxyUserId, days, last, direct })
          .from(scanned)
          .groupBy(scanned.oxyUserId)
          .having(sql`${days} >= 2`)
          .orderBy(
            ...(relatedNews ? [sql`${direct} desc`] : []),
            sql`${days} desc`,
            sql`${last} desc`,
            scanned.oxyUserId,
          )
          .limit(MAX_AUTHORS_PER_TOPIC);
        const now = Date.now();
        for (const author of authors) {
          if (!author.id || author.id === viewerId) continue;
          result.set(author.id, {
            weight: TOPIC_TAG_WEIGHT + topicActivity(author.days, author.last, now),
            reasons: new Set(author.direct ? ['topic'] : ['related']),
          });
        }
        return result;
      }
      const evidence = sql<number>`count(distinct ${scanned.id})::int`;
      const rows = await getDb()
        .select({
          _id: sql<string>`${scanned.oxyUserId}`,
          matchedTopics: sql<string[]>`array_agg(distinct topic)`,
          postCount: evidence,
        })
        .from(scanned)
        .innerJoin(
          sql`lateral unnest(${scanned.classificationTopics}) as topic`,
          // `sql.param` binds the whole list as ONE array parameter. A bare
          // `${topics}` interpolates as a ROW constructor (`($1, $2)`), which
          // Postgres rejects: `op ANY/ALL (array) requires array on right
          // side`. `inArray` is not available here — `topic` is an `unnest`
          // alias, not a drizzle column.
          sql`topic = any(${sql.param(topics)})`,
        )
        .groupBy(scanned.oxyUserId)
        // A LIMIT with no ORDER BY leaves WHICH groups survive up to the
        // planner, so beyond the cap the result would vary between identical
        // runs. Broadest coverage first, then volume, then the id purely so the
        // order is total.
        .orderBy(sql`count(distinct topic) desc`, sql`${evidence} desc`, sql`${scanned.oxyUserId}`)
        .limit(MAX_AUTHORS_PER_TOPIC);

      for (const row of rows) {
        const authorId = row._id;
        if (typeof authorId !== 'string' || authorId.length === 0 || authorId === viewerId) {
          continue;
        }
        // `array_agg(distinct topic)` already returns the flat distinct set of
        // preferred topics this author covered. Each is scored by the viewer's per-topic weight.
        const distinctTopics = new Set<string>(row.matchedTopics ?? []);
        if (distinctTopics.size === 0) continue;

        let coverageWeight = 0;
        for (const t of distinctTopics) coverageWeight += topicWeight.get(t) ?? 0;
        if (coverageWeight <= 0) continue;

        const postCount = row.postCount ?? 0;
        const volumeBonus =
          TOPIC_VOLUME_BONUS_MAX * (Math.log1p(postCount) / Math.log1p(postCount + 4));
        const weight = coverageWeight * TOPIC_TAG_WEIGHT + volumeBonus;

        result.set(authorId, { weight, reasons: new Set(['topic']) });
      }
    } catch (error) {
      logger.warn('[ContentAffinity] topic affinity failed', error);
      return new Map();
    }
    return result;
  }

  /**
   * Remove candidates whose Mention profile ACLs are not visible to the viewer.
   * Oxy Ranking only receives boosted user ids, so local Mention-only profile
   * visibility must be enforced before boosts leave this service. Missing
   * settings default to public, matching the UserSettings schema default; query
   * failures fail closed by clearing all candidates.
   */
  private async filterCandidateProfileAccess(
    viewerId: string,
    merged: Map<string, AuthorAccumulator>,
    oxyClient?: OxyClient,
  ): Promise<void> {
    const authorIds = Array.from(merged.keys()).filter((id) => id !== viewerId);
    if (authorIds.length === 0) return;

    try {
      const rows = await getDb()
        .select({
          oxyUserId: userSettings.oxyUserId,
          profileVisibility: userSettings.privacyProfileVisibility,
        })
        .from(userSettings)
        .where(inArray(userSettings.oxyUserId, authorIds));
      const visibilityByAuthor = new Map<string, string>();
      for (const row of rows) {
        visibilityByAuthor.set(row.oxyUserId, row.profileVisibility ?? ProfileVisibility.PUBLIC);
      }

      const protectedAuthorIds = authorIds.filter((authorId) => {
        const visibility = visibilityByAuthor.get(authorId) ?? ProfileVisibility.PUBLIC;
        return requiresAccessCheck(visibility);
      });
      if (protectedAuthorIds.length === 0) return;

      const followingIds = await getFollowingIdSet(viewerId, oxyClient);
      for (const authorId of protectedAuthorIds) {
        if (!followingIds.has(authorId)) merged.delete(authorId);
      }
    } catch (error) {
      logger.warn(
        '[ContentAffinity] candidate profile ACL filter failed; dropping candidates:',
        error,
      );
      merged.clear();
    }
  }

  /**
   * Multiply each merged candidate's affinity weight by a MODEST author-authority
   * factor derived from the candidate's follower count (a proxy for reach). The
   * factor is the shared, bounded `calculateAuthorityScore` (floor ~0.9, ceiling
   * ~1.4), so:
   *   - content affinity remains the dominant ranking signal,
   *   - established/high-reach candidates get a small lift, and
   *   - small creators and authors whose follower count is unknown stay ~neutral
   *     (popularity FLOOR philosophy — never zeroed, never dominating).
   *
   * Follower counts come from the shared, cache-backed user-summary resolver, so
   * this is one batched Redis read + at most one bulk Oxy fetch for cold authors.
   * SOFT-FAIL: any error leaves the weights as the pure content-affinity values.
   */
  private async applyAuthorityBlend(merged: Map<string, AuthorAccumulator>): Promise<void> {
    const authorIds = Array.from(merged.keys());
    if (authorIds.length === 0) return;

    try {
      // Lazy imports to avoid any module-load ordering coupling.
      const [{ resolveUserSummaries }, { feedRankingService }] = await Promise.all([
        import('../posts/PostHydrationService.js'),
        import('./FeedRankingService.js'),
      ]);

      const resolved = await resolveUserSummaries(authorIds);
      for (const [authorId, acc] of merged) {
        const summary = resolved.get(authorId);
        const followerCount = summary?.followerCount;
        const authority = feedRankingService.calculateAuthorityScore(followerCount);
        acc.weight *= authority + ethosLift(summary?.ethosTier, summary?.user?.verified);
      }
    } catch (error) {
      logger.warn('[ContentAffinity] authority blend failed; using pure content affinity:', error);
    }
  }

  /**
   * Resolve the viewer's exclusion set (self + Oxy blocks/restrictions + local
   * mutes) as a Set for O(1) membership tests during the merge.
   */
  private async resolveExcludeIds(viewerId: string, oxyClient?: OxyClient): Promise<Set<string>> {
    const privacyState = await UserPrivacyManager.loadPrivacyState(viewerId, {
      oxyClient,
      includeRestricted: true,
    });
    return new Set<string>([viewerId, ...privacyState.excludedUserIds]);
  }

  /**
   * HASHTAG AFFINITY. Reads the viewer's followed hashtags, then aggregates the
   * recent PUBLIC, published authors posting under any of them. Each author's
   * weight rises with how many DISTINCT followed hashtags they cover plus a
   * saturating post-volume bonus.
   *
   * The stored tags are used AS-IS: `POST /entity-follows` canonicalizes them
   * with the same `normalizeHashtag` that derives `Post.hashtags`, so a second
   * normalization here would only be a rule free to drift from that one.
   */
  private async computeHashtagAffinity(
    viewerId: string,
    since: Date,
  ): Promise<Map<string, AuthorAccumulator>> {
    const result = new Map<string, AuthorAccumulator>();
    try {
      const follows = await getDb()
        .select({ entityId: entityFollows.entityId })
        .from(entityFollows)
        .where(and(eq(entityFollows.userId, viewerId), eq(entityFollows.entityType, 'hashtag')))
        .limit(MAX_FOLLOWED_HASHTAGS);

      const tags = withoutExcludedUserTopics(
        follows.map((row) => row.entityId).filter((tag) => tag.length > 0),
      );
      if (tags.length === 0) return result;

      // One aggregation: recent public posts under any followed tag, grouped by
      // author, tracking how many distinct followed tags they cover and their
      // post volume. Index-served by {hashtags, visibility, status, createdAt}.
      // Same shape as the topic aggregation above; see its comments for why the
      // scan is an inner subquery and why the count is `distinct id`.
      const scanned = getDb()
        .select({ id: posts.id, oxyUserId: posts.oxyUserId, hashtags: posts.hashtags })
        .from(posts)
        .where(
          and(
            arrayOverlaps(posts.hashtags, tags),
            eq(posts.visibility, 'public'),
            eq(posts.status, 'published'),
            typeIsNotRepost(posts.type),
            isNotNull(posts.oxyUserId),
            gte(posts.createdAt, since),
          ),
        )
        .orderBy(desc(posts.createdAt), desc(posts.id))
        .limit(MAX_AUTHORS_PER_HASHTAG * tags.length)
        .as('scanned');

      const rows = await getDb()
        .select({
          _id: sql<string>`${scanned.oxyUserId}`,
          matchedTags: sql<string[]>`array_agg(distinct tag)`,
          postCount: sql<number>`count(distinct ${scanned.id})::int`,
        })
        .from(scanned)
        .innerJoin(
          sql`lateral unnest(${scanned.hashtags}) as tag`,
          // One bound array parameter — see the topic aggregation above.
          sql`tag = any(${sql.param(tags)})`,
        )
        .groupBy(scanned.oxyUserId)
        // Deterministic beyond the cap — see the topic aggregation.
        .orderBy(
          sql`count(distinct tag) desc`,
          sql`count(distinct ${scanned.id}) desc`,
          sql`${scanned.oxyUserId}`,
        )
        .limit(MAX_AUTHORS_PER_HASHTAG);

      for (const row of rows) {
        const authorId = row._id;
        if (typeof authorId !== 'string' || authorId.length === 0 || authorId === viewerId) {
          continue;
        }
        // Already the flat distinct set — see the topic aggregation.
        const distinctTags = new Set<string>(row.matchedTags ?? []);
        const coverage = distinctTags.size;
        if (coverage === 0) continue;

        const postCount = row.postCount ?? 0;
        // Saturating volume bonus: log-scaled so a prolific author gets a modest,
        // capped lift rather than dominating purely on volume.
        const volumeBonus =
          HASHTAG_VOLUME_BONUS_MAX * (Math.log1p(postCount) / Math.log1p(postCount + 4));
        const weight = coverage * HASHTAG_TAG_WEIGHT + volumeBonus;

        result.set(authorId, { weight, reasons: new Set(['hashtag']) });
      }
    } catch (error) {
      logger.warn('[ContentAffinity] hashtag affinity failed', error);
      return new Map();
    }
    return result;
  }

  /**
   * ENGAGEMENT AFFINITY. Authors of posts the viewer LIKED, REPLIED TO, or
   * BOOSTED within the window. Likes are resolved Like→Post→author; replies and
   * boosts are read from the viewer's OWN posts (`parentPostId` / `boostOf`
   * point at the engaged post) and resolved to those posts' authors.
   */
  private async computeEngagementAffinity(
    viewerId: string,
    since: Date,
  ): Promise<Map<string, AuthorAccumulator>> {
    const result = new Map<string, AuthorAccumulator>();

    // (a) Likes → liked posts (carrying the originating surface). (b) Viewer's
    // own reply/boost posts → engaged post ids. Both bounded + index-served.
    // NOT named `likes`: that is the drizzle TABLE, imported at the top of this
    // file. Shadowing it here is harmless only for as long as this method issues
    // no query of its own — the moment one is added, `select().from(likes)`
    // would silently reference this local array instead.
    const [likedPosts, replyTargetIds, repostTargetIds] = await Promise.all([
      this.collectLikes(viewerId, since),
      this.collectViewerInteractionTargets(viewerId, since, 'reply'),
      this.collectViewerInteractionTargets(viewerId, since, 'boost'),
    ]);

    // Resolve every engaged post id to its author in ONE batched query, then
    // re-attribute the weight per signal. Map keeps post id → author.
    const allIds = new Set<string>([
      ...likedPosts.map((liked) => liked.postId),
      ...replyTargetIds,
      ...repostTargetIds,
    ]);
    if (allIds.size === 0) return result;

    const postAuthor = await this.resolvePostAuthors(Array.from(allIds));
    if (postAuthor.size === 0) return result;

    const addWeight = (authorId: string, weight: number, reason: string): void => {
      const existing = result.get(authorId);
      if (existing) {
        existing.weight += weight;
        existing.reasons.add(reason);
      } else {
        result.set(authorId, { weight, reasons: new Set([reason]) });
      }
    };

    const apply = (postIds: string[], weightPer: number, reason: string): void => {
      for (const postId of postIds) {
        const authorId = postAuthor.get(postId);
        if (!authorId || authorId === viewerId) continue;
        addWeight(authorId, weightPer, reason);
      }
    };

    // SURFACE-AWARE likes: a like from a video-first surface (reels) is mostly
    // about the CONTENT, not the author, so it contributes only a fraction of the
    // normal like weight toward this author becoming a FOLLOW candidate. Non-video
    // likes contribute the full weight (prior behavior). The popularity-floor
    // factor (~0.25) is the same shared constant used in UserBehavior attribution.
    const videoLikeFactor =
      MtnConfig.preferences.engagementContext.videoSurfaceAuthorAffinityFactor;
    for (const like of likedPosts) {
      const authorId = postAuthor.get(like.postId);
      if (!authorId || authorId === viewerId) continue;
      const weight = like.fromVideoSurface
        ? ENGAGEMENT_LIKE_WEIGHT * videoLikeFactor
        : ENGAGEMENT_LIKE_WEIGHT;
      addWeight(authorId, weight, 'engagement');
    }

    apply(replyTargetIds, ENGAGEMENT_REPLY_WEIGHT, 'engagement');
    apply(repostTargetIds, ENGAGEMENT_BOOST_WEIGHT, 'engagement');

    return result;
  }

  /**
   * Collect the posts the viewer liked within the window, each carrying whether
   * the like originated on a video-first surface (from the Like doc's `source`),
   * so the engagement-affinity author scan can discount reels likes. Legacy likes
   * with no `source` are treated as non-video (full weight), preserving prior
   * behavior.
   */
  private async collectLikes(
    viewerId: string,
    since: Date,
  ): Promise<Array<{ postId: string; fromVideoSurface: boolean }>> {
    try {
      const rows = await getDb()
        .select({ postId: likes.postId, source: likes.source })
        .from(likes)
        .where(and(eq(likes.userId, viewerId), gte(likes.createdAt, since)))
        .orderBy(desc(likes.createdAt), desc(likes.id))
        .limit(MAX_LIKES_SCANNED);
      return rows
        .map((row) => ({
          postId: row.postId,
          fromVideoSurface: isVideoSurface(row.source ?? undefined),
        }))
        .filter((row) => row.postId.length > 0);
    } catch (error) {
      logger.warn('[ContentAffinity] liked-post collection failed', error);
      return [];
    }
  }

  /**
   * Collect the post ids the viewer engaged with via REPLY or BOOST, read from
   * the viewer's own posts. For replies the target is `parentPostId`; for boosts
   * it is `boostOf` (the original local post id).
   */
  private async collectViewerInteractionTargets(
    viewerId: string,
    since: Date,
    kind: 'reply' | 'boost',
  ): Promise<string[]> {
    try {
      const shared: SQL[] = [
        eq(posts.oxyUserId, viewerId),
        eq(posts.status, 'published'),
        eq(posts.visibility, 'public'),
        gte(posts.createdAt, since),
      ];
      const conditions =
        kind === 'boost'
          ? [...shared, typeIsRepost(posts.type), isNotNull(posts.repostOf)]
          : [...shared, isNotNull(posts.parentPostId)];

      const rows = await getDb()
        .select({ boostOf: posts.repostOf, parentPostId: posts.parentPostId })
        .from(posts)
        .where(and(...conditions))
        .orderBy(desc(posts.createdAt), desc(posts.id))
        .limit(MAX_VIEWER_INTERACTIONS_SCANNED);

      const targets: string[] = [];
      for (const row of rows) {
        const value = kind === 'boost' ? row.boostOf : row.parentPostId;
        if (value) targets.push(value);
      }
      return targets;
    } catch (error) {
      logger.warn('[ContentAffinity] target collection failed', {
        type: kind,
        error,
      });
      return [];
    }
  }

  /**
   * Resolve a batch of post ids to their author oxyUserIds in one query. A post
   * that is absent, unpublished, non-public or has no author is simply not in
   * the returned map.
   *
   * A malformed id is simply not found: ids are `text`, so one malformed id
   * cannot fail the batch.
   */
  private async resolvePostAuthors(postIds: string[]): Promise<Map<string, string>> {
    const map = new Map<string, string>();
    if (postIds.length === 0) return map;
    try {
      const rows = await getDb()
        .select({ id: posts.id, oxyUserId: posts.oxyUserId })
        .from(posts)
        .where(
          and(
            inArray(posts.id, postIds),
            eq(posts.status, 'published'),
            eq(posts.visibility, 'public'),
          ),
        );
      for (const row of rows) {
        if (row.oxyUserId) map.set(row.id, row.oxyUserId);
      }
    } catch (error) {
      logger.warn('[ContentAffinity] post-author resolution failed:', error);
      return new Map();
    }
    return map;
  }

  /** Read cached candidates. Returns null on miss or any cache error. */
  private async readCache(key: string): Promise<ContentCandidate[] | null> {
    try {
      const client = getRedisClient();
      if (!client?.isReady) return null;
      const raw = await client.get(key);
      if (!raw) return null;
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as ContentCandidate[]) : null;
    } catch (error) {
      logger.debug('[ContentAffinity] cache read failed:', error);
      return null;
    }
  }

  /** Write candidates to cache. Best-effort; never throws. */
  private async writeCache(key: string, value: ContentCandidate[]): Promise<void> {
    try {
      const client = getRedisClient();
      if (!client?.isReady) return;
      await client.set(key, JSON.stringify(value), { EX: CACHE_TTL_SECONDS });
    } catch (error) {
      logger.debug('[ContentAffinity] cache write failed:', error);
    }
  }
}

export const contentAffinityService = new ContentAffinityService();
export default contentAffinityService;
