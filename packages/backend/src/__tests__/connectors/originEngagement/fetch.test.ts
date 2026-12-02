/**
 * The three reads of the view refresh: what each asks for, and how every kind of
 * answer is told apart.
 */

import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ safeFetch: vi.fn(), signedFetch: vi.fn(), xrpcGet: vi.fn() }));

vi.mock('@oxy.so/core/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@oxy.so/core/server')>()),
  safeFetch: mocks.safeFetch,
}));
vi.mock('../../../connectors/activitypub/helpers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../connectors/activitypub/helpers')>()),
  signedFetch: mocks.signedFetch,
}));
vi.mock('../../../connectors/atproto/xrpcClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../connectors/atproto/xrpcClient')>()),
  xrpcGet: mocks.xrpcGet,
}));

import { XrpcError } from '../../../connectors/atproto/xrpcClient';
import {
  BLUESKY_BATCH,
  fetchActivityPubCounts,
  fetchBlueskyCounts,
  fetchXCounts,
} from '../../../connectors/originEngagement/fetch';

const NOTE = 'https://mastodon.example/users/alice/statuses/1';

const fx = (status: number, body: unknown, headers: Record<string, string> = {}) =>
  mocks.safeFetch.mockResolvedValue({
    status,
    headers,
    response: Readable.from([Buffer.from(JSON.stringify(body))]),
  });

beforeEach(() => {
  mocks.safeFetch.mockReset();
  mocks.signedFetch.mockReset();
  mocks.xrpcGet.mockReset();
});

describe('Bluesky', () => {
  it('asks for at most 25 posts, and omits the ones not returned', async () => {
    mocks.xrpcGet.mockResolvedValue({ posts: [{ uri: 'at://a', likeCount: 2 }] });
    const uris = Array.from({ length: 30 }, (_, index) => `at://${index}`);
    await expect(fetchBlueskyCounts(uris)).resolves.toEqual({
      kind: 'ok',
      counts: new Map([['at://a', { likes: 2 }]]),
    });
    expect(mocks.xrpcGet.mock.calls[0][2].uris).toHaveLength(BLUESKY_BATCH);
  });

  it.each([
    [new XrpcError('slow', 429), { kind: 'status', status: 429 }],
    [new XrpcError('dns'), { kind: 'unreachable' }],
  ])('tells a refusal from no answer: %s', async (error, answer) => {
    mocks.xrpcGet.mockRejectedValue(error);
    await expect(fetchBlueskyCounts(['at://a'])).resolves.toEqual(answer);
  });

  it.each([429, 503])('passes on the wait a %i asked for', async (status) => {
    mocks.xrpcGet.mockRejectedValue(new XrpcError('slow', status, 7_200_000));
    await expect(fetchBlueskyCounts(['at://a'], { attempts: 1 })).resolves.toEqual({
      kind: 'status',
      status,
      retryAfter: '7200',
    });
    expect(mocks.xrpcGet.mock.calls[0][3]).toEqual({ attempts: 1 });
  });

  it('does not read a document without posts as every post missing', async () => {
    mocks.xrpcGet.mockResolvedValue({});
    await expect(fetchBlueskyCounts(['at://a'])).resolves.toEqual({ kind: 'unusable' });
  });
});

describe('X', () => {
  it('reads the tweet asked for', async () => {
    fx(200, { tweet: { id: '42', likes: 5, retweets: 2 } });
    await expect(fetchXCounts('42')).resolves.toEqual({
      kind: 'ok',
      counts: { likes: 5, reposts: 2 },
    });
  });

  it('refuses another tweet’s numbers', async () => {
    fx(200, { tweet: { id: '43', likes: 5 } });
    await expect(fetchXCounts('42')).resolves.toEqual({ kind: 'unusable' });
  });

  it('keeps the wait a throttle names', async () => {
    fx(429, {}, { 'retry-after': '120' });
    await expect(fetchXCounts('42')).resolves.toEqual({
      kind: 'status',
      status: 429,
      retryAfter: '120',
    });
  });

  it('answers unreachable when nothing came back', async () => {
    mocks.safeFetch.mockRejectedValue(new Error('timeout'));
    await expect(fetchXCounts('42')).resolves.toEqual({ kind: 'unreachable' });
  });
});

describe('ActivityPub', () => {
  it('reads the object from its own address, following no redirect', async () => {
    mocks.signedFetch.mockResolvedValue(
      Response.json({ id: NOTE, likes: { totalItems: 3 }, shares: { totalItems: 1 } }),
    );
    await expect(fetchActivityPubCounts(NOTE)).resolves.toEqual({
      kind: 'ok',
      counts: { likes: 3, reposts: 1 },
    });
    // One request: no unsigned repeat on a 5xx, which no budget would count.
    expect(mocks.signedFetch.mock.calls[0][2]).toMatchObject({ redirect: 'manual', once: true });
  });

  it('refuses a document that is not the object asked for', async () => {
    mocks.signedFetch.mockResolvedValue(
      Response.json({ id: `${NOTE}0`, likes: { totalItems: 3 } }),
    );
    await expect(fetchActivityPubCounts(NOTE)).resolves.toEqual({ kind: 'unusable' });
  });

  it('passes the status on', async () => {
    mocks.signedFetch.mockResolvedValue(new Response(null, { status: 410 }));
    await expect(fetchActivityPubCounts(NOTE)).resolves.toMatchObject({
      kind: 'status',
      status: 410,
    });
  });
});
