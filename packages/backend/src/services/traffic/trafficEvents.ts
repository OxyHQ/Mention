/**
 * Anonymous traffic events (OxyHQ/Mention#2371): a profile visit, or a click on
 * a link in a post, reported by a device whose owner opted in to anonymous usage
 * statistics. Each accepted event adds one to a daily counter
 * (`db/traffic/trafficMetricsRepository.ts`); nothing about who sent it is kept.
 *
 * ## Anti-inflation, without keeping the viewer
 *
 * One viewer counts at most once per target per UTC day. The claim is a Redis
 * `SET NX` on `traffic:seen:<hmac>`, where the HMAC covers (viewer key, target,
 * day) and its key is a random salt minted for that UTC day and shared by every
 * task through Redis. The viewer key is the authenticated account id or, for an
 * anonymous caller, the normalized client IP; it is used only as HMAC input and
 * is never stored, logged or returned. The marker lives until the end of its UTC
 * day (24 h at most), and the salt an hour longer, after which nothing can link
 * a marker to a viewer even with Redis in hand.
 *
 * Best effort by design: without Redis there is no dedupe, so nothing is
 * counted. A failure never reaches the caller (the route answers 202 anyway).
 */

import crypto from 'node:crypto';
import { and, eq, isNull } from 'drizzle-orm';
import { ipKeyGenerator } from 'express-rate-limit';
import type { TrafficEvent } from '@mention/shared-types';
import { PostVisibility } from '@mention/shared-types';
import { getDb } from '../../db/postgres';
import { posts } from '../../db/schema/posts';
import {
  incrementPostLinkMetric,
  incrementProfileVisits,
  utcDay,
} from '../../db/traffic/trafficMetricsRepository';
import { getRedisClient } from '../../utils/redis';
import { withRedisFallback } from '../../utils/redisHelpers';
import { logger } from '../../utils/logger';
import { typeIsNotRepost } from '../../utils/repostType';
import { isFallbackUserSummary, resolveUserSummaries } from '../posts/postHydration/userSummaries';

const SALT_PREFIX = 'traffic:salt:';
const SEEN_PREFIX = 'traffic:seen:';
/** The salt outlives its day by this much, so a request at 23:59:59 still finds it. */
const SALT_GRACE_SECONDS = 60 * 60;

/** Who is reporting, as far as the server needs to know: only for dedupe and self-exclusion. */
export interface TrafficCaller {
  /** The authenticated account, when there is one. */
  userId?: string | null;
  /** `req.ip`, used for an anonymous caller's dedupe key only. */
  ip?: string | null;
}

/** Seconds from `now` until the end of its UTC day; at least 1. */
function secondsUntilUtcDayEnds(now: Date): number {
  const end = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1);
  return Math.max(1, Math.ceil((end - now.getTime()) / 1000));
}

const saltByDay = new Map<string, string>();

/** The day's shared random salt, minted by whichever task asks first. `null` without Redis. */
async function daySalt(day: string, now: Date): Promise<string | null> {
  const known = saltByDay.get(day);
  if (known) return known;
  const redis = getRedisClient();
  const salt = await withRedisFallback(
    redis,
    async () => {
      const key = `${SALT_PREFIX}${day}`;
      await redis.set(key, crypto.randomBytes(32).toString('hex'), {
        NX: true,
        EX: secondsUntilUtcDayEnds(now) + SALT_GRACE_SECONDS,
      });
      return redis.get(key);
    },
    null,
    'trafficDaySalt',
  );
  if (!salt) return null;
  saltByDay.clear();
  saltByDay.set(day, salt);
  return salt;
}

/** The viewer key the HMAC takes; never stored. `null` when there is nothing to key by. */
export function viewerKey(caller: TrafficCaller): string | null {
  if (caller.userId) return `u:${caller.userId}`;
  if (caller.ip) return `ip:${ipKeyGenerator(caller.ip)}`;
  return null;
}

