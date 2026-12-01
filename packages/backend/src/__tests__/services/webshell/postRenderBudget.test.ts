import { beforeEach, describe, expect, it, vi } from 'vitest';

const redis = vi.hoisted(() => ({ current: undefined as unknown }));

vi.mock('../../../utils/redis', () => ({
  getRedisClient: () => redis.current,
  closeRedisConnection: vi.fn(),
  reportRedisConnectionFailure: vi.fn(),
}));

import {
  POST_RENDER_BURST,
  POST_RENDER_SHARE_WITHOUT_REDIS,
  POST_RENDER_VERIFIED_RESERVE,
  POST_RENDERS_PER_SECOND,
  drawPostRender,
  resetPostRenderBudgetForTests,
} from '../../../services/webshell/postRenderBudget';
import {
  resetProfileReadBudgetForTests,
  drawProfileRead,
} from '../../../services/webshell/profileReadBudget';
import { takeToken } from '../../../services/webshell/renderBudget';

const T0 = 1_796_095_380_000;

function scriptedRedis() {
  const buckets = new Map<string, { tokens: number; at: number }>();
  const clock = { now: T0 };
  const calls: Array<{ keys: string[]; arguments: string[] }> = [];
  return {
    clock,
    calls,
    client: {
      isReady: true,
      eval: vi.fn(async (_script: string, options: { keys: string[]; arguments: string[] }) => {
        calls.push(options);
        const bucket = buckets.get(options.keys[0]) ?? { tokens: Number.NaN, at: 0 };
        buckets.set(options.keys[0], bucket);
        const [capacity, perMs, , floor] = options.arguments.map(Number);
        return takeToken(bucket, clock.now, capacity, perMs, floor) ? 1 : 0;
      }),
    },
  };
}

async function drawMany(count: number, now?: number): Promise<number> {
  let taken = 0;
  for (let i = 0; i < count; i += 1) if (await drawPostRender(now)) taken += 1;
  return taken;
}

beforeEach(() => {
  resetPostRenderBudgetForTests();
  resetProfileReadBudgetForTests();
});

describe("the post pages' cold render budget", () => {
  it('lets the burst through, then refills at its rate, in a bucket of its own', async () => {
    const shared = scriptedRedis();
    redis.current = shared.client;

    expect(await drawMany(POST_RENDER_BURST + 10)).toBe(
      POST_RENDER_BURST - POST_RENDER_VERIFIED_RESERVE,
    );
    // The profile page's bucket is another key: still full.
    expect(await drawProfileRead()).toBe(true);
    shared.clock.now += 10_000;
    expect(await drawMany(200)).toBe(10 * POST_RENDERS_PER_SECOND);

    expect(shared.calls[0]).toEqual({
      keys: ['webshell:post-render-bucket:v1'],
      arguments: [
        String(POST_RENDER_BURST),
        String(POST_RENDERS_PER_SECOND / 1000),
        '600000',
        String(POST_RENDER_VERIFIED_RESERVE),
      ],
    });
  });

  it('keeps the last tokens for crawlers the edge verified', async () => {
    const shared = scriptedRedis();
    redis.current = shared.client;

    // An unverified crawl drains the bucket down to its reserve ...
    expect(await drawMany(POST_RENDER_BURST)).toBe(
      POST_RENDER_BURST - POST_RENDER_VERIFIED_RESERVE,
    );
    expect(shared.calls[0]?.arguments[3]).toBe(String(POST_RENDER_VERIFIED_RESERVE));
    // ... which a verified crawler may still take, to the last token.
    let verified = 0;
    for (let i = 0; i < POST_RENDER_VERIFIED_RESERVE + 5; i += 1) {
      if (await drawPostRender(undefined, { verifiedCrawler: true })) verified += 1;
    }
    expect(verified).toBe(POST_RENDER_VERIFIED_RESERVE);
    expect(shared.calls.at(-1)?.arguments[3]).toBe('0');
  });

  it('without Redis, each process keeps to its share', async () => {
    redis.current = { isReady: false };
    const share = POST_RENDER_SHARE_WITHOUT_REDIS;
    expect(await drawMany(POST_RENDER_BURST + 5, T0)).toBe(
      (POST_RENDER_BURST - POST_RENDER_VERIFIED_RESERVE) * share,
    );
  });

  it("keeps the worst 15 minutes under 92% of Oxy's per-application budget", () => {
    // Oxy `rl:service:credential:` on `api`: 60,000 per 15 minutes. Everything
    // else Mention spent there (profile lookups on their own surface, oxy#2450)
    // reached 24,184 in 15 minutes over 2026-11-24..12-01; a cold render is
    // 3.7 Oxy calls (7.22M over 1.84M `/p/:id` requests that week).
    const worstRenders = 900 * POST_RENDERS_PER_SECOND + POST_RENDER_BURST;
    expect(24_184 + 3.7 * worstRenders).toBeLessThanOrEqual(0.92 * 60_000);
    // Above what the week's browsers and declared crawlers asked for: at most
    // 664 cold renders in a minute and 6,149 in 15 minutes.
    expect(worstRenders).toBeGreaterThan(6_149);
    expect(POST_RENDER_BURST + 60 * POST_RENDERS_PER_SECOND).toBeGreaterThan(664);
  });
});
