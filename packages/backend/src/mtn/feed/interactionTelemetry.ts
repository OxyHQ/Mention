/**
 * Post-interaction TELEMETRY — validation for `POST /feed/mtn/interactions`.
 *
 * The route takes a BATCH. A feed reports many rows in one pass (a screenful
 * crossing the dwell gate together, or a teardown flush), and the previous
 * one-request-per-row contract meant a fast scroll fired 15–20 requests per
 * second — straight into `feedIPRateLimiter` (10/s per IP), which rejected the
 * overflow and lost the signal.
 *
 * Everything here is pure and synchronous, and lives outside the controller so
 * it can be unit-tested without importing the Express app — same reason as
 * `interstitials/interstitialTelemetry.ts`.
 */

import {
  FEED_INTERACTION_BATCH_LIMIT,
  MAX_VIDEO_PLAYBACK_MS,
  isRecord,
} from '@mention/shared-types';
import type {
  VideoPlaybackInteractionInput,
  FeedInteractionEventName,
  FeedInteractionInput,
  RankedFeedInteractionInput,
} from '@mention/shared-types';

/**
 * Runtime mirror of the `FeedInteractionEventName` union. Typed as a TOTAL
 * `Record` of the union so adding a member upstream fails the build here rather
 * than silently 400-ing a valid new event.
 */
const INTERACTION_EVENTS: Record<FeedInteractionEventName, true> = {
  impression: true,
  click: true,
  like: true,
  reply: true,
  boost: true,
  repost: true,
  save: true,
  report: true,
};

function isInteractionEventName(value: unknown): value is FeedInteractionEventName {
  return typeof value === 'string' && Object.hasOwn(INTERACTION_EVENTS, value);
}

function isPlaybackTime(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 0 &&
    value <= MAX_VIDEO_PLAYBACK_MS
  );
}

/** A playback's post is a local post id (a uuid); anything longer is not one. */
const MAX_PLAYBACK_POST_URI_LENGTH = 128;

function parseVideoPlayback(
  feedDescriptor: string,
  value: Record<string, unknown>,
): VideoPlaybackInteractionInput | string {
  const { surface, playedMs, activeMs, mediaDurationMs, swipedAway, postUri } = value;
  if (
    (surface !== 'clips' && surface !== 'watch') ||
    (feedDescriptor !== 'videos' && !(surface === 'clips' && feedDescriptor === 'following'))
  ) {
    return 'Invalid surface or feedDescriptor for video playback';
  }
  if (
    !isPlaybackTime(playedMs) ||
    !isPlaybackTime(activeMs) ||
    typeof swipedAway !== 'boolean' ||
    (surface === 'watch' && swipedAway) ||
    (mediaDurationMs !== undefined &&
      (!isPlaybackTime(mediaDurationMs) || mediaDurationMs === 0 || playedMs > mediaDurationMs))
  ) {
    return 'Invalid video playback summary';
  }
  if (
    postUri !== undefined &&
    (typeof postUri !== 'string' ||
      postUri.trim().length === 0 ||
      postUri.length > MAX_PLAYBACK_POST_URI_LENGTH)
  ) {
    return 'Invalid postUri for video playback';
  }
  return {
    event: 'video_playback',
    surface,
    feedDescriptor,
    ...(postUri !== undefined ? { postUri } : {}),
    playedMs,
    activeMs,
    mediaDurationMs,
    swipedAway,
  };
}

export type ParsedFeedInteractionBatch =
  | { ok: true; interactions: FeedInteractionInput[] }
  | { ok: false; error: string };

/**
 * Validate one entry of the batch. The body is attacker-controlled, so nothing
 * is coerced and nothing is trusted:
 *
 *  - `feedDescriptor` must be a non-empty string. A ranking interaction also
 *    needs a `postUri`, which the tracker resolves before ranking side effects.
 *  - `event` must identify a ranking interaction or a valid video playback summary.
 *  - `durationMs` is optional and, when present, must be a finite non-negative
 *    number. It is clamped again server-side before it reaches the dwell
 *    average, so this only rejects values that are not numbers at all.
 */
function parseInteraction(value: unknown): FeedInteractionInput | string {
  if (!isRecord(value)) {
    return 'Each interaction must be an object';
  }

  const { feedDescriptor, postUri, event, durationMs } = value;

  if (typeof feedDescriptor !== 'string' || feedDescriptor.trim().length === 0) {
    return 'Invalid or missing feedDescriptor';
  }

  if (event === 'video_playback') {
    return parseVideoPlayback(feedDescriptor, value);
  }
  if (typeof postUri !== 'string' || postUri.trim().length === 0) {
    return 'Invalid or missing postUri';
  }
  if (!isInteractionEventName(event)) {
    return 'Invalid or missing event';
  }

  if (
    durationMs !== undefined &&
    (typeof durationMs !== 'number' || !Number.isFinite(durationMs) || durationMs < 0)
  ) {
    return 'Invalid durationMs';
  }

  const interaction: RankedFeedInteractionInput = { feedDescriptor, postUri, event };
  if (typeof durationMs === 'number') {
    interaction.durationMs = durationMs;
  }
  return interaction;
}

/**
 * Validate a client-sent interaction batch.
 *
 * The batch is all-or-nothing: one malformed entry fails the whole request
 * rather than being dropped silently, so a client emitting a bad shape finds out
 * instead of quietly losing ranking signal. An empty batch is a client bug (it
 * should not have sent a request at all) and is rejected for the same reason.
 */
export function parseFeedInteractionBatch(body: unknown): ParsedFeedInteractionBatch {
  if (!isRecord(body)) {
    return { ok: false, error: 'Body must be an object' };
  }

  const { interactions } = body;
  if (!Array.isArray(interactions)) {
    return { ok: false, error: 'Missing interactions array' };
  }

  if (interactions.length === 0) {
    return { ok: false, error: 'interactions must not be empty' };
  }

  if (interactions.length > FEED_INTERACTION_BATCH_LIMIT) {
    return {
      ok: false,
      error: `interactions exceeds the ${FEED_INTERACTION_BATCH_LIMIT} per-request limit`,
    };
  }

  const parsed: FeedInteractionInput[] = [];
  for (const entry of interactions) {
    const result = parseInteraction(entry);
    if (typeof result === 'string') {
      return { ok: false, error: result };
    }
    parsed.push(result);
  }

  return { ok: true, interactions: parsed };
}
