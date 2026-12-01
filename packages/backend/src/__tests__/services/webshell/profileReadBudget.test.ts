import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryRedis } from '../../helpers/memoryRedis';

const redis = vi.hoisted(() => ({ current: undefined as unknown }));

vi.mock('../../../utils/redis', () => ({
  getRedisClient: () => redis.current,
  closeRedisConnection: vi.fn(),
  reportRedisConnectionFailure: vi.fn(),
}));

import {
  PROFILE_READS_PER_MINUTE,
  PROFILE_READS_PER_MINUTE_WITHOUT_REDIS,
  drawProfileRead,
  resetProfileReadBudgetForTests,
} from '../../../services/webshell/profileReadBudget';

const MINUTE = 60_000;
const T0 = 1_796_095_380_000; // 2026-12-01T03:23:00Z

async function drawMany(count: number, now: number): Promise<boolean[]> {
  const answers: boolean[] = [];
  for (let i = 0; i < count; i += 1) answers.push(await drawProfileRead(now));
  return answers;
}

beforeEach(() => {
  redis.current = createMemoryRedis();
  resetProfileReadBudgetForTests();
});

describe("the profile page's Oxy read budget", () => {
  it('admits the minute budget across every task, then refuses until the next minute', async () => {
    const answers = await drawMany(PROFILE_READS_PER_MINUTE + 5, T0 + 10);
    expect(answers.filter(Boolean)).toHaveLength(PROFILE_READS_PER_MINUTE);
    expect(answers.slice(PROFILE_READS_PER_MINUTE)).toEqual([false, false, false, false, false]);

    expect(await drawProfileRead(T0 + MINUTE)).toBe(true);
  });

  it('keeps no counter without an expiry', async () => {
    await drawProfileRead(T0);
    const memory = redis.current as ReturnType<typeof createMemoryRedis>;
    const [key] = memory.keys();
    expect(key).toMatch(/^webshell:profile-reads:v1:\d+$/);
    // Gone once the next minute has passed too.
    vi.useFakeTimers({ now: Date.now() + 121_000 });
    try {
      expect(memory.keys()).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('without Redis, each process keeps to its share of the budget', async () => {
    redis.current = { isReady: false };
    const answers = await drawMany(PROFILE_READS_PER_MINUTE_WITHOUT_REDIS + 3, T0);
    expect(answers.filter(Boolean)).toHaveLength(PROFILE_READS_PER_MINUTE_WITHOUT_REDIS);
    expect(await drawProfileRead(T0 + MINUTE)).toBe(true);
  });

  it('falls back to the process share when Redis fails, and never throws', async () => {
    redis.current = {
      isReady: true,
      multi: () => {
        throw new Error('unexpected reply');
      },
    };
    expect(await drawProfileRead(T0)).toBe(true);
  });

  it("stays under Oxy's per-application budget in the worst measured window", () => {
    // Oxy `rl:service:credential:` on `api`: 60,000 per 15 minutes. The most
    // Mention spent there on everything but profile reads in 2026-11-24..12-01
    // was 44,180; a 15-minute span touches 16 minute windows of this budget.
    expect(44_180 + 16 * PROFILE_READS_PER_MINUTE).toBeLessThan(60_000);
    // And it is above the profile reads' normal peak (p99 7,285 per 15 min).
    expect(PROFILE_READS_PER_MINUTE * 15).toBeGreaterThan(7_285);
  });
});
