import { usesReaderInterests } from './recommendation/interests';
import type { MixKey } from './recommendation/windowMix';
import { MtnConfig } from '@mention/shared-types';
import { DEFAULT_RANKING_VERSION, rankingVersionFor } from './CursorBuilder';
import { createHash, randomUUID } from 'node:crypto';
import { getRedisClient } from '../../utils/redis';
import { withRedisFallback } from '../../utils/redisHelpers';
import { ApiError } from '../../utils/error';
import type { FeedDefinition, FeedEngineContext } from './engine/types';

export const RANKED_SESSION_TTL_MS = 30 * 60 * 1000;
export const RANKED_SESSION_MAX_SCANNED = 5000;

export interface RankedSessionCandidate {
  id: string;
  score: number;
  discovery: boolean;
  socialOnly?: boolean;
}

/** Only identities, ranking metadata and source progress are cached, never bodies. */
export interface RankedFeedSession {
  binding: string;
  sessionId?: string;
  asOf: number;
  expiresAt: number;
  pending: RankedSessionCandidate[];
  scannedIds: string[];
  /** Keep the scan budget monotonic when revocations release IDs for independent lanes. */
  retiredSocialCount?: number;
  initialSeenIds: string[];
  deliveredIds: string[];
  /** Direct quote/repost targets or post IDs from the last page, one per slice. */
  previousOriginalIds?: string[];
  previousMix?: MixKey[];
  sourceCursors: Record<string, string | undefined>;
  exhaustedSources: string[];
  phase: 'ranked' | 'popular';
}

export function expiredFeedCursor(): ApiError {
  return new ApiError(
    410,
    'Feed pagination session expired; refresh the feed',
    'FEED_CURSOR_EXPIRED',
  );
}

/**
 * The pagination state could not be read or written because Redis did not
 * answer. Not {@link expiredFeedCursor}: nothing expired, and "refresh the feed"
 * would only rebuild page 1 against the same outage. A 503 says "retry".
 */
export function feedSessionUnavailable(): ApiError {
  return new ApiError(
    503,
    'Feed pagination state is temporarily unavailable',
    'FEED_SESSION_UNAVAILABLE',
  );
}

export function isRankedSessionCursor(cursor?: string): boolean {
  return cursor?.startsWith('fs1:') === true;
}

/** Bind pagination to the actual definition and the reader's selection. */
export function rankedSessionBinding(
  definition: FeedDefinition,
  ctx: FeedEngineContext,
  limit: number,
): string {
  const scoreRevision = rankingVersionFor(definition);
  return createHash('sha256')
    .update(
      JSON.stringify({
        definition,
        ...(scoreRevision !== DEFAULT_RANKING_VERSION ? { scoreRevision } : {}),
        // A changed (or switched-off) quality rule changes what a session may hold.
        ...(definition.execution?.recommendation
          ? { recommendationPolicy: MtnConfig.feed.recommendationQuality }
          : {}),
        // Invalidate cursors from the two presets predating social revalidation.
        ...(definition.id === 'for_you' || definition.id === 'friends_popular'
          ? { socialEvidenceRevision: 1 }
          : {}),
        limit,
        viewer: ctx.currentUserId ?? null,
        settings: ctx.feedSettings,
        interests: usesReaderInterests(definition.id) ? ctx.interestTags : undefined,
        tuning: ctx.feedTuning,
        video: ctx.videoFilters,
        languages: ctx.viewerBaseLanguages,
        sensitive: ctx.showSensitiveContent,
        negatives: {
          hiddenAuthors: [...new Set(ctx.userBehavior?.hiddenAuthors ?? [])].sort(),
          mutedAuthors: [...new Set(ctx.userBehavior?.mutedAuthors ?? [])].sort(),
          blockedAuthors: [...new Set(ctx.userBehavior?.blockedAuthors ?? [])].sort(),
          hiddenTopics: [
            ...new Set((ctx.userBehavior?.hiddenTopics ?? []).map((topic) => topic.toLowerCase())),
          ].sort(),
          excludedAuthors: [...new Set(ctx.excludedAuthorIds ?? [])].sort(),
          privacyBlocked: [...new Set(ctx.viewerPrivacy?.blockedIds ?? [])].sort(),
        },
        activitySubscriptions: [...new Set(ctx.activitySubscribedAuthorIds ?? [])].sort(),
        following: ctx.followingIds ? [...new Set(ctx.followingIds)].sort() : [],
        lists: ctx.subscribedListMemberIds ? [...new Set(ctx.subscribedListMemberIds)].sort() : [],
        communities: ctx.followedCommunityIds ? [...new Set(ctx.followedCommunityIds)].sort() : [],
        mutedLanes: ctx.mutedLaneIds ? [...new Set(ctx.mutedLaneIds)].sort() : [],
      }),
    )
    .digest('hex');
}

// Keep only the three most recent immutable snapshots per session. Trimming
// and writing are atomic, including concurrent page retries. Earlier cursors
// explicitly expire instead of retaining quadratic history during deep scroll.
export const WRITE_RANKED_SESSION = `
redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
redis.call('LPUSH', KEYS[2], KEYS[1])
local expired = redis.call('LRANGE', KEYS[2], 3, -1)
for _, key in ipairs(expired) do redis.call('DEL', key) end
redis.call('LTRIM', KEYS[2], 0, 2)
redis.call('EXPIRE', KEYS[2], ARGV[2])
return 1
`;

export class RankedFeedSessionStore {
  available(): boolean {
    return getRedisClient().isReady;
  }

  async load(cursor: string, binding: string): Promise<RankedFeedSession> {
    if (!/^fs1:[0-9a-f-]{36}$/.test(cursor)) throw expiredFeedCursor();
    // `undefined` is Redis not answering; `null` is a session that is not there.
    const data = await withRedisFallback<string | null | undefined>(
      getRedisClient(),
      () => getRedisClient().get(`feed:session:${cursor}`),
      undefined,
      'readRankedFeedSession',
    );
    if (data === undefined) throw feedSessionUnavailable();
    if (!data) throw expiredFeedCursor();
    try {
      const state: RankedFeedSession = JSON.parse(data);
      if (
        state.binding !== binding ||
        state.expiresAt <= Date.now() ||
        !Array.isArray(state.pending) ||
        !Array.isArray(state.scannedIds)
      )
        throw expiredFeedCursor();
      return state;
    } catch {
      throw expiredFeedCursor();
    }
  }

  /** Preserve source progress across continuations; live records are revalidated on replay. */
  async save(state: RankedFeedSession): Promise<string> {
    const ttl = Math.ceil((state.expiresAt - Date.now()) / 1000);
    if (
      ttl <= 0 ||
      state.scannedIds.length + (state.retiredSocialCount ?? 0) > RANKED_SESSION_MAX_SCANNED
    )
      throw expiredFeedCursor();
    state.sessionId ??= randomUUID();
    const cursor = `fs1:${randomUUID()}`;
    const saved = await withRedisFallback(
      getRedisClient(),
      async () => {
        await getRedisClient().eval(WRITE_RANKED_SESSION, {
          keys: [`feed:session:${cursor}`, `feed:session:history:${state.sessionId}`],
          arguments: [JSON.stringify(state), String(ttl)],
        });
        return true;
      },
      false,
      'writeRankedFeedSession',
    );
    if (!saved) throw feedSessionUnavailable();
    return cursor;
  }
}

export const rankedFeedSessionStore = new RankedFeedSessionStore();
