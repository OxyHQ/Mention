import { HomiioClient } from '@oxy.so/homiio-sdk/client';
import { VibbrClient } from '@vibbr.co/sdk';
import { commerceCards } from '@/lib/references/commerceCards';
import { commerceService } from '@/services/commerceService';
import { createPublicHttpClient } from '@/utils/publicHttp';
import { benchFetch } from '../feedBench';
import {
  FEED_KINDS,
  FEED_PAGE_SIZE,
  FEED_POST_COUNT,
  answerBenchRequest,
  benchCaseId,
  benchEventId,
  benchFeedKind,
  benchFeedPage,
  benchFeedPosts,
  benchPodcastId,
  benchProductRef,
  benchTrends,
} from '../feedFixture';

jest.mock('@/services/commerceService', () => ({ commerceService: { hydrate: jest.fn() } }));

const API = 'https://api.bench.test';
const fetchImpl = benchFetch as unknown as typeof fetch;

describe('the feed bench fixture', () => {
  it('seeds enough posts for the bench, every kind of row many times, by fictional accounts', () => {
    const posts = benchFeedPosts();
    expect(posts).toHaveLength(FEED_POST_COUNT);
    expect(posts.length).toBeGreaterThanOrEqual(150);
    expect(new Set(posts.map((post) => post.id)).size).toBe(posts.length);
    for (const kind of FEED_KINDS) {
      const count = posts.filter((_, index) => benchFeedKind(index) === kind).length;
      expect(count).toBeGreaterThanOrEqual(10);
    }
    for (const post of posts) {
      expect(post.user.id).toMatch(/^bench-author-\d+$/);
      expect(post.attachments.media).toBeUndefined();
      expect(post.user.avatar).toBeUndefined();
    }
  });

  it('links only to reserved hosts, and to one video provider for the embed', () => {
    const urls = JSON.stringify(benchFeedPosts()).match(/https?:\/\/[^\s"]+/g) ?? [];
    expect(urls.length).toBeGreaterThan(0);
    for (const url of urls) {
      const host = new URL(url).hostname;
      expect(host === 'www.youtube.com' || host.endsWith('.example')).toBe(true);
    }
  });

  it('carries each card the hot path draws', () => {
    const posts = benchFeedPosts();
    const has = (predicate: (index: number) => boolean) =>
      posts.some((_, index) => predicate(index));
    expect(has((i) => Boolean(posts[i].quotedPost))).toBe(true);
    expect(has((i) => Boolean(posts[i].repost?.originalPost))).toBe(true);
    expect(has((i) => Boolean(posts[i].attachments.article))).toBe(true);
    expect(has((i) => Boolean(posts[i].attachments.homiioCase))).toBe(true);
    expect(has((i) => Boolean(posts[i].attachments.vibbrEvent))).toBe(true);
    expect(has((i) => Boolean(posts[i].attachments.podcast))).toBe(true);
    expect(has((i) => Boolean(posts[i].attachments.poll))).toBe(true);
    expect(has((i) => posts[i].communityNote?.status === 'shown')).toBe(true);
    expect(has((i) => Boolean(posts[i].metadata.spoilerText))).toBe(true);
    expect(has((i) => posts[i].metadata.status === 'restricted')).toBe(true);
    expect(
      has((i) => posts[i].content.attachments?.some((a) => a.type === 'commerce') === true),
    ).toBe(true);
    expect(has((i) => /youtube\.com\/watch\?v=/.test(posts[i].content.text ?? ''))).toBe(true);
  });

  it('pages through every post in order, one trending card per page', () => {
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const page = benchFeedPage(cursor);
      pages += 1;
      expect(page.items.length).toBeLessThanOrEqual(FEED_PAGE_SIZE);
      expect(page.interstitials).toHaveLength(1);
      expect(page.interstitials[0].kind).toBe('trendingTopics');
      expect(page.items.map((item) => item.id)).toContain(page.interstitials[0].afterSliceKey);
      seen.push(...page.items.map((item) => item.id));
      cursor = page.hasMore ? page.nextCursor : undefined;
    } while (cursor);
    expect(pages).toBe(Math.ceil(FEED_POST_COUNT / FEED_PAGE_SIZE));
    expect(seen).toEqual(benchFeedPosts().map((post) => post.id));
  });

  it('answers the home feed through the app client and refuses everything else', async () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    const previous = globalThis.fetch;
    globalThis.fetch = fetchImpl;
    try {
      const client = createPublicHttpClient({ baseURL: API, timeout: 1_000 });
      const first = await client.get<{ items: { id: string }[]; nextCursor?: string }>(
        '/feed/mtn',
        { params: { descriptor: 'for_you', limit: 20 } },
      );
      expect(first.data.items[0].id).toBe('bench-post-1');
      const second = await client.get<{ items: { id: string }[] }>('/feed/mtn', {
        params: { descriptor: 'for_you', limit: 20, cursor: first.data.nextCursor },
      });
      expect(second.data.items[0].id).toBe(`bench-post-${FEED_PAGE_SIZE + 1}`);
      await expect(
        client.get('/feed/mtn', { params: { descriptor: 'following' } }),
      ).rejects.toThrow();
      await expect(client.get('/users/someone')).rejects.toThrow();
      expect(log).toHaveBeenCalledWith('BLOOM_BENCH feed-page 1');
      expect(log).toHaveBeenCalledWith('BLOOM_BENCH feed-page 2');
      expect(log).toHaveBeenCalledWith('BLOOM_BENCH net-blocked api.bench.test');
    } finally {
      globalThis.fetch = previous;
      log.mockRestore();
    }
  });

  it('answers the cards in the shapes their SDKs accept', async () => {
    const cases = await new HomiioClient({ fetch: fetchImpl }).getPublicCases([
      benchCaseId(6),
      benchCaseId(21),
    ]);
    expect(cases.items.map((item) => item.id)).toEqual([benchCaseId(6), benchCaseId(21)]);

    const events = await new VibbrClient({ fetch: fetchImpl }).getEventCards([
      benchEventId(8),
      benchEventId(23),
    ]);
    expect(events.map((event) => event.id)).toEqual([benchEventId(8), benchEventId(23)]);

    // Syra's SDK runs from its sources under the test preset, which Jest does not compile: its
    // card schema (`publicPodcastCardsResponse`) is checked here field by field instead.
    const shows = answerBenchRequest(
      'POST',
      'https://api.syra.test/api/podcasts/public-cards',
      JSON.stringify({ ids: [benchPodcastId(9), 'someone-else'] }),
    )?.body as { items: Record<string, unknown>[]; unavailableIds: string[] };
    expect(shows.unavailableIds).toEqual(['someone-else']);
    expect(shows.items).toHaveLength(1);
    const [show] = shows.items;
    expect(Object.keys(show).sort()).toEqual(['author', 'id', 'showUrl', 'title']);
    expect(show.id).toBe(benchPodcastId(9));
    expect(show.showUrl).toMatch(/^https?:\/\/\S+$/);
  });

  it('answers the shop items as the commerce cards read them', async () => {
    jest.useFakeTimers();
    jest.mocked(commerceService.hydrate).mockImplementation(async (refs) => {
      const answer = answerBenchRequest(
        'POST',
        `${API}/commerce/hydrate`,
        JSON.stringify({ refs }),
      );
      return answer?.body as Awaited<ReturnType<typeof commerceService.hydrate>>;
    });
    const id = benchProductRef(5);
    const stop = commerceCards.subscribe(id, () => {});
    try {
      await jest.advanceTimersByTimeAsync(16);
      const state = commerceCards.getSnapshot(id);
      expect(state.status).toBe('ready');
      if (state.status === 'ready') {
        expect('product' in state.value && state.value.product.title).toBeTruthy();
        expect(state.value.formatPrice?.('en')).toContain('24');
      }
    } finally {
      stop();
      jest.useRealTimers();
    }
  });

  it('holds the trends as the store maps them', () => {
    const trends = benchTrends();
    expect(trends.length).toBeGreaterThan(0);
    expect(trends[0]).toMatchObject({ id: 'hashtag:nightmarket', hashtag: '#nightmarket' });
  });
});
