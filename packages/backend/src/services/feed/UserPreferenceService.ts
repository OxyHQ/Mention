import { eq } from 'drizzle-orm';
import { posts } from '../../db/schema/posts';
import { CHRONO_DESC, findPostRecords, loadPostRecords } from '../../db/posts/postRepository';
import { getDb } from '../../db/postgres';
import { bookmarks as bookmarksTable, likes as likesTable } from '../../db/schema/engagement';
import type { UserBehaviorRecord } from '../../db/userProfile/userBehaviorRecord';
import { loadUserBehavior, updateUserBehavior } from '../../db/userProfile/userBehaviorRepository';
import { MtnConfig, isVideoSurface } from '@mention/shared-types';
import { logger } from '../../utils/logger';
import { carriesExcludedUserTopic, isExcludedUserTopic } from '../topics/excludedUserTopics';
import { recordSeenTopics } from './viewerRecentTopics';

/**
 * Optional originating-surface context for an interaction. `surface` is the
 * feed-descriptor string the engagement happened on (e.g. `videos`, `for_you`,
 * `author|<id>`, `hashtag|<tag>`). Used for SURFACE-AWARE attribution; absent →
 * normal full attribution (backward compatible).
 */
export interface InteractionContext {
  /** Visible time measured for this impression only. */
  dwellMs?: number;
  surface?: string;
}

/** What a viewer did to a post, as preference learning weighs it. */
export type InteractionType =
  'like' | 'boost' | 'comment' | 'save' | 'share' | 'view' | 'skip' | 'hide' | 'mute' | 'block';

/** One entry of {@link UserPreferenceService.recordInteractions}. */
export interface InteractionEntry {
  postId: string;
  type: InteractionType;
  context?: InteractionContext;
}

/**
 * The (lean) post fields {@link UserPreferenceService.recordInteraction} reads
 * when attributing an interaction. A structural subset of the post record so
 * a narrow query result is assignable without coupling to the full record
 * type. `postClassification` is kept loosely typed to match
 * {@link UserPreferenceService['getCanonicalTopics']}'s tolerant reader.
 */
interface InteractionPost {
  oxyUserId?: string | null;
  type?: string;
  language?: string;
  hashtags?: string[];
  postClassification?: { topicRefs?: unknown; topics?: unknown; region?: unknown };
}

/**
 * Extract the originating feed surface from a write-request body for
 * SURFACE-AWARE attribution. The frontend sends it as `source` (preferred) or
 * `feedContext`; either is the feed-descriptor string (e.g. `videos`, `for_you`,
 * `author|<id>`). Returns `undefined` when absent/blank so attribution falls
 * back to the normal full-weight path. Accepts an arbitrary body object so any
 * controller can call it without importing a request type.
 */
