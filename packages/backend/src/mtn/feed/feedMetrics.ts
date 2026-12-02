/**
 * Online feed-quality metrics (Phase 7).
 *
 * A single, thin surface over the shared {@link metrics} collector for the feed
 * observability signals that validate the discovery gate and feed composition in
 * production. Centralizing the metric NAMES and LABELS here keeps every emitter
 * (the engine merge, the interaction tracker) consistent and makes the label
 * cardinality auditable in one place:
 *
 *   - `feed_discovery_gated_total{reason,source,shadow}` — a discovery candidate
 *     the gate rejected, labelled by the filter that rejected it, the source lane
 *     it came from, and whether the rejection was measure-only (`shadow`).
 *   - `feed_recommendation_rejected_total{reason,descriptor}` — a recommendation
 *     candidate a quality rule removed. `…_held_total` counts what page variety
 *     held back, and `…_screen_unavailable_total` the screens that failed open.
 *   - `feed_federated_share{descriptor}` — the federated share (0..1) of a feed's
 *     merged candidate pool.
 *   - `feed_impression_total{origin,descriptor}` — a genuine feed impression,
 *     split by federated vs local origin. The denominator for engagement- and
 *     report-per-impression.
 *   - `feed_interaction_signal_total{signal,descriptor}` — the derived view/skip
 *     signal an impression produced.
 *   - `feed_report_total{descriptor,origin}` — a viewer report on a feed post.
 *
 * Every label is LOW-CARDINALITY: `reason`/`source`/`signal`/`origin`/`shadow`
 * are fixed small sets, and free-form descriptors are normalized to their base
 * feed type via {@link baseDescriptor} (so `author|<id>` / `hashtag|<tag>` never
 * explode the label space).
 */

import { isValidFeedDescriptor, type VideoPlaybackInteractionInput } from '@mention/shared-types';
import { metrics } from '../../utils/metrics';

export const FEED_METRICS = {
  discoveryGated: 'feed_discovery_gated_total',
  authorGateNeutral: 'feed_author_gate_neutral_total',
  recommendationRejected: 'feed_recommendation_rejected_total',
  recommendationHeld: 'feed_recommendation_held_total',
  recommendationScreenUnavailable: 'feed_recommendation_screen_unavailable_total',
  requestFailure: 'feed_request_failure_total',
  sourceFailed: 'feed_source_failed_total',
  federatedShare: 'feed_federated_share',
  impression: 'feed_impression_total',
  interactionSignal: 'feed_interaction_signal_total',
  report: 'feed_report_total',
  videoPlayback: 'feed_video_playback_total',
  videoPlayedMs: 'feed_video_played_ms',
  videoWatchedMs: 'feed_video_watched_ms',
} as const;

/** A post's origin for metric labelling: federated when it carries a `federation` subdoc. */
export type PostOrigin = 'federated' | 'local';

/**
 * Normalize a feed descriptor (`for_you`, `author|<id>`, `hashtag|<tag>`, …) to
 * its base feed-type token so metric labels stay bounded. Never throws — an
 * absent/blank descriptor collapses to `'unknown'`.
 */
export function baseDescriptor(descriptor: string | undefined | null): string {
  if (!descriptor || typeof descriptor !== 'string') return 'unknown';
  if (!isValidFeedDescriptor(descriptor)) return 'unknown';
  const token = descriptor.split('|')[0].trim();
  return token.length > 0 ? token : 'unknown';
}

/** The origin label for a post given the presence/absence of its `federation` subdoc. */
export function originForFederation(federation: unknown): PostOrigin {
  return federation != null ? 'federated' : 'local';
}

/** Count a discovery candidate the gate rejected (see {@link FEED_METRICS}). */
export function recordDiscoveryGated(reason: string, source: string, measureOnly: boolean): void {
  metrics.incrementCounter(FEED_METRICS.discoveryGated, 1, {
    reason,
    source,
    shadow: measureOnly ? 'true' : 'false',
  });
}

/**
 * Count a candidate an author-aware gate filter let through because it could not
 * judge it (see {@link FEED_METRICS}).
 *
 * This exists because failing open is INVISIBLE otherwise. A rule that keeps
 * every candidate because Oxy is unreachable, and a rule that keeps every
 * candidate because they all pass, produce the same silence on
 * `feed_discovery_gated_total` — and the first is an outage. Read as a ratio
 * against that counter, this says whether the rule is actually running.
 */
export function recordAuthorGateNeutral(reason: AuthorGateNeutralReason, source: string): void {
  metrics.incrementCounter(FEED_METRICS.authorGateNeutral, 1, { reason, source });
}

