/**
 * What the queue does with what Redis and a server answer. The limits themselves
 * are Redis scripts (`originEngagementStore.redis.test.ts`); here the store and
 * the providers are mocked and the queue is the real one.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  claim: vi.fn(),
  release: vi.fn(),
  write: vi.fn(),
  backOff: vi.fn(),
  bluesky: vi.fn(),
  x: vi.fn(),
  activitypub: vi.fn(),
}));

vi.mock('../../../connectors/originEngagement/store', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../connectors/originEngagement/store')>()),
  claimOriginReads: state.claim,
  releaseOriginClaims: state.release,
  writeOriginSnapshot: state.write,
  backOffOriginHost: state.backOff,
}));
vi.mock('../../../connectors/originEngagement/counts', () => ({
  BLUESKY_BATCH: 25,
  fetchBlueskyCounts: state.bluesky,
  fetchXCounts: state.x,
  fetchActivityPubCounts: state.activitypub,
}));
vi.mock('../../../connectors/activitypub/mastodonPublicStatuses', () => ({
  retryAfterSeconds: (value: string | undefined) => Number(value ?? 900),
}));

import {
  originRefreshIdle,
  requestOriginRefresh,
  resetOriginRefresh,
  type OriginRefreshJob,
} from '../../../connectors/originEngagement/refresh';
import { refreshIntervalMs } from '../../../connectors/originEngagement/store';

const NOW = Date.now();
const CLAIMED_AT = 1_000;
const bluesky = (postId: string): OriginRefreshJob => ({
  postId,
  createdAt: NOW,
  priority: false,
  target: { network: 'bluesky', uri: `at://${postId}`, host: 'bluesky' },
});
const remote = (postId: string, host = 'a.example'): OriginRefreshJob => ({
  postId,
  createdAt: NOW,
  priority: false,
  target: { network: 'activitypub', uri: `https://${host}/${postId}`, host },
});

async function drain(jobs: OriginRefreshJob[]): Promise<void> {
  requestOriginRefresh(jobs);
  // Workers start a macrotask later.
  await new Promise((resolve) => setImmediate(resolve));
  await originRefreshIdle();
}

beforeEach(async () => {
  await originRefreshIdle();
  resetOriginRefresh();
  vi.resetAllMocks();
  state.claim.mockImplementation(async ({ posts }: { posts: unknown[] }) => ({
    status: 'ok',
    claimed: posts.map((_, index) => index),
    claimedAt: CLAIMED_AT,
  }));
  state.bluesky.mockImplementation(async (uris: string[]) => ({
    kind: 'ok',
    counts: new Map(uris.map((uri) => [uri, { likes: 10 }])),
  }));
  state.activitypub.mockResolvedValue({ kind: 'ok', counts: { likes: 2 } });
});

describe('origin totals refresh', () => {
  it('reads Bluesky posts 25 to a request and stores what each has', async () => {
    await drain(Array.from({ length: 30 }, (_, index) => bluesky(`b${index}`)));
    expect(state.bluesky.mock.calls.map(([uris]) => uris.length)).toEqual([25, 5]);
    expect(state.write).toHaveBeenCalledTimes(30);
    expect(state.write).toHaveBeenCalledWith(
      'b29',
      expect.objectContaining({ network: 'bluesky', likes: 10 }),
    );
  });

  it('asks for the claim with each post own interval', async () => {
    await drain([remote('one')]);
    expect(state.claim).toHaveBeenCalledWith({
      network: 'activitypub',
      host: 'a.example',
      posts: [{ postId: 'one', intervalMs: refreshIntervalMs(NOW) }],
    });
  });

  it('reads only what it was given', async () => {
    state.claim.mockResolvedValue({ status: 'ok', claimed: [1], claimedAt: CLAIMED_AT });
    await drain([bluesky('held-elsewhere'), bluesky('mine')]);
    expect(state.bluesky).toHaveBeenCalledWith(['at://mine']);
  });

  it.each(['backoff', 'host-rate', 'network-rate', 'allowance', 'unavailable'] as const)(
    'reads nothing on "%s", and stops asking for a while',
    async (status) => {
      state.claim.mockResolvedValue({ status });
      await drain([remote('one')]);
      await drain([remote('two')]);
      expect(state.claim).toHaveBeenCalledTimes(1);
      expect(state.activitypub).not.toHaveBeenCalled();
    },
  );

  it('still asks about another server while one is paused', async () => {
    state.claim.mockResolvedValueOnce({ status: 'host-rate' });
    await drain([remote('one')]);
    await drain([remote('two', 'b.example')]);
    expect(state.activitypub).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ kind: 'status', status: 429, retryAfter: '300' }, 300],
    [{ kind: 'status', status: 503 }, 900],
    [{ kind: 'status', status: 500 }, 300],
  ])('rests the host and gives the claim back on %o', async (failure, seconds) => {
    state.activitypub.mockResolvedValue(failure);
    await drain([remote('one')]);
    expect(state.backOff).toHaveBeenCalledWith('a.example', seconds);
    expect(state.release).toHaveBeenCalledWith(['one'], CLAIMED_AT);
  });

  it('gives the claim back, and blames nobody, when there is no answer', async () => {
    state.activitypub.mockResolvedValue({ kind: 'unreachable' });
    await drain([remote('one')]);
    expect(state.backOff).not.toHaveBeenCalled();
    expect(state.release).toHaveBeenCalledWith(['one'], CLAIMED_AT);
  });

  it.each([
    { kind: 'status', status: 401 },
    { kind: 'status', status: 403 },
    { kind: 'status', status: 404 },
    { kind: 'status', status: 302 },
    { kind: 'unusable' },
  ])('keeps the claim and rests nothing on %o: it is about one post', async (failure) => {
    state.activitypub.mockResolvedValue(failure);
    await drain([remote('one')]);
    expect(state.backOff).not.toHaveBeenCalled();
    expect(state.release).not.toHaveBeenCalled();
    expect(state.write).not.toHaveBeenCalled();
  });

  it('gives a whole failed batch back', async () => {
    state.bluesky.mockResolvedValue({ kind: 'unreachable' });
    await drain([bluesky('one'), bluesky('two')]);
    expect(state.release).toHaveBeenCalledWith(['one', 'two'], CLAIMED_AT);
  });

  it('gives the claim back when a read throws, and carries on', async () => {
    state.activitypub.mockRejectedValueOnce(new Error('boom'));
    await drain([remote('bad', 'bad.example'), remote('good')]);
    expect(state.release).toHaveBeenCalledWith(['bad'], CLAIMED_AT);
    expect(state.write).toHaveBeenCalledWith('good', expect.objectContaining({ likes: 2 }));
  });

  it('refreshes a young post sooner than an old one', () => {
    const day = 24 * 60 * 60 * 1000;
    expect(refreshIntervalMs(NOW, NOW)).toBeLessThan(refreshIntervalMs(NOW - 2 * day, NOW));
    expect(refreshIntervalMs(NOW - 30 * day, NOW)).toBe(day);
  });
});
