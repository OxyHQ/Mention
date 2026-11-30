/**
 * The retention rules for imported federated posts, as the owner decided them.
 * Pure: no I/O.
 *
 *  - Kept for good: native posts, anything a local person interacted with, and
 *    the conversations around kept posts (`./conversation.ts`).
 *  - An account someone here follows: kept for as long as it is followed.
 *  - Nobody follows it and it passes the quality minimum (`./quality.ts`):
 *    {@link STANDARD_AGE_DAYS} days.
 *  - The rest: {@link SHORT_AGE_DAYS} days.
 *
 * Age counts from when Mention IMPORTED the post, never from when it was
 * published, so history somebody has just asked for is not deleted at once.
 * Deleting is irreversible: whatever cannot be determined keeps the post, and an
 * undetermined quality takes the longer deadline.
 */

import { isLiveEntityId } from '@oxy.so/db';

const DAY_MS = 24 * 60 * 60 * 1000;

/** A post that passes the quality minimum, or whose quality is unknown. */
export const STANDARD_AGE_DAYS = 90;
/** A post below the quality minimum. */
export const SHORT_AGE_DAYS = 30;

/** The most posts one night may delete, whatever is configured. */
export const MAX_NIGHTLY_DELETES = 100_000;
export const DEFAULT_NIGHTLY_DELETES = 10_000;
/** The most posts one night may read: kept ones cost reads too. */
export const MAX_NIGHTLY_SCAN = 1_000_000;
const MIN_NIGHTLY_SCAN = 200_000;
const SCANNED_PER_DELETE = 10;

/** How many posts a night reads at most, for its deletion cap. */
export function nightlyScanLimit(maxDeletes: number): number {
  return Math.min(MAX_NIGHTLY_SCAN, Math.max(MIN_NIGHTLY_SCAN, maxDeletes * SCANNED_PER_DELETE));
}

/** The two deadlines, each walked on its own. */
export const RETENTION_LANES = ['standard', 'short'] as const;
export type RetentionLane = (typeof RETENTION_LANES)[number];

export interface LaneRules {
  lane: RetentionLane;
  /** Imported at least this long ago. */
  minAgeDays: number;
  /** …and less than this: the older ones belong to the longer deadline. */
  maxAgeDays?: number;
  /** Only a post below the quality minimum goes. */
  belowMinimumOnly: boolean;
  /**
   * Whether a finished pass starts again from the oldest post. The standard
   * deadline does, so a post freed later (an unfollow, a removed bookmark, a
   * thread whose leaves went) is found again. The short one only ever walks
   * forward: each post is judged once, as it passes the deadline, and what it
   * keeps meets the standard deadline later.
   */
  restarts: boolean;
}

export interface RetentionDeadlines {
  standardAgeDays: number;
  shortAgeDays: number;
}

/**
 * The lanes for these deadlines. A deadline may only be made LONGER than the
 * owner's: a shorter one is refused.
 */
export function laneRules(deadlines: Partial<RetentionDeadlines> = {}): LaneRules[] {
  const standardAgeDays = deadlines.standardAgeDays ?? STANDARD_AGE_DAYS;
  const shortAgeDays = deadlines.shortAgeDays ?? SHORT_AGE_DAYS;
  if (!(standardAgeDays >= STANDARD_AGE_DAYS)) {
    throw new Error(
      `[retention] refusing a standard deadline under ${STANDARD_AGE_DAYS} days (got ${standardAgeDays})`,
    );
  }
  if (!(shortAgeDays >= SHORT_AGE_DAYS && shortAgeDays <= standardAgeDays)) {
    throw new Error(
      `[retention] the short deadline must be between ${SHORT_AGE_DAYS} days and the standard one (got ${shortAgeDays})`,
    );
  }
  return [
    { lane: 'standard', minAgeDays: standardAgeDays, belowMinimumOnly: false, restarts: true },
    {
      lane: 'short',
      minAgeDays: shortAgeDays,
      maxAgeDays: standardAgeDays,
      belowMinimumOnly: true,
      restarts: false,
    },
  ];
}

export function daysBefore(now: Date, days: number): Date {
  return new Date(now.getTime() - days * DAY_MS);
}

// ── Import time ─────────────────────────────────────────────────────────────

/** The length of a legacy id: an ObjectId's 24 characters. */
const LEGACY_ID_LENGTH = 24;
/** No post was imported before this: an id claiming otherwise is not a clock. */
const EARLIEST_IMPORT_MS = Date.UTC(2015, 0, 1);
/** Clock skew between tasks that an id may be ahead by. */
const CLOCK_SKEW_MS = DAY_MS;

