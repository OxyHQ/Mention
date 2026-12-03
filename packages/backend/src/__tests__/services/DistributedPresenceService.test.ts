import { describe, expect, it, jest, mock } from 'bun:test';
import type { RedisClientType } from '../../utils/redis';
import { DistributedPresenceService } from '../../services/notifications/DistributedPresenceService';

function fakeRedis(beforePipelineReply?: () => Promise<void>) {
  const sortedSets = new Map<string, Map<string, number>>();
  const pipelineSizes: number[] = [];
  const zCount = mock(async (key: string, min: string, _max: string) => {
    expect(min).toStartWith('(');
    const minScore = Number(min.slice(1));
    return [...(sortedSets.get(key)?.values() ?? [])].filter((score) => score > minScore).length;
  });
  const client = {
    isReady: true,
    zCount,
    zRem: async (key: string, member: string) => {
      const existed = sortedSets.get(key)?.delete(member) ?? false;
      return existed ? 1 : 0;
    },
    multi: () => {
      const operations: Array<() => number> = [];
      const chain = {
        zRemRangeByScore(key: string, min: number, max: number) {
          operations.push(() => {
            let removed = 0;
            for (const [member, score] of sortedSets.get(key) ?? []) {
              if (score >= min && score <= max) {
                sortedSets.get(key)?.delete(member);
                removed++;
              }
            }
            return removed;
          });
          return chain;
        },
        zAdd(key: string, entry: { score: number; value: string }) {
          operations.push(() => {
            const set = sortedSets.get(key) ?? new Map<string, number>();
            const existed = set.has(entry.value);
            set.set(entry.value, entry.score);
            sortedSets.set(key, set);
            return existed ? 0 : 1;
          });
          return chain;
        },
        expire() {
          operations.push(() => 1);
          return chain;
        },
        async execAsPipeline() {
          pipelineSizes.push(operations.length);
          const replies = operations.map((operation) => operation());
          await beforePipelineReply?.();
          return replies;
        },
      };
      return chain;
    },
  };
  return { redis: client as unknown as RedisClientType, pipelineSizes, zCount };
}

describe('DistributedPresenceService', () => {
  it('keeps a user online while any application instance has a live lease', async () => {
    const { redis } = fakeRedis();
    const first = new DistributedPresenceService(() => redis, 'instance-a');
    const second = new DistributedPresenceService(() => redis, 'instance-b');

    await first.markOnline('user-1');
    await second.markOnline('user-1');
    await first.markOffline('user-1');

    await expect(first.isOnline('user-1', false)).resolves.toBe(true);

    await second.markOffline('user-1');
    await expect(first.isOnline('user-1', true)).resolves.toBe(false);
  });

  it('falls back to local state without issuing commands when Redis is degraded', async () => {
    const redis = { isReady: false } as RedisClientType;
    const presence = new DistributedPresenceService(() => redis, 'instance-a');

    await expect(presence.isOnline('user-1', true)).resolves.toBe(true);
    await expect(presence.isOnline('user-1', false)).resolves.toBe(false);
  });

  it('reads only unexpired leases with one command per distinct user', async () => {
    const { redis, pipelineSizes, zCount } = fakeRedis();
    const presence = new DistributedPresenceService(() => redis, 'instance-a', 1);
    jest.useFakeTimers();
    try {
      jest.setSystemTime(10_000);
      await presence.markOnline('user-1');
      jest.setSystemTime(10_500);
      await presence.markOnline('user-2');
      jest.setSystemTime(11_000);

      await expect(presence.getBulk(['user-1', 'user-2', 'user-2'], () => true)).resolves.toEqual({
        'user-1': false,
        'user-2': true,
      });
      expect(zCount).toHaveBeenCalledTimes(2);
      expect(pipelineSizes).toEqual([3, 3]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps at most 300 refresh commands in flight as it covers all users', async () => {
    const release = Promise.withResolvers<void>();
    const { redis, pipelineSizes } = fakeRedis(() => release.promise);
    const presence = new DistributedPresenceService(() => redis, 'instance-a');
    const users = Array.from({ length: 205 }, (_, i) => `user-${i}`);

    const heartbeat = presence.heartbeat(users);
    expect(pipelineSizes).toEqual([300]);
    release.resolve();
    await heartbeat;
    expect(pipelineSizes).toEqual([300, 300, 15]);
    await expect(presence.isOnline('user-204', false)).resolves.toBe(true);
  });

  it('leaves room for other Redis work after a heartbeat batch fails', async () => {
    const { redis, pipelineSizes } = fakeRedis(() => Promise.reject(new Error('queue is full')));
    const presence = new DistributedPresenceService(() => redis, 'instance-a');
    const users = Array.from({ length: 205 }, (_, i) => `user-${i}`);

    await expect(presence.heartbeat(users)).resolves.toBeUndefined();
    expect(pipelineSizes).toEqual([300]);
  });
});
