/**
 * The scripts that bound the view refresh, against a REAL Redis: every limit is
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
  backOffOriginHost,
  BYTES_PER_POST_KEY,
  CLAIMS_PER_HOUR,
  claimOriginReads,
  LIST_READS_PER_HOUR,
  LIST_READS_PER_PERSON_PER_HOUR,
  LIST_REQUESTS_PER_MINUTE,
  MAX_CLAIM_TTL_MS,
  MAX_LIVE_POST_KEYS,
  originKeys,
  releaseOriginClaims,
  REQUESTS_PER_MINUTE,
  WORST_CASE_BYTES,
} from '../../../connectors/originEngagement/limits';
import { refreshIntervalMs } from '../../../connectors/originEngagement/record';

const redisUrl = process.env.TEST_REDIS_URL ?? '';
const suite = redisUrl ? describe : describe.skip;

const HOUR = 60 * 60 * 1000;
const due = (postId: string) => ({ postId, intervalMs: HOUR });
const claim = (ids: string[], host = 'a.example') =>
  claimOriginReads({ source: 'activitypub', host, posts: ids.map(due) });

suite('origin refresh limits on a real Redis', () => {
  let client: ReturnType<typeof createClient>;
  const used = async (key: string) => Number((await client.get(key)) ?? 0);
  const clear = async () => {
    const keys = await client.keys('engagement:origin:*');
    if (keys.length > 0) await client.del(keys);
  };

  beforeAll(async () => {
    client = createClient({ url: redisUrl, RESP: 2 });
    await client.connect();
    state.client = client;
  });

  beforeEach(clear);

  afterAll(async () => {
    await clear();
    await client.quit();
  });

  it('claims a post once per interval, under one key that expires', async () => {
    await expect(claim(['p1'])).resolves.toMatchObject({ status: 'ok', claimed: [0] });
    await expect(claim(['p1'])).resolves.toMatchObject({ status: 'ok', claimed: [] });

    const ttl = await client.pTTL(originKeys.post('p1'));
    expect(ttl).toBeGreaterThan(HOUR - 5_000);
    expect(ttl).toBeLessThanOrEqual(HOUR);
    // The claim that found nothing due spent nothing.
    expect(await used(originKeys.hostRate('a.example'))).toBe(1);
    expect(await used(originKeys.allowance)).toBe(1);
  });

  it('never keeps a claim longer than the bound the key count rests on', async () => {
    await claimOriginReads({
      source: 'activitypub',
      host: 'a.example',
      posts: [{ postId: 'old', intervalMs: 30 * 24 * HOUR }],
    });
    expect(await client.pTTL(originKeys.post('old'))).toBeLessThanOrEqual(MAX_CLAIM_TTL_MS);
    expect(refreshIntervalMs(0)).toBeLessThanOrEqual(MAX_CLAIM_TTL_MS);
  });

  it('spends one request and one allowance unit per post of a batch', async () => {
    await expect(
      claimOriginReads({ source: 'atproto', host: 'bluesky', posts: ['a', 'b', 'c'].map(due) }),
    ).resolves.toMatchObject({ claimed: [0, 1, 2] });
    expect(await used(originKeys.networkRate('atproto'))).toBe(1);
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
    await expect(claim(['a', 'b', 'c'])).resolves.toMatchObject({ claimed: [0, 1] });
    await expect(claim(['d'], 'other.example')).resolves.toEqual({ status: 'allowance' });
    expect(await client.exists(originKeys.post('d'))).toBe(0);
    expect(await used(originKeys.allowance)).toBe(CLAIMS_PER_HOUR);
  });

  it('rests a host for every claim until the backoff expires', async () => {
    await backOffOriginHost('a.example', 120);
    await expect(claim(['p'])).resolves.toEqual({ status: 'backoff' });
    expect(await client.ttl(originKeys.backoff('a.example'))).toBeLessThanOrEqual(120);
    await expect(claim(['p'], 'b.example')).resolves.toMatchObject({ status: 'ok' });
  });

  it('gives back only the claim it took, and its share of the allowance', async () => {
    const first = await claim(['p', 'q']);
    if (first.status !== 'ok') throw new Error('expected a claim');
    await releaseOriginClaims(['p'], first.claimedAt - 1);
    expect(await client.exists(originKeys.post('p'))).toBe(1);

    await releaseOriginClaims(['p'], first.claimedAt);
    expect(await client.exists(originKeys.post('p'))).toBe(0);
    expect(await client.exists(originKeys.post('q'))).toBe(1);
    expect(await used(originKeys.allowance)).toBe(1);
  });

  const list = (
    id: string,
    options: { host?: string; person?: string; budget?: 'list' | 'list-shadow' } = {},
  ) =>
    claimOriginReads({
      budget: options.budget ?? 'list',
      person: options.person,
      source: 'activitypub',
      host: options.host ?? 'a.example',
      posts: [due(id)],
    });

  it('gives lists a pace of their own: neither side can spend what is the other’s', async () => {
    const view = REQUESTS_PER_MINUTE.activitypub.perHost;
    const lists = LIST_REQUESTS_PER_MINUTE.activitypub.perHost;
    for (let index = 0; index < lists; index += 1) {
      await expect(list(`l${index}`)).resolves.toMatchObject({ claimed: [0] });
    }
    await expect(list('l-over')).resolves.toEqual({ status: 'host-rate' });
    // The view refresh still has the whole of its own share, and no more.
    for (let index = 0; index < view; index += 1) {
      await expect(claim([`v${index}`])).resolves.toMatchObject({ claimed: [0] });
    }
    await expect(claim(['v-over'])).resolves.toEqual({ status: 'host-rate' });
    expect(await used(originKeys.hostRate('a.example'))).toBe(view);
    expect(await used(originKeys.list.hostRate('a.example'))).toBe(lists);
    expect(await used(originKeys.allowance)).toBe(view);
    expect(await used(originKeys.list.allowance)).toBe(lists);
    expect(await client.exists(originKeys.list.claim('l0'))).toBe(1);
    expect(await client.exists(originKeys.post('l0'))).toBe(0);
  });

  it('measures a list in shadow without spending anything a real read counts', async () => {
    const shadow = (id: string) => list(id, { budget: 'list-shadow', person: 'someone' });
    for (let index = 0; index < LIST_REQUESTS_PER_MINUTE.activitypub.perHost; index += 1) {
      await shadow(`s${index}`);
    }
    await expect(shadow('s-over')).resolves.toEqual({ status: 'host-rate' });

    await expect(claim(['v'])).resolves.toMatchObject({ claimed: [0] });
    await expect(list('l', { person: 'someone' })).resolves.toMatchObject({ claimed: [0] });
    for (const key of [
      originKeys.hostRate('a.example'),
      originKeys.networkRate('activitypub'),
      originKeys.allowance,
      originKeys.list.hostRate('a.example'),
      originKeys.list.networkRate('activitypub'),
      originKeys.list.allowance,
      originKeys.list.person('someone'),
    ]) {
      expect(await used(key)).toBe(1);
    }
  });

  it('bounds what one person can spend of everybody’s hour', async () => {
    // Different hosts, so only the person's bound is in the way.
    for (let index = 0; index < LIST_READS_PER_PERSON_PER_HOUR; index += 1) {
      await client.del(originKeys.list.networkRate('activitypub'));
      await expect(
        list(`p${index}`, { host: `h${index}.example`, person: 'busy' }),
      ).resolves.toMatchObject({ claimed: [0] });
    }
    await expect(list('p-over', { host: 'new.example', person: 'busy' })).resolves.toEqual({
      status: 'person',
    });
    expect(await client.exists(originKeys.list.claim('p-over'))).toBe(0);
    await expect(
      list('q', { host: 'new.example', person: 'somebody-else' }),
    ).resolves.toMatchObject({ claimed: [0] });
    expect(await client.pTTL(originKeys.list.person('busy'))).toBeLessThanOrEqual(HOUR);
    expect(LIST_READS_PER_PERSON_PER_HOUR * 10).toBeLessThanOrEqual(LIST_READS_PER_HOUR);
  });

  it('never reads a list past its hourly allowance, and gives a released claim back', async () => {
    await client.set(originKeys.list.allowance, String(LIST_READS_PER_HOUR - 1), { PX: HOUR });
    const taken = await list('last', { person: 'p' });
    if (taken.status !== 'ok') throw new Error('expected a claim');
    await expect(list('over', { host: 'b.example' })).resolves.toEqual({ status: 'allowance' });

    await releaseOriginClaims(['last'], taken.claimedAt, 'list', { person: 'p' });
    expect(await client.exists(originKeys.list.claim('last'))).toBe(0);
    expect(await used(originKeys.list.allowance)).toBe(LIST_READS_PER_HOUR - 1);
    expect(await used(originKeys.list.person('p'))).toBe(0);
    // The request was made: its place in the minute stays spent.
    expect(await used(originKeys.list.hostRate('a.example'))).toBe(1);
  });

  it('gives the request back too when none was sent', async () => {
    const taken = await list('unsent', { person: 'p' });
    if (taken.status !== 'ok') throw new Error('expected a claim');

    await releaseOriginClaims(['unsent'], taken.claimedAt, 'list', {
      person: 'p',
      unsent: { source: 'activitypub', host: 'a.example' },
    });

    for (const key of [
      originKeys.list.hostRate('a.example'),
      originKeys.list.networkRate('activitypub'),
      originKeys.list.allowance,
      originKeys.list.person('p'),
    ]) {
      expect(await used(key)).toBe(0);
    }
  });

  it('rests a host for lists, shadow lists and refreshes alike', async () => {
    await backOffOriginHost('a.example', 60);
    await expect(list('p')).resolves.toEqual({ status: 'backoff' });
    await expect(list('p', { budget: 'list-shadow' })).resolves.toEqual({ status: 'backoff' });
    await expect(claim(['p'])).resolves.toEqual({ status: 'backoff' });
  });

  it('answers unavailable, claiming nothing, without a ready client', async () => {
    state.client = { isReady: false };
    await expect(claim(['p'])).resolves.toEqual({ status: 'unavailable' });
    state.client = client;
    expect(await client.exists(originKeys.post('p'))).toBe(0);
  });

  it('keeps a post key, and so the whole feature, inside its bound', async () => {
    const postId = '01a1ce3d-e7f8-7cfb-885b-1d71ab641c17';
    await claim([postId]);
    const bytes = Number(await client.sendCommand(['MEMORY', 'USAGE', originKeys.post(postId)]));
    console.log(`origin claim key: ${bytes} B by MEMORY USAGE`);
    expect(bytes).toBeLessThanOrEqual(BYTES_PER_POST_KEY);
    const requestsPerMinute = [REQUESTS_PER_MINUTE, LIST_REQUESTS_PER_MINUTE]
      .flatMap((limits) => Object.values(limits))
      .reduce((total, limit) => total + limit.perNetwork, 0);
    expect(requestsPerMinute).toBe(68);
    const backoffs = requestsPerMinute * 60 * 6 * 160;
    const lists = LIST_READS_PER_HOUR * (MAX_CLAIM_TTL_MS / HOUR + 1) * 200;
    // Shadow claims (5 minutes) and per-person counters (an hour).
    const shortLived = 2 * (2 * LIST_READS_PER_HOUR) * 200;
    expect(
      MAX_LIVE_POST_KEYS * BYTES_PER_POST_KEY + backoffs + lists + shortLived,
    ).toBeLessThanOrEqual(WORST_CASE_BYTES);
  });
});