/**
 * When the id was minted, which for a post is when Mention stored it: both id
 * shapes `posts.id` holds start with the time (a legacy ObjectId in seconds, a
 * uuid v7 in milliseconds). `null` for any other shape, or a time that cannot be
 * one: here an id that is not understood KEEPS its post.
 */
export function idTime(id: string, now: Date = new Date()): Date | null {
  if (!isLiveEntityId(id)) return null;
  const ms =
    id.length === LEGACY_ID_LENGTH
      ? Number.parseInt(id.slice(0, 8), 16) * 1000
      : Number.parseInt(id.slice(0, 8) + id.slice(9, 13), 16);
  return ms >= EARLIEST_IMPORT_MS && ms <= now.getTime() + CLOCK_SKEW_MS ? new Date(ms) : null;
}

/**
 * When Mention imported a post: the LATEST of what says so, so a disagreement
 * keeps it longer. The id's time; the import ledger's row, written with the post
 * (or later, for a post first seen again after the ledger began); and the
 * publication time, which an import cannot precede. `null` when the id carries
 * no time.
 */
export function importedAt(
  post: { id: string; createdAt: Date; ledgerAt: Date | null },
  now: Date,
): Date | null {
  const minted = idTime(post.id, now);
  if (!minted) return null;
  return new Date(
    Math.max(minted.getTime(), post.createdAt.getTime(), post.ledgerAt?.getTime() ?? 0),
  );
}

// ── The walk's id space ─────────────────────────────────────────────────────

/**
 * `posts.id` in import order, without an index of its own: each of the two id
 * shapes sorts by time within itself, and every uuid v7 (`0…`) sorts below every
 * legacy ObjectId (`5…`, `6…`). Legacy ids are the older ones, so they are walked
 * first.
 */
export const ID_SEGMENTS = ['legacy', 'uuid'] as const;
export type IdSegment = (typeof ID_SEGMENTS)[number];

const SEGMENT_START: Record<IdSegment, string> = { legacy: '1', uuid: '0' };

/** The lowest id of a segment minted at `at` or later. */
export function idFloor(segment: IdSegment, at: Date): string {
  if (segment === 'legacy') {
    const seconds = Math.max(0, Math.floor(at.getTime() / 1000));
    return seconds.toString(16).padStart(8, '0') + '0'.repeat(16);
  }
  const hex = Math.max(0, at.getTime()).toString(16).padStart(12, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8)}-7000-8000-000000000000`;
}

/** The ids of a segment a lane covers: `after < id < before`. */
export function segmentRange(
  segment: IdSegment,
  lane: LaneRules,
  now: Date,
): { after: string; before: string } {
  return {
    after:
      lane.maxAgeDays === undefined
        ? SEGMENT_START[segment]
        : idFloor(segment, daysBefore(now, lane.maxAgeDays)),
    before: idFloor(segment, daysBefore(now, lane.minAgeDays)),
  };
}

// ── Keep reasons ────────────────────────────────────────────────────────────

/** Every reason a post is kept. */
export const POST_KEEP_REASONS = [
  /** A native post. */
  'local',
  /** Followers-only, direct, restricted or incomplete. */
  'notPublic',
  'pinnedOrCurated',
  'bookmarked',
  /** Another post reposts, quotes, replies to or threads under it. */
  'referenced',
  /** It reposts, quotes or replies to a native post. */
  'referencesLocal',
  'notified',
  'moderation',
  /** A poll, event, article, gate, correction, boost, promotion, import or cross-post. */
  'feature',
  /** Acted on in the interaction log, translated on request, or judged by a person. */
  'interacted',
  /** Shown to a person here, while the log still says so. */
  'seen',
  /** Recorded in `post_retention_holds` (`./holds.ts`). */
  'held',
  /** A reply linked to no parent and no thread. */
  'unlinkedReply',
  'pendingDelivery',
  /** Imported too recently, whatever its publication date says. */
  'tooRecent',
  'unknownImportTime',
  /** No owner, so whether somebody here follows it cannot be asked. */
  'unknownAuthor',
  /** Owned, co-written, liked or mentioning an account not provably remote. */
  'localAccount',
  /** An account (or community) someone here follows. */
  'followed',
  /** Short deadline only: not below the quality minimum, so it waits. */
  'passesQuality',
  /** A kept post in its conversation. */
  'conversation',
  /** A conversation too large to read through: kept. */
  'conversationTooLarge',
] as const;
export type PostKeepReason = (typeof POST_KEEP_REASONS)[number];
