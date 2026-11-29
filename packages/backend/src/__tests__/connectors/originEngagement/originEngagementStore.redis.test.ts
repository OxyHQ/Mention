/**
 * The scripts that bound the origin totals, against a REAL Redis: every limit is
 * decided there, so a fake would only restate it. Runs when `TEST_REDIS_URL` is
 * set; CI has no Redis, so it is skipped there. It deletes the feature's own keys
 * on that server, so never point it at one that serves anything.
 */

import { createClient } from 'redis';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ client: undefined as unknown }));

vi.mock('../../../utils/redis', () => ({
  getRedisClient: () => state.client,
  reportRedisConnectionFailure: vi.fn(),
}));

import {
  adjustOriginCount,
  backOffOriginHost,
  BYTES_PER_POST_KEY,
  CLAIMS_PER_HOUR,
  claimOriginReads,
  MAX_LIVE_POST_KEYS,
  originKeys,
  readOriginRecords,
  releaseOriginClaims,
  REQUESTS_PER_MINUTE,
  SNAPSHOT_TTL_MS,
  WORST_CASE_BYTES,
  writeOriginSnapshot,
} from '../../../connectors/originEngagement/store';

const redisUrl = process.env.TEST_REDIS_URL ?? '';
const suite = redisUrl ? describe : describe.skip;

const HOUR = 60 * 60 * 1000;
const due = (postId: string) => ({ postId, intervalMs: HOUR });
const claim = (ids: string[], host = 'a.example') =>
  claimOriginReads({ network: 'activitypub', host, posts: ids.map(due) });

