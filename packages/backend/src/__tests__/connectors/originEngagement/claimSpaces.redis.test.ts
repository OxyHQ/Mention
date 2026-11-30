/**
 * The two claim spaces on a REAL Redis. Runs when `TEST_REDIS_URL` is set; CI has
 * no Redis, so it is skipped there. It deletes the keys it writes, so never point
 * it at one that serves anything.
 */

import { createClient } from 'redis';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ client: undefined as unknown }));

vi.mock('../../../utils/redis', () => ({
  getRedisClient: () => state.client,
  reportRedisConnectionFailure: vi.fn(),
}));

import { claimOriginReads } from '../../../connectors/originEngagement/limits';
import { config } from '../../../config';

const redisUrl = process.env.TEST_REDIS_URL ?? '';
const suite = redisUrl ? describe : describe.skip;
const configured = config.federation.originTotals;
/** A host of this file's own: the suites share one Redis. */
const HOST = 'claim-spaces.example';

suite('the claim spaces on a real Redis', () => {
  let client: ReturnType<typeof createClient>;
  const clear = async () => {
    await client.del([
      `engagement:origin:v3:rate:host:${HOST}`,
      'engagement:origin:v3:shadow:two-spaces',
      'engagement:origin:v3:read:two-spaces',
    ]);
  };

  beforeAll(async () => {
    client = createClient({ url: redisUrl, RESP: 2 });
    await client.connect();
    state.client = client;
  });

  beforeEach(async () => {
    config.federation.originTotals = configured;
    await clear();
  });

  afterAll(async () => {
    config.federation.originTotals = configured;
    await clear();
    await client.quit();
  });

  it('lets an enforced read claim what a shadow measurement claimed', async () => {
    const claim = () =>
      claimOriginReads({
        source: 'activitypub',
        host: HOST,
        posts: [{ postId: 'two-spaces', intervalMs: 60_000 }],
      });
    config.federation.originTotals = 'shadow';
    await expect(claim()).resolves.toMatchObject({ claimed: [0] });
    config.federation.originTotals = 'enforce';
    await expect(claim()).resolves.toMatchObject({ claimed: [0] });
    await expect(claim()).resolves.toMatchObject({ claimed: [] });
  });
});
