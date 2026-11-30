/**
 * The view refresh: what it asks the claim for, what each answer of a server does
 * to the claim and to the stored row, and what each mode sends. The limits
 * themselves are Redis scripts (`limits.redis.test.ts`), so they are mocked here,
 * as are the three providers; the rows are real.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  claim: vi.fn(),
  release: vi.fn(),
  backOff: vi.fn(),
  bluesky: vi.fn(),
  x: vi.fn(),
  activitypub: vi.fn(),
}));

vi.mock('../../../connectors/originEngagement/limits', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../connectors/originEngagement/limits')>()),
  claimOriginReads: state.claim,
  releaseOriginClaims: state.release,
  backOffOriginHost: state.backOff,
}));
vi.mock('../../../connectors/originEngagement/fetch', () => ({
  BLUESKY_BATCH: 25,
  fetchBlueskyCounts: state.bluesky,
  fetchXCounts: state.x,
  fetchActivityPubCounts: state.activitypub,
}));

import { eq } from 'drizzle-orm';
import {
  MAX_PENDING_REFRESHES,
  originRefreshIdle,
  refreshViewedOriginTotals,
  resetOriginRefresh,
  type ViewedPost,
} from '../../../connectors/originEngagement/refresh';
import { refreshIntervalMs } from '../../../connectors/originEngagement/record';
import { config } from '../../../config';
import { closePostgres, connectPostgres, getDb } from '../../../db/postgres';
import { postOriginEngagement } from '../../../db/schema/engagement';
import { clearFederationScope, federationScope, seedPost } from '../../helpers/federationFixtures';

const scope = federationScope('origin-totals-refresh');
const configured = config.federation.originTotals;
const CLAIMED_AT = 1_000;
const HOUR = 60 * 60_000;
const NOW = new Date();

async function viewed(activityId: string): Promise<ViewedPost & { id: string }> {
  return seedPost(scope, { federation: { activityId }, createdAt: NOW });
}
const unique = () => `${Date.now()}${Math.floor(Math.random() * 100_000)}`;
const bluesky = () => viewed(`at://did:plc:abc/app.bsky.feed.post/${unique()}`);
const remote = (host = 'a.example') => viewed(`https://${host}/notes/${unique()}`);
const tweet = () => viewed(`https://bird.makeup/users/nasa/statuses/${unique()}`);

async function rowOf(postId: string) {
  const [row] = await getDb()
    .select()
    .from(postOriginEngagement)
    .where(eq(postOriginEngagement.postId, postId));
  return row;
}

async function stored(postId: string, observedAt: Date): Promise<void> {
  await getDb()
    .insert(postOriginEngagement)
    .values({ postId, source: 'activitypub', likes: 10, reposts: 4, observedAt });
}

async function view(posts: ViewedPost[], priority = false): Promise<void> {
  refreshViewedOriginTotals(posts, { priority });
  // Workers start a macrotask later.
  await new Promise((resolve) => setImmediate(resolve));
  await originRefreshIdle();
}

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(() => {
  config.federation.originTotals = 'enforce';
  resetOriginRefresh();
  state.claim.mockImplementation(async ({ posts }: { posts: unknown[] }) => ({
    status: 'ok',
    claimed: posts.map((_, index) => index),
    claimedAt: CLAIMED_AT,
  }));
  state.bluesky.mockImplementation(async (uris: string[]) => ({
    kind: 'ok',
    counts: new Map(uris.map((uri) => [uri, { likes: 10 }])),
  }));
  state.activitypub.mockResolvedValue({ kind: 'ok', counts: { likes: 12 } });
  state.x.mockResolvedValue({ kind: 'ok', counts: { likes: 3 } });
});

afterEach(async () => {
  await originRefreshIdle();
  config.federation.originTotals = configured;
  for (const mock of Object.values(state)) mock.mockReset();
  await clearFederationScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

describe('the view refresh', () => {
  it('does nothing at all when off', async () => {
    config.federation.originTotals = 'off';
    await view([await remote()]);
    expect(state.claim).not.toHaveBeenCalled();
  });

  it('takes the claim in shadow, and sends and writes nothing', async () => {
    config.federation.originTotals = 'shadow';
    const post = await remote();
    await view([post]);
    expect(state.claim).toHaveBeenCalledTimes(1);
    expect(state.activitypub).not.toHaveBeenCalled();
    expect(await rowOf(post.id)).toBeUndefined();
  });

  it('reads each network and stores what it answers', async () => {
    const posts = [await bluesky(), await remote(), await tweet()];
    await view(posts);
    await expect(
      Promise.all(posts.map(async (post) => (await rowOf(post.id))?.likes)),
    ).resolves.toEqual([10, 12, 3]);
  });

  it('asks nothing about a native, private or boost post', async () => {
    const federation = { activityId: 'https://a.example/notes/1' };
    await view([
      { id: 'native', visibility: 'public', status: 'published' },
      { id: 'private', visibility: 'followers_only', status: 'published', federation },
      { id: 'boost', visibility: 'public', status: 'published', boostOf: 'x', federation },
    ]);
    expect(state.claim).not.toHaveBeenCalled();
  });

  it('asks the AppView once, so a request is what a budget counted', async () => {
    await view([await bluesky()]);
    expect(state.bluesky.mock.calls[0][1]).toEqual({ attempts: 1 });
  });

  it('reads Bluesky posts 25 to a request', async () => {
    const posts = Array.from({ length: 30 }, (_, index) => ({
      id: `unheld-${index}`,
      visibility: 'public',
      status: 'published',
      createdAt: NOW,
      federation: { activityId: `at://did:plc:abc/app.bsky.feed.post/${index}` },
    }));
    await view(posts);
    // Two workers take them, in either order.
    expect(state.bluesky.mock.calls.map(([uris]) => uris.length).sort()).toEqual([25, 5].sort());
  });

  it('asks for the claim with each post’s own interval', async () => {
    const post = await remote();
    await view([post]);
    expect(state.claim).toHaveBeenCalledWith({
      source: 'activitypub',
      host: 'a.example',
      posts: [{ postId: post.id, intervalMs: refreshIntervalMs(NOW.getTime()) }],
    });
  });

  it('sends no request for a row written within the interval', async () => {
    const post = await remote();
    await stored(post.id, new Date());
    await view([post]);
    expect(state.activitypub).not.toHaveBeenCalled();
  });

  it('refreshes an older row, keeping what the answer does not carry', async () => {
    const post = await remote();
    await stored(post.id, new Date(Date.now() - 2 * HOUR));
    await view([post]);
    expect(await rowOf(post.id)).toMatchObject({ likes: 12, reposts: 4 });
  });

  it('counts a post Bluesky no longer returns, erasing nothing', async () => {
    const post = await bluesky();
    await stored(post.id, new Date(Date.now() - 2 * HOUR));
    state.bluesky.mockResolvedValue({ kind: 'ok', counts: new Map() });
    await view([post]);
    expect(await rowOf(post.id)).toMatchObject({ likes: 10, reposts: 4, missCount: 1 });
  });

  it.each([404, 410])('counts an ActivityPub %i as a miss', async (status) => {
    const post = await remote();
    await stored(post.id, new Date(Date.now() - 2 * HOUR));
    state.activitypub.mockResolvedValue({ kind: 'status', status });
    await view([post]);
    expect(await rowOf(post.id)).toMatchObject({ likes: 10, missCount: 1 });
    expect(state.release).not.toHaveBeenCalled();
  });

  it('does not read an FxTwitter 404 as a miss', async () => {
    const post = await tweet();
    await stored(post.id, new Date(Date.now() - 2 * HOUR));
    state.x.mockResolvedValue({ kind: 'status', status: 404 });
    await view([post]);
    expect((await rowOf(post.id))?.missCount).toBe(0);
  });

  it.each(['backoff', 'host-rate', 'network-rate', 'allowance', 'unavailable'] as const)(
    'reads nothing on "%s", and stops asking for a while',
    async (status) => {
      state.claim.mockResolvedValue({ status });
      await view([await remote()]);
      await view([await remote()]);
      expect(state.claim).toHaveBeenCalledTimes(1);
      expect(state.activitypub).not.toHaveBeenCalled();
    },
  );

  it('still asks about another server while one is paused', async () => {
    state.claim.mockResolvedValueOnce({ status: 'host-rate' });
    await view([await remote()]);
    await view([await remote('b.example')]);
    expect(state.activitypub).toHaveBeenCalledTimes(1);
  });

  it.each([
    [{ kind: 'status', status: 429, retryAfter: '300' }, 300],
    [{ kind: 'status', status: 503 }, 900],
    [{ kind: 'status', status: 500 }, 300],
  ])('rests the host and gives the claim back on %o', async (failure, seconds) => {
    const post = await remote();
    state.activitypub.mockResolvedValue(failure);
    await view([post]);
    expect(state.backOff).toHaveBeenCalledWith('a.example', seconds);
    expect(state.release).toHaveBeenCalledWith([post.id], CLAIMED_AT, 'view');
  });

  it('gives the claim back, and blames nobody, when there is no answer', async () => {
    const post = await remote();
    state.activitypub.mockResolvedValue({ kind: 'unreachable' });
    await view([post]);
    expect(state.backOff).not.toHaveBeenCalled();
    expect(state.release).toHaveBeenCalledWith([post.id], CLAIMED_AT, 'view');
  });

  it.each([
    { kind: 'status', status: 401 },
    { kind: 'status', status: 403 },
    { kind: 'status', status: 302 },
    { kind: 'unusable' },
  ])('keeps the claim and rests nothing on %o: it is about one post', async (failure) => {
    const post = await remote();
    state.activitypub.mockResolvedValue(failure);
    await view([post]);
    expect(state.backOff).not.toHaveBeenCalled();
    expect(state.release).not.toHaveBeenCalled();
    expect(await rowOf(post.id)).toBeUndefined();
  });

  it('gives the claim back when a read throws, and carries on', async () => {
    const bad = await remote('bad.example');
    const good = await remote();
    state.activitypub.mockRejectedValueOnce(new Error('boom'));
    await view([bad]);
    await view([good]);
    expect(state.release).toHaveBeenCalledWith([bad.id], CLAIMED_AT);
    expect((await rowOf(good.id))?.likes).toBe(12);
  });

  it('reads an opened post first, even into a full queue', async () => {
    const feed = Array.from({ length: MAX_PENDING_REFRESHES }, (_, index) => ({
      id: `feed-${index}`,
      visibility: 'public',
      status: 'published',
      createdAt: NOW,
      federation: { activityId: `https://feed.example/notes/${index}` },
    }));
    const opened = await remote('opened.example');
    refreshViewedOriginTotals(feed);
    await view([opened], true);
    expect(state.claim.mock.calls.some(([input]) => input.host === 'opened.example')).toBe(true);
  });

  it('reads a young post more often than an old one', () => {
    const day = 24 * HOUR;
    const now = Date.now();
    expect(refreshIntervalMs(now, now)).toBeLessThan(refreshIntervalMs(now - 2 * day, now));
    expect(refreshIntervalMs(now - 30 * day, now)).toBe(day);
  });
});
