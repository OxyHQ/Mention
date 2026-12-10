import { getRedisClient } from '../../utils/redis';
import { withRedisFallback } from '../../utils/redisHelpers';

/**
 * FeedSeenPostsService - Tracks seen post IDs per user session in Redis
 * Industry-standard approach used by Twitter/X, Instagram, Facebook
 *
 * Strategy:
 * - Store seen post IDs in Redis SET for O(1) lookups
 * - Session-based TTL (30 minutes)
 * - Automatic size limiting (last 1000 posts)
 * - In-memory fallback if Redis unavailable (per-process, suitable for dev/single-instance)
 */
export class FeedSeenPostsService {
  private readonly TTL_SECONDS = 30 * 60; // 30 minutes session TTL
  private readonly TTL_MS = this.TTL_SECONDS * 1000;
  private readonly MAX_SEEN_POSTS = 1000; // Limit to last 1000 seen posts
  /** Longer suppression horizon (24h) for posts the viewer genuinely consumed or engaged with. */
  private readonly CONSUMED_TTL_SECONDS = 24 * 60 * 60;
  private readonly CONSUMED_TTL_MS = this.CONSUMED_TTL_SECONDS * 1000;
  private readonly MAX_CONSUMED_POSTS = 2000;
  private readonly KEY_PREFIX = 'user:';
  private readonly KEY_SUFFIX = ':feed:for_you:seen';
  private readonly CONSUMED_KEY_SUFFIX = ':feed:consumed';
  private redis: ReturnType<typeof getRedisClient>;

  // In-memory fallback when Redis is unavailable
  // Structure: Map<userId, { posts: Set<postId>, lastUpdated: timestamp }>
  private memoryCache: Map<string, { posts: Set<string>; lastUpdated: number }> = new Map();
  private memoryConsumedCache: Map<string, { posts: Set<string>; lastUpdated: number }> = new Map();
  private memoryCacheCleanupInterval: ReturnType<typeof setInterval> | null = null;

  constructor() {
    this.redis = getRedisClient();
    // Start periodic cleanup of expired in-memory entries
    this.startMemoryCacheCleanup();
  }

  /**
   * Start periodic cleanup of expired in-memory cache entries
   */
  private startMemoryCacheCleanup(): void {
    // Clean up every 5 minutes
    this.memoryCacheCleanupInterval = setInterval(
      () => {
        const now = Date.now();
        for (const [userId, data] of this.memoryCache.entries()) {
          if (now - data.lastUpdated > this.TTL_MS) {
            this.memoryCache.delete(userId);
          }
        }
        for (const [userId, data] of this.memoryConsumedCache.entries()) {
          if (now - data.lastUpdated > this.CONSUMED_TTL_MS) {
            this.memoryConsumedCache.delete(userId);
          }
        }
      },
      5 * 60 * 1000,
    );
    // Never keep the event loop (or a test run) alive solely for this timer.
    this.memoryCacheCleanupInterval.unref?.();
  }

  /**
   * Get or create in-memory cache entry for user
   */
  private getMemoryEntry(userId: string): Set<string> {
    let entry = this.memoryCache.get(userId);
    if (!entry || Date.now() - entry.lastUpdated > this.TTL_MS) {
      // Entry doesn't exist or expired
      entry = { posts: new Set(), lastUpdated: Date.now() };
      this.memoryCache.set(userId, entry);
    }
    return entry.posts;
  }

  /**
   * Update in-memory cache entry timestamp
   */
  private touchMemoryEntry(userId: string): void {
    const entry = this.memoryCache.get(userId);
    if (entry) {
      entry.lastUpdated = Date.now();
    }
  }

  private getMemoryConsumedEntry(userId: string): Set<string> {
    let entry = this.memoryConsumedCache.get(userId);
    if (!entry || Date.now() - entry.lastUpdated > this.CONSUMED_TTL_MS) {
      entry = { posts: new Set(), lastUpdated: Date.now() };
      this.memoryConsumedCache.set(userId, entry);
    }
    return entry.posts;
  }

  /**
   * Get Redis key for user's seen posts
   */
  private getKey(userId: string): string {
    return `${this.KEY_PREFIX}${userId}${this.KEY_SUFFIX}`;
  }

  private getConsumedKey(userId: string): string {
    return `${this.KEY_PREFIX}${userId}${this.CONSUMED_KEY_SUFFIX}`;
  }

  /**
   * Get all seen post IDs for a user (short-horizon delivered + 24h consumed).
   * Uses Redis if available, falls back to in-memory cache.
   */
  async getSeenPostIds(userId: string): Promise<string[]> {
    return withRedisFallback(
      this.redis,
      async () => {
        const [seen, consumed] = await Promise.all([
          this.redis.zRange(this.getKey(userId), 0, -1),
          this.redis.zRange(this.getConsumedKey(userId), 0, -1),
        ]);
        if (!consumed || consumed.length === 0) return seen || [];
        return Array.from(new Set([...(seen || []), ...consumed]));
      },
      // Fallback to in-memory cache if Redis throws
      Array.from(new Set([...this.getMemoryEntry(userId), ...this.getMemoryConsumedEntry(userId)])),
      'getSeenPostIds',
    );
  }

