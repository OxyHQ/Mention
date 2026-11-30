/**
 * Reading a page of origin people: what each mode spends and sends, the shared
 * cache and its bounds, what a refusal or a failure does to the claim and the
 * host, and the page cursor. The claim itself is a Redis script
 * (`limits.redis.test.ts`) and the providers are `peopleFetch.test.ts`.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  claim: vi.fn(),
  release: vi.fn(),
  backOff: vi.fn(),
  fetch: vi.fn(),
  stores: new Map<string, Map<string, unknown>>(),
}));

vi.mock('../../../connectors/originEngagement/limits', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../connectors/originEngagement/limits')>()),
  claimOriginReads: state.claim,
  releaseOriginClaims: state.release,
  backOffOriginHost: state.backOff,
}));
vi.mock('../../../connectors/originEngagement/peopleFetch', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../connectors/originEngagement/peopleFetch')>()),
  fetchOriginPeople: state.fetch,
}));
vi.mock('../../../utils/cache', async () => {
  const { createMemoryCache } = await import('../../helpers/memoryCache');
  return {
    createCache: ({ name }: { name: string }) => {
      const store = new Map<string, unknown>();
      state.stores.set(name, store);
      return createMemoryCache(store);
    },
  };
});

import { config } from '../../../config';
import {
  decodeOriginCursor,
  encodeOriginCursor,
  MAX_CACHED_PAGE_BYTES,
  MAX_PEOPLE_PAGES,
  originPageId,
  type OriginPeopleRequest,
  PAGE_CLAIM_MS,
  PEOPLE_TTL_SECONDS,
  readOriginPeople,
  resetOriginPeople,
} from '../../../connectors/originEngagement/people';
import type { OriginTarget } from '../../../connectors/originEngagement/target';

const BLUESKY: OriginTarget = {
  source: 'atproto',
  uri: 'at://did:plc:abc/app.bsky.feed.post/1',
  host: 'bluesky',
};
const MASTODON: OriginTarget = {
  source: 'activitypub',
  uri: 'https://one.example/users/a/statuses/1',
  host: 'one.example',
};
const X: OriginTarget = { source: 'x', tweetId: '20', host: 'api.fxtwitter.com' };

const person = (index: number, avatar = 'https://files.example/a.png') => ({
  key: `https://two.example/users/${index}`,
  handle: `u${index}@two.example`,
  resolve: `u${index}@two.example`,
  avatarUrl: avatar,
});

const request = (overrides: Partial<OriginPeopleRequest> = {}): OriginPeopleRequest => ({
  postId: 'post-1',
  target: BLUESKY,
  kind: 'likes',
  page: { page: 0 },
  ...overrides,
});

const cachedPages = () => state.stores.get('OriginPeoplePages') ?? new Map<string, unknown>();

beforeEach(() => {
  config.federation.originPeople = 'enforce';
  resetOriginPeople();
  for (const store of state.stores.values()) store.clear();
  for (const mock of [state.claim, state.release, state.backOff, state.fetch]) mock.mockReset();
  state.claim.mockResolvedValue({ status: 'ok', claimed: [0], claimedAt: 5 });
  state.fetch.mockResolvedValue({ kind: 'ok', people: [person(1)], next: 'n1' });
});

describe('the switch', () => {
  it('does nothing at all when off', async () => {
    config.federation.originPeople = 'off';
    await expect(readOriginPeople(request())).resolves.toEqual({ status: 'unavailable' });
    expect(state.claim).not.toHaveBeenCalled();
    expect(state.fetch).not.toHaveBeenCalled();
  });

  it('takes the claim in shadow, for as long as a page would be cached, and sends nothing', async () => {
    config.federation.originPeople = 'shadow';
    await expect(readOriginPeople(request())).resolves.toEqual({ status: 'unavailable' });
    expect(state.claim).toHaveBeenCalledWith({
      budget: 'list',
      source: 'atproto',
      host: 'bluesky',
      posts: [{ postId: 'post-1:likes:0', intervalMs: PEOPLE_TTL_SECONDS * 1000 }],
    });
    expect(state.fetch).not.toHaveBeenCalled();
    expect(cachedPages().size).toBe(0);
  });
});

describe('one page', () => {
  it('is read once and then served to everybody from the cache', async () => {
    const first = await readOriginPeople(request());
    const second = await readOriginPeople(request());

    expect(first).toEqual({
      status: 'ok',
      people: [person(1)],
      next: { page: 1, cursor: 'n1' },
    });
    expect(second).toEqual(first);
    expect(state.fetch).toHaveBeenCalledTimes(1);
    expect(state.claim).toHaveBeenCalledTimes(1);
    expect(state.claim.mock.calls[0][0].posts[0].intervalMs).toBe(PAGE_CLAIM_MS);
  });

  it('is read once for readers who arrive together', async () => {
    await Promise.all([readOriginPeople(request()), readOriginPeople(request())]);
    expect(state.fetch).toHaveBeenCalledTimes(1);
  });

  it('is its own page for each post, list and cursor', () => {
    const ids = [
      originPageId(request()),
      originPageId(request({ kind: 'reposts' })),
      originPageId(request({ postId: 'post-2' })),
      originPageId(request({ page: { page: 1, cursor: 'a' } })),
      originPageId(request({ page: { page: 1, cursor: 'b' } })),
    ];
    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each(['backoff', 'host-rate', 'network-rate', 'allowance', 'unavailable'])(
    'is unavailable when the claim answers %s',
    async (status) => {
      state.claim.mockResolvedValue({ status });
      await expect(readOriginPeople(request())).resolves.toEqual({ status: 'unavailable' });
      expect(state.fetch).not.toHaveBeenCalled();
    },
  );

  it('is unavailable while another process reads it', async () => {
    state.claim.mockResolvedValue({ status: 'ok', claimed: [], claimedAt: 5 });
    await expect(readOriginPeople(request())).resolves.toEqual({ status: 'unavailable' });
    expect(state.fetch).not.toHaveBeenCalled();
  });

  it('stops after the last page it reads, and says the list goes on', async () => {
    const result = await readOriginPeople(
      request({ page: { page: MAX_PEOPLE_PAGES - 1, cursor: 'n' } }),
    );
    expect(result).toMatchObject({ status: 'ok', truncated: true });
    expect(result).not.toHaveProperty('next.page');
  });

  it('is cached without pictures when too large, and not at all when still too large', async () => {
    const long = `https://files.example/${'a'.repeat(270)}.png`;
    state.fetch.mockResolvedValue({
      kind: 'ok',
      people: Array.from({ length: 100 }, (_, index) => person(index, long.repeat(2))),
    });
    await readOriginPeople(request());
    const [stored] = [...cachedPages().values()];
    expect(Buffer.byteLength(JSON.stringify(stored))).toBeLessThanOrEqual(MAX_CACHED_PAGE_BYTES);
    expect(stored).not.toHaveProperty('people.0.avatarUrl');

    cachedPages().clear();
    state.fetch.mockResolvedValue({
      kind: 'ok',
      people: Array.from({ length: 100 }, (_, index) => ({
        ...person(index),
        displayName: 'x'.repeat(500),
      })),
    });
    await readOriginPeople(request());
    expect(cachedPages().size).toBe(0);
  });
});

describe('a list the origin does not publish', () => {
  it('is answered without a claim or a request', async () => {
    await expect(readOriginPeople(request({ target: X }))).resolves.toEqual({
      status: 'not-exposed',
    });
    await expect(
      readOriginPeople(
        request({
          target: {
            source: 'activitypub',
            uri: 'https://m.example/notes/abc',
            host: 'm.example',
          },
        }),
      ),
    ).resolves.toEqual({ status: 'not-exposed' });
    expect(state.claim).not.toHaveBeenCalled();
    expect(state.fetch).not.toHaveBeenCalled();
  });

  it('is remembered for the whole server, that list only', async () => {
    state.fetch.mockResolvedValue({ kind: 'closed' });
    await expect(readOriginPeople(request({ target: MASTODON }))).resolves.toEqual({
      status: 'not-exposed',
    });
    await readOriginPeople(request({ target: MASTODON, postId: 'post-2' }));
    expect(state.fetch).toHaveBeenCalledTimes(1);

    state.fetch.mockResolvedValue({ kind: 'ok', people: [] });
    await expect(
      readOriginPeople(request({ target: MASTODON, kind: 'reposts' })),
    ).resolves.toMatchObject({ status: 'ok' });
  });
});

describe('a failed read', () => {
  it.each([
    [MASTODON, { kind: 'status', status: 429, retryAfter: '120' }, 120],
    [MASTODON, { kind: 'status', status: 500 }, 300],
    [BLUESKY, { kind: 'status', status: 503 }, 900],
  ] as const)('rests the host and gives the claim back', async (target, failure, seconds) => {
    state.fetch.mockResolvedValue(failure);
    await expect(readOriginPeople(request({ target }))).resolves.toEqual({
      status: 'unavailable',
    });
    expect(state.backOff).toHaveBeenCalledWith(target.host, seconds);
    expect(state.release).toHaveBeenCalledWith([expect.any(String)], 5, 'list');
    expect(cachedPages().size).toBe(0);
  });

  it('does not rest the AppView for a 500 about one post, nor anybody for a 404', async () => {
    state.fetch.mockResolvedValue({ kind: 'status', status: 500 });
    await readOriginPeople(request({ kind: 'reposts' }));
    state.fetch.mockResolvedValue({ kind: 'status', status: 404 });
    await readOriginPeople(request({ target: MASTODON }));
    expect(state.backOff).not.toHaveBeenCalled();
    expect(state.release).not.toHaveBeenCalled();
  });

  it('gives the claim back, and blames nobody, when there is no answer', async () => {
    state.fetch.mockResolvedValue({ kind: 'unreachable' });
    await readOriginPeople(request());
    expect(state.backOff).not.toHaveBeenCalled();
    expect(state.release).toHaveBeenCalledTimes(1);
  });

  it('never throws', async () => {
    state.fetch.mockRejectedValue(new Error('boom'));
    await expect(readOriginPeople(request())).resolves.toEqual({ status: 'unavailable' });
  });
});

describe('the page cursor', () => {
  it('round-trips', () => {
    const ref = { page: 2, cursor: 'HBa+/=' };
    expect(decodeOriginCursor('x', encodeOriginCursor(ref))).toEqual(ref);
    expect(decodeOriginCursor('x', undefined)).toEqual({ page: 0 });
  });

  it.each([
    'junk',
    '0.YWJj',
    `${MAX_PEOPLE_PAGES}.YWJj`,
    '1.',
    encodeOriginCursor({ page: 1, cursor: '12&limit=80' }),
  ])('refuses %s', (value) => {
    expect(decodeOriginCursor('activitypub', value)).toBeNull();
  });
});
