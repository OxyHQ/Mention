import { beforeEach, describe, expect, it, vi } from 'vitest';

const redis = vi.hoisted(() => ({ current: undefined as unknown }));

vi.mock('../../../utils/redis', () => ({
  getRedisClient: () => redis.current,
  closeRedisConnection: vi.fn(),
  reportRedisConnectionFailure: vi.fn(),
}));

import {
  PROFILE_READ_BURST,
  PROFILE_READ_SHARE_WITHOUT_REDIS,
  PROFILE_READ_VERIFIED_RESERVE,
  PROFILE_READS_PER_SECOND,
  drawProfileRead,
  resetProfileReadBudgetForTests,
  takeToken,
} from '../../../services/webshell/profileReadBudget';

const T0 = 1_796_095_380_000; // 2026-12-01T03:23:00Z

/**
 * A Redis whose `eval` runs the bucket the way the script does, on the clock
 * the test sets, and records what it was asked.
 */
function scriptedRedis() {
  const bucket = { tokens: Number.NaN, at: 0 };
  const calls: Array<{ keys: string[]; arguments: string[] }> = [];
  const clock = { now: T0 };
  return {
    clock,
    calls,
    client: {
      isReady: true,
      eval: vi.fn(async (_script: string, options: { keys: string[]; arguments: string[] }) => {
        calls.push(options);
        const [capacity, perMs, , floor] = options.arguments.map(Number);
        return takeToken(bucket, clock.now, capacity, perMs, floor) ? 1 : 0;
      }),
    },
  };
}

async function drawMany(count: number, now?: number): Promise<number> {
  let taken = 0;
  for (let i = 0; i < count; i += 1) if (await drawProfileRead(now)) taken += 1;
  return taken;
}

beforeEach(() => {
  resetProfileReadBudgetForTests();
});

describe("the profile page's Oxy read budget", () => {
  it('lets the burst through at once, then refills at its rate, for every task alike', async () => {
    const shared = scriptedRedis();
    redis.current = shared.client;

    expect(await drawMany(PROFILE_READ_BURST + 10)).toBe(
      PROFILE_READ_BURST - PROFILE_READ_VERIFIED_RESERVE,
    );
    shared.clock.now += 10_000;
    expect(await drawMany(100)).toBe(10 * PROFILE_READS_PER_SECOND);

    expect(shared.calls[0]).toEqual({
      keys: ['webshell:profile-read-bucket:v1'],
      arguments: [
        String(PROFILE_READ_BURST),
        String(PROFILE_READS_PER_SECOND / 1000),
        '600000',
        String(PROFILE_READ_VERIFIED_RESERVE),
      ],
    });
  });

  it('keeps the last reads for crawlers the edge verified', async () => {
    const shared = scriptedRedis();
    redis.current = shared.client;

    // An unverified crawl drains the bucket down to its reserve ...
    expect(await drawMany(PROFILE_READ_BURST)).toBe(
      PROFILE_READ_BURST - PROFILE_READ_VERIFIED_RESERVE,
    );
    // ... which a verified crawler may still take, to the last read.
    let verified = 0;
    for (let i = 0; i < PROFILE_READ_VERIFIED_RESERVE + 5; i += 1) {
      if (await drawProfileRead(undefined, { verifiedCrawler: true })) verified += 1;
    }
    expect(verified).toBe(PROFILE_READ_VERIFIED_RESERVE);
    expect(shared.calls.at(-1)?.arguments[3]).toBe('0');
  });

  it('without Redis, each process keeps to its share of the bucket', async () => {
    redis.current = { isReady: false };
    const burst =
      (PROFILE_READ_BURST - PROFILE_READ_VERIFIED_RESERVE) * PROFILE_READ_SHARE_WITHOUT_REDIS;
    expect(await drawMany(burst + 5, T0)).toBe(burst);
    expect(await drawMany(100, T0 + 10_000)).toBe(
      Math.floor(10 * PROFILE_READS_PER_SECOND * PROFILE_READ_SHARE_WITHOUT_REDIS),
    );
  });

  it('falls back to the process share when Redis answers something unexpected, and never throws', async () => {
    redis.current = {
      isReady: true,
      eval: vi.fn(async () => {
        throw new Error('unexpected reply');
      }),
    };
    expect(await drawProfileRead(T0)).toBe(true);
  });

  it("keeps the worst 15 minutes under 92% of Oxy's per-application budget", () => {
    // Oxy `rl:service:credential:` on `api`: 60,000 per 15 minutes. Mention's
    // other calls there reached 52,295 in 15 minutes over 2026-11-24..12-01.
    const worstFifteenMinutes = 900 * PROFILE_READS_PER_SECOND + PROFILE_READ_BURST;
    expect(52_295 + worstFifteenMinutes).toBeLessThanOrEqual(0.92 * 60_000);
    // With Redis down and the service at its four tasks, still under the limit.
    expect(52_295 + 4 * PROFILE_READ_SHARE_WITHOUT_REDIS * worstFifteenMinutes).toBeLessThan(
      60_000,
    );
    // Above what the page itself read that week: 1,990 in 15 minutes, 264 in a minute.
    expect(worstFifteenMinutes).toBeGreaterThan(1_990);
    expect(PROFILE_READ_BURST + 60 * PROFILE_READS_PER_SECOND).toBeGreaterThan(264);
  });
});