/**
 * Why an author-aware gate abstained. `no_map` is the whole batch — the identity
 * service could not be reached at all, so every author-aware rule stands down for
 * that request. Per-author reasons (an id nobody resolved, a degraded placeholder)
 * belong to the filters that read the map and will be added when one does; a union
 * member nothing emits is a metric that reads as permanently zero.
 */
export type AuthorGateNeutralReason = 'no_map';

/** Count a recommendation candidate a quality rule removed. */
export function recordRecommendationRejected(reason: string, descriptor: string): void {
  metrics.incrementCounter(FEED_METRICS.recommendationRejected, 1, {
    reason,
    descriptor: baseDescriptor(descriptor),
  });
}

/** Count a candidate page variety held back: a copy, or over a cap. */
export function recordRecommendationHeld(reason: string, descriptor: string): void {
  metrics.incrementCounter(FEED_METRICS.recommendationHeld, 1, {
    reason,
    descriptor: baseDescriptor(descriptor),
  });
}

/** Count a screen that kept every candidate because its evidence was unreadable. */
export function recordRecommendationScreenUnavailable(reason: string, descriptor: string): void {
  metrics.incrementCounter(FEED_METRICS.recommendationScreenUnavailable, 1, {
    reason,
    descriptor: baseDescriptor(descriptor),
  });
}

/** Record the federated share (0..1) of a feed's merged candidate pool. */
export function recordFederatedShare(descriptor: string, share: number): void {
  metrics.setGauge(FEED_METRICS.federatedShare, share, { descriptor: baseDescriptor(descriptor) });
}

/** Count a genuine feed impression, split by origin. */
export function recordImpression(descriptor: string, origin: PostOrigin): void {
  metrics.incrementCounter(FEED_METRICS.impression, 1, {
    origin,
    descriptor: baseDescriptor(descriptor),
  });
}

/** Count the derived view/skip signal an impression produced. */
export function recordInteractionSignal(signal: string, descriptor: string): void {
  metrics.incrementCounter(FEED_METRICS.interactionSignal, 1, {
    signal,
    descriptor: baseDescriptor(descriptor),
  });
}

/**
 * Aggregate a foreground video exposure. Completion uses 90% of the known media
 * duration. Completion can qualify a short play below the fixed time threshold.
 */
export function recordVideoPlayback({
  surface,
  feedDescriptor,
  playedMs,
  activeMs,
  mediaDurationMs,
  swipedAway,
}: VideoPlaybackInteractionInput): void {
  const durationBand =
    mediaDurationMs === undefined
      ? 'unknown'
      : mediaDurationMs < 15_000
        ? 'under_15s'
        : mediaDurationMs < 60_000
          ? '15_to_59s'
          : '60s_or_more';
  const labels = { surface, descriptor: feedDescriptor, duration_band: durationBand };
  const completed = mediaDurationMs !== undefined && playedMs >= mediaDurationMs * 0.9;
  const outcomes = ['exposure'];
  if (activeMs >= 3000 || completed) outcomes.push('qualified_play');
  if (swipedAway && activeMs < 2000 && !completed) outcomes.push('early_abandon');
  if (completed) outcomes.push('completion');

  for (const outcome of outcomes) {
    metrics.incrementCounter(FEED_METRICS.videoPlayback, 1, { ...labels, outcome });
  }
  metrics.observeValue(FEED_METRICS.videoPlayedMs, playedMs, labels);
  metrics.observeValue(FEED_METRICS.videoWatchedMs, activeMs, labels);
}

/** Count a viewer report on a feed post, split by origin. */
export function recordReport(descriptor: string, origin: PostOrigin): void {
  metrics.incrementCounter(FEED_METRICS.report, 1, {
    descriptor: baseDescriptor(descriptor),
    origin,
  });
}

/**
 * Count a feed request that failed. `status` and `code` come from the typed
 * `ApiError` the controller answered (or 500 / `INTERNAL_ERROR` for anything
 * else), so both are closed sets. Without this a 503 storm and an outage-free
 * day look the same on every dashboard: `/feed/mtn` is one route.
 */
export function recordFeedFailure(descriptor: string, status: number, code: string): void {
  metrics.incrementCounter(FEED_METRICS.requestFailure, 1, {
    descriptor: baseDescriptor(descriptor),
    status,
    code,
  });
}

/** Count a candidate source that rejected while a page was built (`source` is a registered module id). */
export function recordFeedSourceFailed(descriptor: string, source: string): void {
  metrics.incrementCounter(FEED_METRICS.sourceFailed, 1, {
    descriptor: baseDescriptor(descriptor),
    source,
  });
}
