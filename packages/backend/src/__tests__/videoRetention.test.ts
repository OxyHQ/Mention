/**
 * Video retention: the players' playback summaries folded into an anonymous
 * per-video aggregate and per-band priors (`services/watch/videoSignals.ts`), and
 * the Bayesian `videoRetention` ranking signal that reads them
 * (`services/feed/ranking/signals/optIn.ts`).
 *
 * Redis is an in-memory stand-in with just the hash commands the module uses, so
 * the counts asserted are the ones the code wrote.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MtnConfig } from '@mention/shared-types';

type Hash = Map<string, string>;

class FakeMulti {
  private readonly ops: Array<() => unknown> = [];
  constructor(private readonly redis: FakeRedis) {}
  hIncrByFloat(key: string, field: string, by: number) {
    this.ops.push(() => this.redis.incr(key, field, by));
    return this;
  }
  hIncrBy(key: string, field: string, by: number) {
    this.ops.push(() => this.redis.incr(key, field, by));
    return this;
  }
  hSet(key: string, field: string, value: string) {
    this.ops.push(() => this.redis.hash(key).set(field, value));
    return this;
  }
  expire(_key: string, _seconds: number) {
    this.ops.push(() => 1);
    return this;
  }
  hLen(key: string) {
    this.ops.push(() => this.redis.hash(key).size);
    return this;
  }
  // The co-watch session list: not under test here.
  lRem() {
    return this;
  }
  lPush() {
    return this;
  }
  lTrim() {
    return this;
  }
  async execAsPipeline() {
    return this.ops.map((op) => op());
  }
}

class FakeRedis {
  isReady = true;
  readonly hashes = new Map<string, Hash>();
  hash(key: string): Hash {
    let hash = this.hashes.get(key);
    if (!hash) {
      hash = new Map();
      this.hashes.set(key, hash);
    }
    return hash;
  }
  incr(key: string, field: string, by: number) {
    const hash = this.hash(key);
    const next = Number(hash.get(field) ?? 0) + by;
    hash.set(field, String(next));
    return next;
  }
  async hGet(key: string, field: string) {
    return this.hashes.get(key)?.get(field) ?? null;
  }
  async hGetAll(key: string) {
    return Object.fromEntries(this.hashes.get(key) ?? []);
  }
  async del(keys: string | string[]) {
    for (const key of Array.isArray(keys) ? keys : [keys]) this.hashes.delete(key);
  }
  async lRange() {
    return [];
  }
  multi() {
    return new FakeMulti(this);
  }
}

const redis = new FakeRedis();
vi.mock('../utils/redis', () => ({ getRedisClient: () => redis }));

import {
  getVideoRetentionPriors,
  getVideoRetentionStats,
  playbackRetention,
  recordVideoRetention,
  recordVideoWatchSignal,
  type VideoRetentionPriors,
  type VideoRetentionStats,
} from '../services/watch/videoSignals';
import { videoRetentionBoost } from '../services/feed/ranking/signals/optIn';

const CONFIG = MtnConfig.ranking.optInSignals.videoRetention;

function aggregate(key: string): Record<string, number> {
  return Object.fromEntries(
    [...(redis.hashes.get(key) ?? [])].map(([field, value]) => [field, Number(value)]),
  );
}

beforeEach(() => {
  redis.hashes.clear();
  redis.isReady = true;
});

describe('playbackRetention', () => {
  it('reads the share of the media the first pass played, and whether it finished it', () => {
    expect(playbackRetention(30_000, 60_000)).toEqual({
      ratio: 0.5,
      completed: false,
      durationSec: 60,
    });
    expect(playbackRetention(55_000, 60_000)?.completed).toBe(true);
    // A long video watched to its last five seconds is finished.
    expect(playbackRetention(596_000, 600_000)?.completed).toBe(true);
  });

  it('is nothing without a length or without playback', () => {
    expect(playbackRetention(5_000, undefined)).toBeUndefined();
    expect(playbackRetention(5_000, 0)).toBeUndefined();
    expect(playbackRetention(0, 60_000)).toBeUndefined();
  });
});

describe('recordVideoRetention', () => {
  it('counts a viewer once per video, at their highest share, and a completion once', async () => {
    await recordVideoRetention({
      viewerId: 'a',
      postId: 'p',
      playedMs: 10_000,
      mediaDurationMs: 40_000,
    });
    await recordVideoRetention({
      viewerId: 'a',
      postId: 'p',
      playedMs: 40_000,
      mediaDurationMs: 40_000,
    });
    // A lower report later moves nothing.
    await recordVideoRetention({
      viewerId: 'a',
      postId: 'p',
      playedMs: 2_000,
      mediaDurationMs: 40_000,
    });
    expect(aggregate('video:ret:v1:p')).toEqual({ n: 1, ratioSum: 1, completed: 1 });

    await recordVideoRetention({
      viewerId: 'b',
      postId: 'p',
      playedMs: 10_000,
      mediaDurationMs: 40_000,
    });
    expect(aggregate('video:ret:v1:p')).toEqual({ n: 2, ratioSum: 1.25, completed: 1 });

    const stats = await getVideoRetentionStats(['p']);
    expect(stats.get('p')).toEqual({
      avgCompletionRatio: 0.625,
      completionRate: 0.5,
      sampleCount: 2,
    });
  });

  it("feeds the video's duration band and the all-videos prior with the same counts", async () => {
    await recordVideoRetention({
      viewerId: 'a',
      postId: 'short',
      playedMs: 20_000,
      mediaDurationMs: 20_000,
    });
    await recordVideoRetention({
      viewerId: 'a',
      postId: 'long',
      playedMs: 60_000,
      mediaDurationMs: 1_200_000,
    });
    expect(aggregate('video:ret:prior:v1:short')).toEqual({ n: 1, ratioSum: 1, completed: 1 });
    expect(aggregate('video:ret:prior:v1:long')).toEqual({ n: 1, ratioSum: 0.05 });
    expect(aggregate('video:ret:prior:v1:all')).toEqual({ n: 2, ratioSum: 1.05, completed: 1 });
  });

  it('still counts a view whose co-watch the history recorded first', async () => {
    await recordVideoWatchSignal({ viewerId: 'a', postId: 'p', positionSec: 30, durationSec: 40 });
    expect(redis.hashes.has('video:ret:v1:p')).toBe(false);

    await recordVideoRetention({
      viewerId: 'a',
      postId: 'p',
      playedMs: 30_000,
      mediaDurationMs: 40_000,
    });
    expect(aggregate('video:ret:v1:p')).toEqual({ n: 1, ratioSum: 0.75 });
    expect(redis.hashes.get('video:prog:v2:a')?.get('p')).toBe('0.75|0|1');
  });

  it('does not count a history position: a seek to the end is not a completion', async () => {
    await recordVideoWatchSignal({ viewerId: 'a', postId: 'p', positionSec: 40, durationSec: 40 });
    expect(redis.hashes.has('video:ret:v1:p')).toBe(false);
  });

  it('is a no-op without Redis', async () => {
    redis.isReady = false;
    await recordVideoRetention({
      viewerId: 'a',
      postId: 'p',
      playedMs: 30_000,
      mediaDurationMs: 40_000,
    });
    expect(redis.hashes.size).toBe(0);
  });
});

describe('getVideoRetentionPriors', () => {
  it('reads the defaults until a band has enough views, then the measured average', async () => {
    expect(await getVideoRetentionPriors()).toEqual(CONFIG.defaultPriors);

    const n = CONFIG.minPriorSamples;
    redis.hash('video:ret:prior:v1:short').set('n', String(n));
    redis.hash('video:ret:prior:v1:short').set('ratioSum', String(n * 0.7));
    redis.hash('video:ret:prior:v1:short').set('completed', String(n * 0.4));
    redis.hash('video:ret:prior:v1:long').set('n', String(n - 1));
    redis.hash('video:ret:prior:v1:long').set('ratioSum', String(n - 1));

    const priors = await getVideoRetentionPriors();
    expect(priors.short.ratio).toBeCloseTo(0.7, 10);
    expect(priors.short.completion).toBeCloseTo(0.4, 10);
    expect(priors.long).toEqual(CONFIG.defaultPriors.long);
  });
});

describe('videoRetentionBoost', () => {
  const PRIORS: VideoRetentionPriors = CONFIG.defaultPriors;
  const post = (durationSec?: number) => ({
    id: 'v',
    content: { media: [{ type: 'video', durationSec }] },
  });
  const boost = (stats: VideoRetentionStats | undefined, durationSec = 30) =>
    videoRetentionBoost(post(durationSec), stats ? new Map([['v', stats]]) : new Map(), PRIORS);
  const stats = (n: number, share: number, completion: number): VideoRetentionStats => ({
    sampleCount: n,
    avgCompletionRatio: share,
    completionRate: completion,
  });

  it('is exactly neutral for a video nobody watched yet: a new video is not buried', () => {
    expect(boost(undefined)).toBe(1);
    expect(videoRetentionBoost(post(30), undefined, undefined)).toBe(1);
  });

  it('is neutral for a video that keeps exactly what its band keeps', () => {
    const { ratio, completion } = PRIORS.short;
    expect(boost(stats(500, ratio, completion))).toBeCloseTo(1, 10);
  });

  it('moves with the evidence: a few strong views lift a little, many lift more', () => {
    const few = boost(stats(2, 1, 1));
    const many = boost(stats(40, 1, 1));
    expect(few).toBeGreaterThan(1);
    expect(many).toBeGreaterThan(few);
    expect(boost(stats(10_000, 1, 1))).toBe(CONFIG.max);
  });

  it('lowers a video its viewers leave, never below the floor', () => {
    const left = boost(stats(40, 0.05, 0));
    expect(left).toBeLessThan(1);
    expect(boost(stats(10_000, 0, 0))).toBe(CONFIG.min);
  });

  it("reads a video against its own band's prior", () => {
    // The same numbers are typical for a short video and strong for a long one.
    const { ratio, completion } = PRIORS.short;
    const asShort = boost(stats(100, ratio, completion), 30);
    const asLong = boost(stats(100, ratio, completion), 1_200);
    expect(asShort).toBeCloseTo(1, 10);
    expect(asLong).toBeGreaterThan(asShort);
  });
});