suite('origin totals on a real Redis', () => {
  let client: ReturnType<typeof createClient>;
  const used = async (key: string) => Number((await client.get(key)) ?? 0);

  beforeAll(async () => {
    client = createClient({ url: redisUrl, RESP: 2 });
    await client.connect();
    state.client = client;
  });

  beforeEach(async () => {
    const keys = await client.keys('engagement:origin:*');
    if (keys.length > 0) await client.del(keys);
  });

  afterAll(async () => {
    const keys = await client.keys('engagement:origin:*');
    if (keys.length > 0) await client.del(keys);
    await client.quit();
  });

  it('claims a post once per interval, under one key that expires', async () => {
    await expect(claim(['p1'])).resolves.toMatchObject({ status: 'ok', claimed: [0] });
    await expect(claim(['p1'])).resolves.toMatchObject({ status: 'ok', claimed: [] });

    const ttl = await client.pTTL(originKeys.post('p1'));
    expect(ttl).toBeGreaterThan(SNAPSHOT_TTL_MS - 5_000);
    expect(ttl).toBeLessThanOrEqual(SNAPSHOT_TTL_MS);
    // The claim that found nothing due spent nothing.
    expect(await used(originKeys.hostRate('a.example'))).toBe(1);
    expect(await used(originKeys.allowance)).toBe(1);
  });

  it('spends one request and one allowance unit per post of a batch', async () => {
    const posts = ['b1', 'b2', 'b3'].map(due);
    await expect(
      claimOriginReads({ network: 'bluesky', host: 'bluesky', posts }),
    ).resolves.toMatchObject({ claimed: [0, 1, 2] });
    expect(await used(originKeys.networkRate('bluesky'))).toBe(1);
    expect(await used(originKeys.allowance)).toBe(3);
  });

  it('holds one server, and all servers together, to their requests a minute', async () => {
    const { perHost, perNetwork } = REQUESTS_PER_MINUTE.activitypub;
    for (let index = 0; index < perHost; index += 1) await claim([`h${index}`]);
    await expect(claim(['h-over'])).resolves.toEqual({ status: 'host-rate' });
    expect(await client.exists(originKeys.post('h-over'))).toBe(0);

    for (let index = perHost; index < perNetwork; index += 1) {
      await expect(claim([`n${index}`], `host${index}.example`)).resolves.toMatchObject({
        status: 'ok',
      });
    }
    await expect(claim(['n-over'], 'fresh.example')).resolves.toEqual({ status: 'network-rate' });
    expect(await client.pTTL(originKeys.hostRate('a.example'))).toBeLessThanOrEqual(60_000);
  });

  it('never claims past the hourly allowance', async () => {
    await client.set(originKeys.allowance, String(CLAIMS_PER_HOUR - 2), { PX: HOUR });
    await expect(claim(['a1', 'a2', 'a3', 'a4'])).resolves.toMatchObject({ claimed: [0, 1] });
    await expect(claim(['a5'], 'b.example')).resolves.toEqual({ status: 'allowance' });
    expect(await client.keys(originKeys.post('*'))).toHaveLength(2);
    expect(await used(originKeys.allowance)).toBe(CLAIMS_PER_HOUR);
  });

  it('leaves a backed-off host alone', async () => {
    await backOffOriginHost('a.example', 120);
    await expect(claim(['x1'])).resolves.toEqual({ status: 'backoff' });
    await expect(claim(['x1'], 'b.example')).resolves.toMatchObject({ status: 'ok' });
    expect(await client.ttl(originKeys.backoff('a.example'))).toBeLessThanOrEqual(120);
  });

  it('gives a failed claim back, with its allowance', async () => {
    const held = await claim(['r1']);
    if (held.status !== 'ok') throw new Error(held.status);
    await releaseOriginClaims(['r1'], held.claimedAt);
    expect(await client.exists(originKeys.post('r1'))).toBe(0);
    expect(await used(originKeys.allowance)).toBe(0);
    await expect(claim(['r1'])).resolves.toMatchObject({ claimed: [0] });
  });

  it('keeps earlier totals when a later read fails, and makes the post due again', async () => {
    const fetchedAt = Date.now() - 2 * HOUR;
    await client.set(
      originKeys.post('r2'),
      JSON.stringify({ a: fetchedAt, f: fetchedAt, n: 'activitypub', likes: 5 }),
      { PX: HOUR },
    );
    const held = await claim(['r2']);
    if (held.status !== 'ok') throw new Error(held.status);
    await releaseOriginClaims(['r2'], held.claimedAt);

    expect((await readOriginRecords(['r2'])).get('r2')).toEqual({
      attemptedAt: fetchedAt,
      snapshot: { network: 'activitypub', fetchedAt, likes: 5 },
    });
    await expect(claim(['r2'])).resolves.toMatchObject({ claimed: [0] });
  });

  it("stores an answer under the claim's expiry, and never creates a key", async () => {
    await claim(['w1']);
    await client.pExpire(originKeys.post('w1'), 10_000);
    const snapshot = { network: 'activitypub' as const, fetchedAt: Date.now(), likes: 36561 };
    await writeOriginSnapshot('w1', snapshot);
    await writeOriginSnapshot('never-claimed', snapshot);

    const record = (await readOriginRecords(['w1'])).get('w1');
    expect(record?.snapshot).toEqual(snapshot);
    expect(record?.attemptedAt).toBeGreaterThan(0);
    expect(await client.pTTL(originKeys.post('w1'))).toBeLessThanOrEqual(10_000);
    expect(await client.exists(originKeys.post('never-claimed'))).toBe(0);
  });

  it('moves a held ActivityPub total, and only that', async () => {
    const at = Date.now();
    await claim(['ap', 'bsky']);
    await writeOriginSnapshot('ap', { network: 'activitypub', fetchedAt: at, likes: 0 });
    await writeOriginSnapshot('bsky', { network: 'bluesky', fetchedAt: at, likes: 7 });

    // Zero is a held total; an absent one stays absent.
    await adjustOriginCount('ap', 'likes', -1);
    await adjustOriginCount('ap', 'likes', 1);
    await adjustOriginCount('ap', 'reposts', 1);
    await adjustOriginCount('bsky', 'likes', 1);

    const records = await readOriginRecords(['ap', 'bsky']);
    expect(records.get('ap')?.snapshot).toEqual({
      network: 'activitypub',
      fetchedAt: at,
      likes: 1,
    });
    expect(records.get('bsky')?.snapshot?.likes).toBe(7);
  });

  it('stays within its documented memory in the worst case', async () => {
    const postId = '01a1ce3d-e7f8-7cfb-885b-1d71ab641c17';
    await claim([postId]);
    const most = 2_147_483_647;
    await writeOriginSnapshot(postId, {
      network: 'activitypub',
      fetchedAt: Date.now(),
      likes: most,
      reposts: most,
      replies: most,
      quotes: most,
    });
    const host = `${'a'.repeat(50)}.example`;
    await backOffOriginHost(host, 6 * 60 * 60);

    const perPost = Number(await client.memoryUsage(originKeys.post(postId)));
    const perBackoff = Number(await client.memoryUsage(originKeys.backoff(host)));
    expect(perPost).toBeLessThanOrEqual(BYTES_PER_POST_KEY);
    expect(perBackoff).toBeLessThanOrEqual(128 + 32);
    const requestsPerMinute = Object.values(REQUESTS_PER_MINUTE).reduce(
      (sum, limits) => sum + limits.perNetwork,
      0,
    );
    expect(
      MAX_LIVE_POST_KEYS * BYTES_PER_POST_KEY + requestsPerMinute * 360 * 160,
    ).toBeLessThanOrEqual(WORST_CASE_BYTES);
  });
});