export function readInteractionSurface(
  body: { source?: unknown; feedContext?: unknown } | undefined | null,
): string | undefined {
  const raw =
    typeof body?.source === 'string'
      ? body.source
      : typeof body?.feedContext === 'string'
        ? body.feedContext
        : undefined;
  const trimmed = raw?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

/**
 * UserPreferenceService - Learns user preferences from behavior
 * Similar to how Twitter/Facebook infers user interests
 *
 * Updates user behavior model based on:
 * - Likes, boosts, comments, saves
 * - Time spent viewing posts
 * - Post types interacted with
 * - Topics/hashtags engaged with
 * - Authors interacted with
 */
/**
 * How many recorded activity hours `userBehavior.activeHours` keeps — one week
 * of hourly stamps. The window is what makes the set forget: an hour the reader
 * has stopped visiting falls out of it.
 */
const ACTIVE_HOURS_WINDOW = 168;

/**
 * The interactions the author relationship weight counts. Only these create a
 * `preferredAuthors` entry: a view of a stranger is exposure, and an entry for it
 * sat at weight 0 while reading as an author the viewer had chosen.
 */
const RELATIONSHIP_INTERACTIONS: ReadonlySet<string> = new Set([
  'like',
  'boost',
  'comment',
  'save',
  'share',
]);

export class UserPreferenceService {
  // The accumulators (preferredAuthors weight/decay, top-N sort+slice, recency
  // factors, multiplicative skip-decay) are stateful and order-dependent, so the
  // write is a read-modify-write. Feed-impression telemetry fires many concurrent
  // interactions per user, so two writers for one viewer collide routinely.
  // `updateUserBehavior` serializes them on a row lock held for the whole
  // transaction — the loser blocks, then applies its mutation on top of the
  // winner's committed state, so no optimistic-concurrency retry loop is needed.

  // Learning weights (how much each interaction affects preferences)
  private readonly LEARNING_WEIGHTS = {
    like: 1.0,
    boost: 2.0,
    comment: 2.5,
    save: 1.5,
    share: 1.8,
    view: 0.2,
    skip: -0.5,
    hide: -2.0,
    mute: -3.0,
    block: -5.0,
  };

  /**
   * Update user behavior based on interaction.
   *
   * SURFACE-AWARE: when `context.surface` indicates a video-first feed (reels),
   * AUTHOR affinity is dampened and CONTENT (post-type + topic) affinity is
   * slightly amplified — a reels like means "I like this video content", not
   * "follow this author". Omitting `context` preserves full attribution.
   *
   * @param userId - Oxy user ID (from req.user?.id)
   * @param postId - Post ID
   * @param interactionType - Type of interaction
   * @param context - Optional originating-surface context (feed descriptor)
   */
  async recordInteraction(
    userId: string, // Oxy user ID
    postId: string,
    interactionType: InteractionType,
    context?: InteractionContext,
  ): Promise<void> {
    await this.recordInteractions(userId, [{ postId, type: interactionType, context }]);
  }

  /**
   * Record several interactions of one viewer at once — a feed's impression
   * batch, or a sweep replaying a viewer's likes. In order, exactly as that many
   * {@link recordInteraction} calls would apply them, but with ONE read of the
   * posts and ONE locked read-modify-write of the behaviour row: a batch of N
   * used to load N full post records and take the viewer's row lock N times, each
   * waiting behind the last (52.8 statements per `POST /feed/mtn/interactions`,
   * 2026-10-19).
   *
   * An entry whose post no longer exists is skipped, as it always was.
   */
  async recordInteractions(userId: string, entries: readonly InteractionEntry[]): Promise<void> {
    if (entries.length === 0) return;
    try {
      const records = await loadPostRecords([...new Set(entries.map((entry) => entry.postId))]);
      const byId = new Map(records.map((record) => [record.id, record]));
      const applicable = entries.flatMap((entry) => {
        const post = byId.get(entry.postId);
        return post ? [{ ...entry, post }] : [];
      });
      if (applicable.length < entries.length) {
        logger.warn('[UserPreference] post not found; skipping interaction', {
          skipped: entries.length - applicable.length,
        });
      }
      if (applicable.length === 0) return;

      // Feed the viewer's RECENT-TOPIC set (powers the opt-in `noveltyBoost`
      // ranking signal). Positive signals only — a genuine view / like / etc.
      // means the viewer was exposed to these topics. Best-effort and
      // fire-and-forget (the helper never rejects), so it never blocks or fails
      // interaction recording.
      const seenTopics = applicable.flatMap(({ post, type }) =>
        (this.LEARNING_WEIGHTS[type] || 0) > 0 && !this.carriesExcludedTopic(post)
          ? [
              ...this.getCanonicalTopics(post)
                .map((t) => (typeof t.name === 'string' ? t.name : ''))
                .filter((name) => name.length > 0),
              ...(Array.isArray(post.hashtags) ? post.hashtags : []),
            ]
          : [],
      );
      if (seenTopics.length > 0) {
        void recordSeenTopics(userId, seenTopics);
      }

      // One read-modify-write for the whole batch, serialized against every
      // other writer for this viewer by the row lock `updateUserBehavior` takes —
      // see the class comment for why there is no retry loop around it.
      await updateUserBehavior(
        userId,
        (userBehavior) => {
          for (const { post, type, context } of applicable) {
            this.applyInteraction(userBehavior, post, type, context);
          }
        },
        { createIfMissing: true },
      );
      logger.debug('[UserPreference] saved user behavior', { interactions: applicable.length });
    } catch (error) {
      logger.error('[UserPreference] error recording interaction', error);
      // Re-throw to see full error stack
      throw error;
    }
  }

  /**
   * One interaction's full accumulator mutation, applied in place while
   * {@link recordInteractions} holds the row lock. Synchronous and free of I/O:
   * everything it needs that does not depend on the stored state is computed
   * from its arguments, so the lock is never held across a round trip.
   */
  private applyInteraction(
    userBehavior: UserBehaviorRecord,
    post: InteractionPost,
    interactionType: InteractionType,
    context?: InteractionContext,
  ): void {
    const base = this.LEARNING_WEIGHTS[interactionType] || 0;
    // A glance just above the skip threshold is weak evidence. Four seconds
    // earns the usual view weight, eight seconds saturates at two views.
    // Even an inflated sample remains weaker than a like, save or share.
    const dwell = context?.dwellMs;
    const weight =
      interactionType === 'view' && dwell !== undefined && Number.isFinite(dwell)
        ? base * Math.min(2, Math.max(0, dwell) / (2 * MtnConfig.preferences.dwellSkipThresholdMs))
        : base;
    // A negative weight is a NEGATIVE signal (e.g. `skip`): it must not be
    // allowed to look like positive engagement. Positive-only accumulators
    // (author interaction count, post-type preference, active hours) are
    // skipped for negative signals; the negative effect is applied explicitly.
    const isPositiveSignal = weight > 0;

    // SURFACE-AWARE attribution split. On a video-first surface (reels), an
    // engagement is about the CONTENT, not the author: dampen author affinity,
    // (slightly) amplify content (post-type/topic) affinity. Off video surfaces
    // both factors are 1.0 → identical to the prior behavior.
    const ctx = MtnConfig.preferences.engagementContext;
    const fromVideoSurface = isVideoSurface(context?.surface);
    // Author affinity is DAMPENED on video surfaces; this factor scales the
    // normalized relationship weight (see updateAuthorPreference) rather than
    // the raw input weight, because the relationship weight is derived from the
    // per-type interaction COUNTS, not from the input weight — scaling the input
    // alone would have no effect on the stored author weight.
    const authorAffinityFactor = fromVideoSurface ? ctx.videoSurfaceAuthorAffinityFactor : 1;
    const contentWeight = weight * (fromVideoSurface ? ctx.videoSurfaceContentBoost : 1);

    // Update author preference (positive signals strengthen the relationship).
    // Dampened on video surfaces so reels likes barely move "follow this author".
    if (post.oxyUserId && isPositiveSignal) {
      this.updateAuthorPreference(
        userBehavior,
        post.oxyUserId,
        interactionType,
        weight,
        authorAffinityFactor,
      );
    }

    // Count each subject once. A classified tag often appears again as a
    // hashtag. Prefer the canonical name, relevance and registry id. A post
    // under an excluded topic teaches nothing about the viewer, whichever of its
    // labels is looked at.
    if (isPositiveSignal && !this.carriesExcludedTopic(post)) {
      const covered = new Set<string>();
      for (const topic of this.getCanonicalTopics(post)) {
        if (typeof topic.name !== 'string') continue;
        const name = topic.name.trim().toLowerCase().replace(/^#/, '');
        if (!name || covered.has(name)) continue;
        covered.add(name);
        const relevance = typeof topic.relevance === 'number' ? topic.relevance / 10 : 1;
        this.updateTopicPreference(userBehavior, name, contentWeight * relevance, topic.topicId);
      }
      for (const hashtag of post.hashtags ?? []) {
        const name = hashtag.trim().toLowerCase().replace(/^#/, '');
        if (!name || covered.has(name)) continue;
        covered.add(name);
        this.updateTopicPreference(userBehavior, name, contentWeight);
      }
    }

    // Update post type preference (positive signals only — a skipped post type
    // should not be promoted just because it was scrolled past). Uses the
    // content weight so a reels like reinforces "I like video content".
    if (isPositiveSignal) {
      const postType = (
        post.type || 'text'
      ).toLowerCase() as keyof typeof userBehavior.preferredPostTypes;
      if (postType in userBehavior.preferredPostTypes) {
        userBehavior.preferredPostTypes[postType] =
          (userBehavior.preferredPostTypes[postType] || 0) + contentWeight;
      }
    }

    // Record active hour for any engagement (including a genuine view) — it
    // reflects WHEN the user is on the app, independent of sentiment. A pure
    // skip still means the user was active, so we record it too.
    //
    // A ROLLING LOG of the last 168 recorded hours, which is what the cap was
    // always written for and what `timeOfDay` needs to mean anything. It was a
    // deduplicated SET: `includes` refused a repeat, so the array held at most
    // the 24 distinct hours-of-day and the 168 cap could never fire. That set
    // only ever grew. A reader who was once awake at 03:00 kept 03:00 forever,
    // and any reader who used the app across a full day eventually held all 24
    // — at which point `timeOfDay` returned its 1.2 boost for EVERY post and
    // stopped discriminating, silently and permanently. The same
    // append-only-with-an-inert-cap shape as the learned language set removed
    // earlier.
    //
    // Keeping the repeats is also what makes the signal weigh frequency: an
    // hour the reader is on the app daily appears many times in the window, an
    // hour they visited once appears once and falls out of it.
    userBehavior.activeHours.push(new Date().getHours());
    if (userBehavior.activeHours.length > ACTIVE_HOURS_WINDOW) {
      userBehavior.activeHours = userBehavior.activeHours.slice(-ACTIVE_HOURS_WINDOW);
    }

    // Update REGION affinity (positive signals only — a skip must not increase
    // interest in a region). Region is a CONTENT-origin signal, so it uses the
    // content weight (amplified on video surfaces) like topics/post-type. It is
    // best-effort and frequently absent — `postClassification.region` is itself
    // derived only from a federated instance domain or author locale, never from
    // post text — so this no-ops for most native posts. When present, the
    // dominant region accrues a stable count (read via `getTopRegion`).
    if (isPositiveSignal) {
      const region = post.postClassification?.region;
      if (typeof region === 'string' && region.length > 0) {
        this.updateRegionPreference(userBehavior, region, contentWeight);
      }
    }

    // Handle hard negative signals (hide/mute/block) — author/topic suppression.
    if (interactionType === 'hide' || interactionType === 'mute' || interactionType === 'block') {
      this.handleNegativeSignal(userBehavior, post, interactionType);
    }

    // Handle the soft negative signal (skip): the viewer scrolled past quickly.
    // This is NOT a suppression — it only nudges down existing preference
    // weights (author, matching topics, and post type) so repeatedly-skipped
    // signals gradually lose their boost. It never creates entries or hides anything.
    if (interactionType === 'skip') {
      const skipMagnitude = Math.abs(weight);
      if (post.oxyUserId) {
        this.decayAuthorPreference(userBehavior, post.oxyUserId, skipMagnitude);
      }
      this.decayTopicAndTypePreferences(userBehavior, post, skipMagnitude);
    }

    userBehavior.lastUpdated = new Date();
  }

  /**
   * Update author relationship strength
   * Note: This is synchronous as it only modifies objects in memory
   */
  private updateAuthorPreference(
    userBehavior: UserBehaviorRecord,
    authorId: string,
    interactionType: string,
    weight: number,
    // SURFACE-AWARE dampener applied to the FINAL normalized relationship weight.
    // 1 = no dampening (default / non-video surface); <1 = a video-surface
    // engagement contributes proportionally less toward "follow this author".
    authorAffinityFactor: number = 1,
  ): void {
    let authorPref = userBehavior.preferredAuthors.find((a) => a.authorId === authorId);

    if (!authorPref) {
      if (!RELATIONSHIP_INTERACTIONS.has(interactionType)) return;
      authorPref = {
        authorId,
        interactionCount: 0,
        lastInteractionAt: new Date(),
        interactionTypes: {
          likes: 0,
          boosts: 0,
          comments: 0,
          saves: 0,
          shares: 0,
        },
        weight: 0,
      };
      userBehavior.preferredAuthors.push(authorPref);
    }

    // Update interaction count
    authorPref.interactionCount += Math.abs(weight);
    authorPref.lastInteractionAt = new Date();

    // Update specific interaction type
    if (interactionType === 'like') {
      authorPref.interactionTypes.likes += 1;
    }
    if (interactionType === 'boost') {
      authorPref.interactionTypes.boosts += 1;
    }
    if (interactionType === 'comment') {
      authorPref.interactionTypes.comments += 1;
    }
    if (interactionType === 'save') {
      authorPref.interactionTypes.saves += 1;
    }
    if (interactionType === 'share') {
      authorPref.interactionTypes.shares += 1;
    }

    // Calculate relationship weight (0-1 scale)
    // Based on interaction count and recency
    const totalInteractions =
      authorPref.interactionTypes.likes +
      authorPref.interactionTypes.boosts * 2 +
      authorPref.interactionTypes.comments * 2 +
      authorPref.interactionTypes.saves * 1.5 +
      authorPref.interactionTypes.shares * 2;

    const daysSinceLastInteraction =
      (Date.now() - authorPref.lastInteractionAt.getTime()) / (1000 * 60 * 60 * 24);

    // Weight decays over time, but is normalized to 0-1. The surface-aware
    // dampener (authorAffinityFactor) scales it DOWN for video-surface
    // engagements so a reels like barely moves "follow this author".
    const recencyFactor = Math.max(0, 1 - daysSinceLastInteraction / 30); // Decay over 30 days
    authorPref.weight = Math.min(
      1,
      (totalInteractions / 100) * recencyFactor * authorAffinityFactor,
    );

    // Keep only top 100 authors by weight
    userBehavior.preferredAuthors.sort((a, b) => b.weight - a.weight);
    if (userBehavior.preferredAuthors.length > 100) {
      userBehavior.preferredAuthors = userBehavior.preferredAuthors.slice(0, 100);
    }
  }

  /**
   * Soft-negative author signal: nudge down an EXISTING author preference weight
   * (e.g. on a `skip`). Does nothing if the viewer has no preference entry for
   * the author — a skip should never create or hide an author, only erode an
   * accumulated boost so a repeatedly-skipped author drifts back toward neutral.
   * Note: synchronous — only modifies in-memory objects.
   */
  private decayAuthorPreference(
    userBehavior: UserBehaviorRecord,
    authorId: string,
    magnitude: number,
  ): void {
    const authorPref = userBehavior.preferredAuthors.find((a) => a.authorId === authorId);
    if (!authorPref) {
      return; // No existing relationship — nothing to erode.
    }

    // Reduce the weight proportionally to the skip magnitude, clamped to >= 0.
    // 0.1 keeps a single skip gentle; sustained skipping compounds toward 0.
    const decayFactor = Math.max(0, 1 - magnitude * 0.1);
    authorPref.weight = Math.max(0, authorPref.weight * decayFactor);
    authorPref.lastInteractionAt = new Date();
  }

  /**
   * Soft-negative topic & post-type signal: gently erode EXISTING matching
   * `preferredTopics` and `preferredPostTypes` on a `skip` so stale interests
   * fade when the viewer consistently scrolls past them. Never creates entries.
   */
  private decayTopicAndTypePreferences(
    userBehavior: UserBehaviorRecord,
    post: InteractionPost,
    magnitude: number,
  ): void {
    const topicNames = new Set<string>();
    for (const hashtag of post.hashtags ?? []) {
      const normalized =
        typeof hashtag === 'string' ? hashtag.trim().toLowerCase().replace(/^#/, '') : '';
      if (normalized) topicNames.add(normalized);
    }
    for (const topic of this.getCanonicalTopics(post)) {
      const normalized = typeof topic.name === 'string' ? topic.name.trim().toLowerCase() : '';
      if (normalized) topicNames.add(normalized);
    }

    if (topicNames.size > 0 && userBehavior.preferredTopics.length > 0) {
      const topicDecayFactor = Math.max(0, 1 - magnitude * 0.05);
      let changed = false;
      for (const topicPref of userBehavior.preferredTopics) {
        const key = topicPref.topic.trim().toLowerCase().replace(/^#/, '');
        if (!topicNames.has(key)) continue;
        topicPref.weight = Math.max(0, topicPref.weight * topicDecayFactor);
        topicPref.interactionCount = Math.max(0, topicPref.interactionCount * topicDecayFactor);
        changed = true;
      }
      if (changed) {
        userBehavior.preferredTopics.sort((a, b) => b.weight - a.weight);
      }
    }

    const postType = (
      post.type || 'text'
    ).toLowerCase() as keyof typeof userBehavior.preferredPostTypes;
    if (
      postType in userBehavior.preferredPostTypes &&
      typeof userBehavior.preferredPostTypes[postType] === 'number' &&
      userBehavior.preferredPostTypes[postType] > 0
    ) {
      userBehavior.preferredPostTypes[postType] = Math.max(
        0,
        userBehavior.preferredPostTypes[postType] * Math.max(0, 1 - magnitude * 0.04),
      );
    }
  }

  /**
   * Whether the post is under an excluded topic (see `excludedUserTopics`): any
   * of its classified topics or hashtags resolves to one.
   */
  private carriesExcludedTopic(post: InteractionPost): boolean {
    return carriesExcludedUserTopic([
      ...this.getCanonicalTopics(post).map((topic) => topic.name),
      ...(post.hashtags ?? []),
    ]);
  }

  /**
   * The canonical classified topics for a post, PREFERRING the registry-linked
   * `postClassification.topicRefs` and FALLING BACK to the slug-only
   * `postClassification.topics` (each slug normalized to `{ name }`). Returns `[]`
   * when neither exists so a topic-less post contributes no topic preference. Each
   * entry exposes `name`; only `topicRefs` carries the optional `topicId` and
   * `relevance` (the slug list is name-only, so it learns preferences by name).
   */
  private getCanonicalTopics(post: {
    postClassification?: { topicRefs?: unknown; topics?: unknown };
  }): Array<{ name?: unknown; topicId?: string; relevance?: number }> {
    const refs = post.postClassification?.topicRefs;
    if (Array.isArray(refs) && refs.length > 0) {
      return refs;
    }
    const topics = post.postClassification?.topics;
    if (Array.isArray(topics) && topics.length > 0) {
      return topics.map((name: unknown) => ({ name }));
    }
    return [];
  }

  /**
   * Update topic preference
   * Note: This is synchronous as it only modifies objects in memory
   */
  private updateTopicPreference(
    userBehavior: UserBehaviorRecord,
    topic: string,
    weight: number,
    topicId?: string,
  ): void {
    if (isExcludedUserTopic(topic)) return;
    let topicPref = userBehavior.preferredTopics.find((t) => t.topic === topic);

    if (!topicPref) {
      topicPref = {
        topic,
        interactionCount: 0,
        lastInteractionAt: new Date(),
        weight: 0,
        ...(topicId ? { topicId } : {}),
      };
      userBehavior.preferredTopics.push(topicPref);
    } else if (topicId && !topicPref.topicId) {
      // Backfill topicId on existing preference entries
      topicPref.topicId = topicId;
    }

    topicPref.interactionCount += Math.abs(weight);
    topicPref.lastInteractionAt = new Date();

    // Calculate topic weight
    const daysSinceLastInteraction =
      (Date.now() - topicPref.lastInteractionAt.getTime()) / (1000 * 60 * 60 * 24);
    const recencyFactor = Math.max(0, 1 - daysSinceLastInteraction / 30);
    topicPref.weight = Math.min(1, (topicPref.interactionCount / 50) * recencyFactor);

    // Keep only top 200 topics
    userBehavior.preferredTopics.sort((a, b) => b.weight - a.weight);
    if (userBehavior.preferredTopics.length > 200) {
      userBehavior.preferredTopics = userBehavior.preferredTopics.slice(0, 200);
    }
  }

  /**
   * Accumulate REGION affinity as a counted multiset entry. Unlike author/topic
   * preferences this is a simple recency-stamped count (no normalized 0–1
   * weight): the consumer only needs the DOMINANT region, and a raw count picks
   * a stable winner without thrashing on every engagement. Sorted by count so
   * `getTopRegion` reads index 0; kept bounded so a viewer who roams many
   * instances can't grow the array unboundedly.
   * Note: synchronous — only modifies in-memory objects.
   */
  private updateRegionPreference(
    userBehavior: UserBehaviorRecord,
    region: string,
    weight: number,
  ): void {
    let regionPref = userBehavior.preferredRegions.find((r) => r.region === region);

    if (!regionPref) {
      regionPref = { region, count: 0, lastInteractionAt: new Date() };
      userBehavior.preferredRegions.push(regionPref);
    }

    regionPref.count += Math.abs(weight);
    regionPref.lastInteractionAt = new Date();

    // Most-engaged region first; bound the list (regions are a small, coarse
    // space — this cap is just a safety ceiling, not an expected trim point).
    userBehavior.preferredRegions.sort((a, b) => b.count - a.count);
    if (userBehavior.preferredRegions.length > MtnConfig.preferences.maxPreferredRegions) {
      userBehavior.preferredRegions = userBehavior.preferredRegions.slice(
        0,
        MtnConfig.preferences.maxPreferredRegions,
      );
    }
  }

  /**
   * The viewer's DOMINANT learned region (the highest-count `preferredRegions`
   * entry), or `undefined` when the viewer has learned none. Best-effort and
   * often `undefined` because post region is itself sparse — callers must treat
   * a missing region as a no-op (never error, never empty a feed). Accepts the
   * lean behavior shape used across the feed pipeline.
   */
  getTopRegion(
    userBehavior:
      | { preferredRegions?: Array<{ region?: string; count?: number }> }
      | null
      | undefined,
  ): string | undefined {
    const regions = userBehavior?.preferredRegions;
    if (!Array.isArray(regions) || regions.length === 0) return undefined;
    let top: { region?: string; count?: number } | undefined;
    for (const entry of regions) {
      if (typeof entry?.region !== 'string' || entry.region.length === 0) continue;
      if (!top || (entry.count ?? 0) > (top.count ?? 0)) top = entry;
    }
    return top?.region;
  }

  /**
   * Handle negative signals (hide, mute, block)
   * Note: This is synchronous as it only modifies objects in memory
   */
  private handleNegativeSignal(
    userBehavior: UserBehaviorRecord,
    post: InteractionPost,
    interactionType: string,
  ): void {
    const authorId = post.oxyUserId ?? '';

    if (interactionType === 'hide') {
      if (!userBehavior.hiddenAuthors.includes(authorId)) {
        userBehavior.hiddenAuthors.push(authorId);
      }
    }

    if (interactionType === 'mute') {
      if (!userBehavior.mutedAuthors.includes(authorId)) {
        userBehavior.mutedAuthors.push(authorId);
      }
    }

    if (interactionType === 'block') {
      if (!userBehavior.blockedAuthors.includes(authorId)) {
        userBehavior.blockedAuthors.push(authorId);
      }
    }

    // Remove from preferred authors if present. The repository turns this into a
    // DELETE of exactly that author's row — the surviving preferences keep their
    // own rows rather than being re-inserted around it.
    userBehavior.preferredAuthors = userBehavior.preferredAuthors.filter(
      (a) => a.authorId !== authorId,
    );

    // Handle hidden topics
    if (
      interactionType === 'hide' &&
      post.hashtags &&
      post.hashtags.length > 0 &&
      !this.carriesExcludedTopic(post)
    ) {
      for (const tag of post.hashtags) {
        if (!userBehavior.hiddenTopics.includes(tag.toLowerCase())) {
          userBehavior.hiddenTopics.push(tag.toLowerCase());
        }
      }
    }
  }

  /**
   * Batch update user preferences from historical data
   * Useful for initial setup or periodic recalculation
   */
  async batchUpdatePreferences(userId: string): Promise<void> {
    try {
      // A viewer with no learned behaviour has nothing to REBUILD — the replays
      // below would create one from scratch, which is `recordInteraction`'s job
      // and not this sweep's.
      if (!(await loadUserBehavior(userId))) {
        return;
      }

      // Postgres `likes` and `bookmarks`, where the engagement command service
      // writes.
      const likeRows = await getDb()
        .select({ postId: likesTable.postId })
        .from(likesTable)
        .where(eq(likesTable.userId, userId));
      await this.recordInteractions(
        userId,
        likeRows.map((like) => ({ postId: like.postId, type: 'like' as const })),
      );

      const bookmarkRows = await getDb()
        .select({ postId: bookmarksTable.postId })
        .from(bookmarksTable)
        .where(eq(bookmarksTable.userId, userId));
      await this.recordInteractions(
        userId,
        bookmarkRows.map((bookmark) => ({ postId: bookmark.postId, type: 'save' as const })),
      );

      // Get all user's posts (to infer preferences)
      const userPosts = await findPostRecords(eq(posts.oxyUserId, userId), {
        orderBy: CHRONO_DESC,
      });
      // PERSISTED — the whole point of the sweep is the rebuild. Runs last so it reads the state the replays
      // just committed rather than a snapshot taken before them.
      await updateUserBehavior(userId, (userBehavior) => {
        for (const post of userPosts) {
          if (this.carriesExcludedTopic(post)) continue;
          // User creating posts with certain hashtags = interest
          for (const hashtag of post.hashtags) {
            this.updateTopicPreference(
              userBehavior,
              hashtag.toLowerCase(),
              0.5, // Lower weight for creation vs interaction
            );
          }
        }
      });
    } catch (error) {
      logger.error('[UserPreference] error batch updating preferences', error);
    }
  }

  /**
   * Get user behavior data. `null` when the viewer has none yet.
   */
  async getUserBehavior(userId: string): Promise<UserBehaviorRecord | null> {
    return await loadUserBehavior(userId);
  }

  /**
   * Track time spent viewing post (for engagement metrics)
   */
  async recordViewTime(userId: string, postId: string, viewTimeSeconds: number): Promise<void> {
    try {
      // Update average engagement time (exponential moving average). A viewer
      // with no behaviour row is left alone — including the skip below — which
      // is the intended behaviour for a viewer with no history.
      const alpha = 0.1; // Learning rate
      const updated = await updateUserBehavior(userId, (userBehavior) => {
        userBehavior.averageEngagementTime =
          userBehavior.averageEngagementTime * (1 - alpha) + viewTimeSeconds * alpha;
      });
      if (!updated) {
        return;
      }

      // If view time is very short, it's likely a skip. Recorded AFTER the
      // average lands: it takes the same row lock, so the average is never
      // written back over state the skip had already superseded.
      if (viewTimeSeconds < 2) {
        await this.recordInteraction(userId, postId, 'skip');
      }
    } catch (error) {
      logger.error('[UserPreference] error recording view time', error);
    }
  }
}

export const userPreferenceService = new UserPreferenceService();