/** The dedupe marker's name: an HMAC of (viewer, target, day) under the day's salt. */
export function dedupeKey(salt: string, viewer: string, target: string, day: string): string {
  return (
    SEEN_PREFIX +
    crypto.createHmac('sha256', salt).update(`${viewer}\n${target}\n${day}`).digest('hex')
  );
}

/** Claim (viewer, target) for today. True only for the first claim of the day. */
async function claimOncePerDay(viewer: string, target: string, now: Date): Promise<boolean> {
  const day = utcDay(now);
  const salt = await daySalt(day, now);
  if (!salt) return false;
  const redis = getRedisClient();
  return withRedisFallback(
    redis,
    async () =>
      (await redis.set(dedupeKey(salt, viewer, target, day), '1', {
        NX: true,
        EX: secondsUntilUtcDayEnds(now),
      })) === 'OK',
    false,
    'trafficDedupeClaim',
  );
}

/** A public, published, local post (not a repost row), with its owner. */
async function countablePost(postId: string): Promise<{ ownerId: string } | null> {
  const [row] = await getDb()
    .select({ ownerId: posts.oxyUserId })
    .from(posts)
    .where(
      and(
        eq(posts.id, postId),
        eq(posts.visibility, PostVisibility.PUBLIC),
        eq(posts.status, 'published'),
        typeIsNotRepost(posts.type),
        isNull(posts.federationActorUri),
        isNull(posts.federationActivityId),
      ),
    )
    .limit(1);
  if (!row?.ownerId) return null;
  return { ownerId: row.ownerId };
}

/** An Oxy account Oxy resolves and that is not a federated actor. Cached identity path. */
async function isLocalProfile(profileId: string): Promise<boolean> {
  const user = (await resolveUserSummaries([profileId])).get(profileId)?.user;
  return Boolean(user && !isFallbackUserSummary(user) && !user.isFederated);
}

async function recordProfileVisit(
  event: Extract<TrafficEvent, { type: 'profile_visit' }>,
  caller: TrafficCaller,
  viewer: string,
  now: Date,
): Promise<void> {
  const { profileId, fromPostId } = event;
  if (caller.userId === profileId) return;
  if (!(await isLocalProfile(profileId))) return;

  if (await claimOncePerDay(viewer, `profile:${profileId}`, now)) {
    await incrementProfileVisits(profileId, now);
  }

  if (!fromPostId) return;
  // Credited to the post only when it is the visited author's own post.
  const post = await countablePost(fromPostId);
  if (post?.ownerId !== profileId) return;
  if (await claimOncePerDay(viewer, `post-profile:${fromPostId}`, now)) {
    await incrementPostLinkMetric(fromPostId, 'profileVisits', now);
  }
}

async function recordLinkClick(
  event: Extract<TrafficEvent, { type: 'link_click' }>,
  caller: TrafficCaller,
  viewer: string,
  now: Date,
): Promise<void> {
  const post = await countablePost(event.postId);
  if (!post || post.ownerId === caller.userId) return;
  if (await claimOncePerDay(viewer, `link:${event.postId}`, now)) {
    await incrementPostLinkMetric(event.postId, 'linkClicks', now);
  }
}

/**
 * Count each event that passes validation and the daily dedupe. Never throws;
 * an event that fails is dropped, never retried.
 */
export async function recordTrafficEvents(
  events: readonly TrafficEvent[],
  caller: TrafficCaller,
  now = new Date(),
): Promise<void> {
  const viewer = viewerKey(caller);
  if (!viewer) return;
  for (const event of events) {
    try {
      if (event.type === 'profile_visit') await recordProfileVisit(event, caller, viewer, now);
      else await recordLinkClick(event, caller, viewer, now);
    } catch (error) {
      logger.debug('[TrafficEvents] event dropped', {
        type: event.type,
        reason: error instanceof Error ? error.message : 'unknown',
      });
    }
  }
}

/** Test seam: forget the cached salt. */
export function resetTrafficSaltCache(): void {
  saltByDay.clear();
}
