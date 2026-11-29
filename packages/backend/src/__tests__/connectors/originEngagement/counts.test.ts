/** Reading one origin's totals, per provider. */

import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { safeFetch, readResponseBody, signedFetch, xrpcGet } = vi.hoisted(() => ({
  safeFetch: vi.fn(),
  readResponseBody: vi.fn(),
  signedFetch: vi.fn(),
  xrpcGet: vi.fn(),
}));

vi.mock('@oxy.so/core/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@oxy.so/core/server')>()),
  safeFetch,
  readResponseBody,
}));
vi.mock('../../../connectors/activitypub/helpers', () => ({
  asRecord: (value: unknown) =>
    value && typeof value === 'object' && !Array.isArray(value) ? value : null,
  signedFetch,
}));
vi.mock('../../../connectors/atproto/xrpcClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../connectors/atproto/xrpcClient')>()),
  xrpcGet,
}));

import {
  activityPubCounts,
  fetchActivityPubCounts,
  fetchBlueskyCounts,
  fetchXCounts,
} from '../../../connectors/originEngagement/counts';
import { XrpcError } from '../../../connectors/atproto/xrpcClient';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('Bluesky', () => {
  it('reads many posts in one request, and omits what the AppView omits', async () => {
    xrpcGet.mockResolvedValue({
      posts: [
        { uri: 'at://a', likeCount: 36561, repostCount: 5465, replyCount: 474, quoteCount: 160 },
      ],
    });
    const answer = await fetchBlueskyCounts(['at://a', 'at://gone']);
    expect(xrpcGet).toHaveBeenCalledTimes(1);
    expect(xrpcGet.mock.calls[0][2]).toEqual({ uris: ['at://a', 'at://gone'] });
    expect(answer).toEqual({
      kind: 'ok',
      counts: new Map([['at://a', { likes: 36561, reposts: 5465, replies: 474, quotes: 160 }]]),
    });
  });

  it('never asks for more than the AppView takes', async () => {
    xrpcGet.mockResolvedValue({ posts: [] });
    await fetchBlueskyCounts(Array.from({ length: 40 }, (_, index) => `at://${index}`));
    expect(xrpcGet.mock.calls[0][2].uris).toHaveLength(25);
  });

  it('reports a failure with its status, or that nothing answered', async () => {
    xrpcGet.mockRejectedValueOnce(new XrpcError('slow down', 429));
    await expect(fetchBlueskyCounts(['at://a'])).resolves.toEqual({ kind: 'status', status: 429 });
    xrpcGet.mockRejectedValueOnce(new Error('socket hang up'));
    await expect(fetchBlueskyCounts(['at://a'])).resolves.toEqual({ kind: 'unreachable' });
  });
});

describe('ActivityPub', () => {
  it('reads what the object publishes, and nothing it does not', () => {
    expect(
      activityPubCounts({
        likes: { totalItems: 145 },
        shares: { totalItems: 70 },
        replies: { type: 'Collection', first: {} },
      }),
    ).toEqual({ likes: 145, reposts: 70 });
    expect(activityPubCounts({ like_count: 3, announcement_count: 2, repliesCount: 1 })).toEqual({
      likes: 3,
      reposts: 2,
      replies: 1,
    });
    expect(activityPubCounts({ likes: 'https://a/likes' })).toEqual({});
    expect(activityPubCounts({ likes: { totalItems: -1 }, shares: { totalItems: 1.5 } })).toEqual(
      {},
    );
  });

  const answer = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify(body), { status, headers });

  it('fetches the object signed, without following redirects', async () => {
    const id = 'https://a.example/statuses/1';
    signedFetch.mockResolvedValue(answer({ id, likes: { totalItems: 4 } }));
    await expect(fetchActivityPubCounts(id)).resolves.toEqual({
      kind: 'ok',
      counts: { likes: 4 },
    });
    expect(signedFetch.mock.calls[0][2]).toMatchObject({ redirect: 'manual' });
  });

  it('refuses a document that is not the object asked for', async () => {
    signedFetch.mockResolvedValue(
      answer({ id: 'https://b.example/statuses/1', likes: { totalItems: 4 } }),
    );
    await expect(fetchActivityPubCounts('https://a.example/statuses/1')).resolves.toEqual({
      kind: 'unusable',
    });
  });

  it('reports a rate limit with its wait', async () => {
    signedFetch.mockResolvedValue(answer({}, 429, { 'retry-after': '120' }));
    await expect(fetchActivityPubCounts('https://a.example/statuses/1')).resolves.toEqual({
      kind: 'status',
      status: 429,
      retryAfter: '120',
    });
  });

  it('tells a request that never left from an answer that is not the post', async () => {
    // A signing failure of our own, DNS, a dead socket.
    signedFetch.mockRejectedValueOnce(new Error('could not sign'));
    await expect(fetchActivityPubCounts('https://a.example/statuses/1')).resolves.toEqual({
      kind: 'unreachable',
    });
    signedFetch.mockResolvedValueOnce(new Response('<html>', { status: 200 }));
    await expect(fetchActivityPubCounts('https://a.example/statuses/1')).resolves.toEqual({
      kind: 'unusable',
    });
  });
});

describe('X', () => {
  const respond = (body: unknown, status = 200) => {
    safeFetch.mockResolvedValue({
      response: Object.assign(Readable.from([]), { destroy: vi.fn() }),
      status,
      headers: {},
    });
    readResponseBody.mockResolvedValue({ kind: 'ok', body: Buffer.from(JSON.stringify(body)) });
  };

  it("reads the tweet's totals", async () => {
    respond({ code: 200, tweet: { id: '20', likes: 9, retweets: 8, replies: 7, quotes: 6 } });
    await expect(fetchXCounts('20')).resolves.toEqual({
      kind: 'ok',
      counts: { likes: 9, reposts: 8, replies: 7, quotes: 6 },
    });
    expect(safeFetch.mock.calls[0][0]).toBe('https://api.fxtwitter.com/i/status/20');
  });

  it('refuses another tweet, and reports a failed status or no answer', async () => {
    respond({ code: 200, tweet: { id: '21', likes: 9 } });
    await expect(fetchXCounts('20')).resolves.toEqual({ kind: 'unusable' });
    respond({}, 404);
    await expect(fetchXCounts('20')).resolves.toMatchObject({ kind: 'status', status: 404 });
    safeFetch.mockRejectedValueOnce(new Error('ECONNRESET'));
    await expect(fetchXCounts('20')).resolves.toEqual({ kind: 'unreachable' });
  });
});