  /**
   * Check if a post ID has been seen
   * Returns false if Redis unavailable (graceful degradation)
   */
  async isPostSeen(userId: string, postId: string): Promise<boolean> {
    return withRedisFallback(
      this.redis,
      async () => {
        const key = this.getKey(userId);
        const score = await this.redis.zScore(key, postId);
        return score !== null;
      },
      false, // Fallback: assume not seen if Redis unavailable
      'isPostSeen',
    );
  }

  /**
   * Mark multiple post IDs as seen (batch operation)
   * Automatically trims to MAX_SEEN_POSTS if needed
   * Uses Redis if available, falls back to in-memory cache
   */
  async markPostsAsSeen(userId: string, postIds: string[]): Promise<void> {
    if (!postIds || postIds.length === 0) {
      return;
    }

    // Always update in-memory cache (used as fallback and sync point)
    const memoryPosts = this.getMemoryEntry(userId);
    for (const postId of postIds) {
      memoryPosts.add(postId);
    }
    // Trim in-memory cache if needed
    if (memoryPosts.size > this.MAX_SEEN_POSTS) {
      const excess = memoryPosts.size - this.MAX_SEEN_POSTS;
      const iterator = memoryPosts.values();
      for (let i = 0; i < excess; i++) {
        const next = iterator.next();
        if (!next.done) {
          memoryPosts.delete(next.value);
        }
      }
    }
    this.touchMemoryEntry(userId);

    // Try to persist to Redis as well
    await withRedisFallback(
      this.redis,
      async () => {
        const key = this.getKey(userId);
        const now = Date.now();

        // ONE non-transactional pipeline rather than four sequential round
        // trips: add with timestamp scores (LRU ordering), keep only the newest
        // MAX_SEEN_POSTS — a rank range ending at -(MAX + 1) removes everything
        // below them and is empty when there are no more than that — and
        // refresh the TTL.
        await this.redis
          .multi()
          .zAdd(
            key,
            postIds.map((postId) => ({ score: now, value: postId })),
          )
          .zRemRangeByRank(key, 0, -(this.MAX_SEEN_POSTS + 1))
          .expire(key, this.TTL_SECONDS)
          .execAsPipeline();
      },
      undefined, // Fallback: in-memory cache already updated
      'markPostsAsSeen',
    );
  }

  /**
   * Mark post IDs as genuinely consumed / interacted with (24-hour suppression
   * window, bounded to {@link MAX_CONSUMED_POSTS}). Keeps rendered-but-unseen
   * posts expiring in 30 minutes while preventing actually-viewed posts from
   * re-appearing across sessions the same day.
   */
  async markPostsConsumed(userId: string, postIds: string[]): Promise<void> {
    if (!postIds || postIds.length === 0) {
      return;
    }

    const memoryConsumed = this.getMemoryConsumedEntry(userId);
    for (const postId of postIds) {
      memoryConsumed.add(postId);
    }
    if (memoryConsumed.size > this.MAX_CONSUMED_POSTS) {
      const excess = memoryConsumed.size - this.MAX_CONSUMED_POSTS;
      const iterator = memoryConsumed.values();
      for (let i = 0; i < excess; i++) {
        const next = iterator.next();
        if (!next.done) memoryConsumed.delete(next.value);
      }
    }
    const consumedEntry = this.memoryConsumedCache.get(userId);
    if (consumedEntry) consumedEntry.lastUpdated = Date.now();

    await withRedisFallback(
      this.redis,
      async () => {
        const key = this.getConsumedKey(userId);
        const now = Date.now();
        await this.redis
          .multi()
          .zAdd(
            key,
            postIds.map((postId) => ({ score: now, value: postId })),
          )
          .zRemRangeByRank(key, 0, -(this.MAX_CONSUMED_POSTS + 1))
          .expire(key, this.CONSUMED_TTL_SECONDS)
          .execAsPipeline();
      },
      undefined,
      'markPostsConsumed',
    );
  }

  /**
   * Clear seen posts for a user (useful for testing or manual refresh)
   */
  async clearSeenPosts(userId: string): Promise<void> {
    // Clear in-memory cache
    this.memoryCache.delete(userId);
    this.memoryConsumedCache.delete(userId);

    // Try to clear Redis as well
    await withRedisFallback(
      this.redis,
      async () => {
        await Promise.all([
          this.redis.del(this.getKey(userId)),
          this.redis.del(this.getConsumedKey(userId)),
        ]);
      },
      undefined,
      'clearSeenPosts',
    );
  }

  /**
   * Get count of seen posts for a user (for monitoring/debugging)
   */
  async getSeenPostsCount(userId: string): Promise<number> {
    return withRedisFallback(
      this.redis,
      async () => {
        const key = this.getKey(userId);
        const count = await this.redis.zCard(key);
        return count || 0;
      },
      this.getMemoryEntry(userId).size,
      'getSeenPostsCount',
    );
  }
}

export const feedSeenPostsService = new FeedSeenPostsService();
