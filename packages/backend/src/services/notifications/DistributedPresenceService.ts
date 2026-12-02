import type { RedisClientType } from '../../utils/redis';
import { isValidPresenceUserId as validUserId } from '@mention/shared-types';
import { logger } from '../../utils/logger';

const PRESENCE_PREFIX = 'presence:v1:user:';
const DEFAULT_TTL_SECONDS = 90;
// Three commands per lease. Leave room in the shared client's 1,000-command queue.
const HEARTBEAT_BATCH_SIZE = 100;

export class DistributedPresenceService {
  constructor(
    private readonly getClient: () => RedisClientType,
    private readonly instanceId: string,
    private readonly ttlSeconds = DEFAULT_TTL_SECONDS,
  ) {}

  async markOnline(userId: string): Promise<void> {
    if (validUserId(userId)) await this.refreshLeases([userId]);
  }

  private async refreshLeases(userIds: readonly string[]): Promise<boolean> {
    const client = this.getClient();
    if (!client?.isReady) return false;
    const now = Date.now();
    const expiresAt = now + this.ttlSeconds * 1_000;
    try {
      const commands = client.multi();
      for (const userId of userIds) {
        const key = `${PRESENCE_PREFIX}${userId}`;
        commands
          .zRemRangeByScore(key, 0, now)
          .zAdd(key, { score: expiresAt, value: this.instanceId })
          .expire(key, this.ttlSeconds * 2);
      }
      await commands.execAsPipeline();
      return true;
    } catch (error) {
      logger.debug('[presence] failed to refresh distributed presence', {
        reason: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  async markOffline(userId: string): Promise<void> {
    if (!validUserId(userId)) return;
    const client = this.getClient();
    if (!client?.isReady) return;
    try {
      await client.zRem(`${PRESENCE_PREFIX}${userId}`, this.instanceId);
    } catch (error) {
      logger.debug('[presence] failed to remove distributed presence', {
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }

  async isOnline(userId: string, localFallback: boolean): Promise<boolean> {
    if (!validUserId(userId)) return false;
    const client = this.getClient();
    if (!client?.isReady) return localFallback;
    const key = `${PRESENCE_PREFIX}${userId}`;
    try {
      // Only a future expiry is online. Refreshes prune old members, and keys
      // without refreshes expire on their own.
      return (await client.zCount(key, `(${Date.now()}`, '+inf')) > 0;
    } catch (error) {
      logger.debug('[presence] distributed lookup degraded to local state', {
        reason: error instanceof Error ? error.message : String(error),
      });
      return localFallback;
    }
  }

  async getBulk(
    userIds: readonly string[],
    localFallback: (userId: string) => boolean,
  ): Promise<Record<string, boolean>> {
    const uniqueIds = [...new Set(userIds.filter(validUserId))].slice(0, 100);
    const results = await Promise.all(
      uniqueIds.map(
        async (userId) => [userId, await this.isOnline(userId, localFallback(userId))] as const,
      ),
    );
    return Object.fromEntries(results);
  }

  async heartbeat(userIds: Iterable<string>): Promise<void> {
    let batch: string[] = [];
    for (const userId of userIds) {
      if (!validUserId(userId)) continue;
      batch.push(userId);
      if (batch.length < HEARTBEAT_BATCH_SIZE) continue;
      // A failure can leave accepted commands queued in node-redis. Wait for
      // the next heartbeat before offering any more work.
      if (!(await this.refreshLeases(batch))) return;
      batch = [];
    }
    if (batch.length > 0) await this.refreshLeases(batch);
  }
}
