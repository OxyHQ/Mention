/**
 * The tally's scripts and the two claim spaces on a REAL Redis. Runs when
 * `TEST_REDIS_URL` is set; CI has no Redis, so it is skipped there. It deletes
 * the keys it writes, so never point it at one that serves anything.
 */

import { createClient } from 'redis';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ client: undefined as unknown }));

vi.mock('../../../utils/redis', () => ({
  getRedisClient: () => state.client,
  reportRedisConnectionFailure: vi.fn(),
}));

import { claimOriginReads } from '../../../connectors/originEngagement/limits';
import {
  flushOriginTally,
  readOriginTally,
  resetOriginTally,
  TALLY_HOURS,
  tallyKey,
  tallyOrigin,
} from '../../../connectors/originEngagement/tally';
import { config } from '../../../config';

const redisUrl = process.env.TEST_REDIS_URL ?? '';
const suite = redisUrl ? describe : describe.skip;
const configured = config.federation.originTotals;
/** A source and host of this file's own: the suites share one Redis. */
const SOURCE = 'tally-test';
const HOST = 'tally.example';

suite('the origin tally and claim spaces on a real Redis', () => {
  let client: ReturnType<typeof createClient>;
  const hour = Math.floor(Date.now() / 3_600_000);
  const clear = async () => {
    await client.del([
      tallyKey(hour),
      tallyKey(hour + 1),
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
    resetOriginTally();
    await clear();
  });

  afterAll(async () => {
    await clear();
    await client.quit();
  });

  it('adds up with its real scripts, under a key that expires', async () => {
    tallyOrigin('view', SOURCE, 'created', 2);
    await flushOriginTally();
    tallyOrigin('view', SOURCE, 'created', 3);

    const tally = await readOriginTally();

    const field = `${configured}:view:${SOURCE}:created`;
    expect((tally?.currentHour[field] ?? 0) + (tally?.previousHour[field] ?? 0)).toBe(5);
    expect(await client.ttl(tallyKey(Math.floor(Date.now() / 3_600_000)))).toBeGreaterThan(
      TALLY_HOURS * 3600,
    );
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
    config.federation.originTotals = configured;
  });
});
