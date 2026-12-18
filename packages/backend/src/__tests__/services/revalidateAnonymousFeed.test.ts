import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { HydratedPost, SlicedFeedResponse } from '@mention/shared-types';
const { records, hydrate, authorize, restricted } = vi.hoisted(() => ({
  records: vi.fn(),
  hydrate: vi.fn(),
  authorize: vi.fn(),
  restricted: vi.fn(),
}));
vi.mock('../../services/moderation/directives/postGeoRestrictions', () => ({
  geoRestrictedPostIds: restricted,
}));
vi.mock('../../services/monetization/promotion/disclosure', () => ({
  discloseBoosts: async () => {},
}));
vi.mock('../../db/posts/postRepository', () => ({ loadPostRecords: records }));
vi.mock('../../services/posts/PostHydrationService', () => ({
  isFallbackUserSummary: (user: { username?: string }) => !user.username,
  postHydrationService: { hydratePosts: hydrate, authorizeAnonymousRecords: authorize },
}));
const cachedCards = vi.hoisted(() => vi.fn());
vi.mock('../../utils/clarityDocuments', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../utils/clarityDocuments')>()),
  cachedClarityDocuments: cachedCards,
}));
import { UNRATED_MATERIAL_ITEM } from '../../services/moderation/contentAccessBatcher';
import { postRevision } from '../../services/posts/hydrationRevisions';
import {
  hasUnresolvedAuthor,
  revalidateAnonymousFeed,
} from '../../services/feed/revalidateAnonymousFeed';
// Cache fixtures only need the fields exercised by the cache boundary. The real
// hydrator owns the full DTO and is covered by its database-backed suites.
const cached = (id: string, text: string): HydratedPost =>
  ({ id, content: { text }, user: { id: `author-${id}` } }) as HydratedPost;
const row = (id: string, text: string) => ({ id, content: { text }, stats: { likes: 1 } });
const allow = (...ids: string[]) =>
  new Map(
    [...ids, UNRATED_MATERIAL_ITEM.resourceId].map((id) => [
      id,
      { allowed: true, reason: 'allowed', policyVersion: '2' },
    ]),
  );
beforeEach(() => {
  vi.clearAllMocks();
  restricted.mockResolvedValue(new Set());
});
describe('anonymous feed cache authorization boundary', () => {
  it('serves an unchanged page after current authorization without hydrating it again', async () => {
    const page = { items: [cached('one', 'Body')], totalCount: 1, hasMore: false };
    records.mockResolvedValue([{ ...row('one', 'Body'), stats: { likes: 9 } }]);
    authorize.mockResolvedValue(allow('one'));
    const result = await revalidateAnonymousFeed({
      page,
      // Built from a ranked candidate: the engine's scores are not part of the post.
      revisions: {
        one: postRevision({ ...row('one', 'Body'), finalScore: 3, engagementScore: 7 }),
      },
      unratedMaterialAllowed: true,
    });
    expect(authorize).toHaveBeenCalledTimes(1);
    expect(hydrate).not.toHaveBeenCalled();
    expect(result).toBe(page);
  });
  it('builds the shared page again for a reader whose country withholds a post of it', async () => {
    const page = {
      items: [cached('one', 'Body'), cached('two', 'Other')],
      totalCount: 2,
      hasMore: false,
    };
    records.mockResolvedValue([row('one', 'Body'), row('two', 'Other')]);
    authorize.mockResolvedValue(allow('one', 'two'));
    restricted.mockResolvedValue(new Set(['one']));
    hydrate.mockResolvedValue([cached('two', 'Other')]);

    const result = await revalidateAnonymousFeed(
      {
        page,
        revisions: {
          one: postRevision(row('one', 'Body')),
          two: postRevision(row('two', 'Other')),
        },
        unratedMaterialAllowed: true,
      },
      undefined,
      'DE',
    );

    expect(restricted).toHaveBeenCalledWith(['one', 'two'], 'DE');
    expect(hydrate).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ catalogReader: { country: 'DE' } }),
    );
    expect(result.items.map((post) => post.id)).toEqual(['two']);
  });
  it('replaces stale bodies and removes revoked posts and their slice reasons', async () => {
    const hidden = cached('hidden', 'Formerly public private content');
    const old = cached('visible', 'Old body');
    const current = cached('visible', 'Current body');
    records.mockResolvedValue([row('hidden', 'x'), row('visible', 'Current body')]);
    hydrate.mockResolvedValue([current]);
    const page: SlicedFeedResponse = {
      items: [hidden, old],
      totalCount: 2,
      hasMore: true,
      nextCursor: 'ranking-cursor',
      slices: [
        {
          _sliceKey: 'thread',
          isIncompleteThread: false,
          reason: { type: 'boost', actor: hidden.user },
          items: [hidden, old].map((post) => ({
            post,
            isThreadParent: false,
            isThreadChild: false,
            isThreadLastChild: false,
          })),
        },
      ],
    };
    const result = await revalidateAnonymousFeed(
      {
        page,
        revisions: {
          hidden: postRevision(row('hidden', 'x')),
          visible: postRevision(row('visible', 'Old body')),
        },
        unratedMaterialAllowed: true,
      },
      { accepted: ['es'] },
    );
    expect(records).toHaveBeenCalledWith(['hidden', 'visible']);
    expect(hydrate).toHaveBeenCalledWith([row('hidden', 'x'), row('visible', 'Current body')], {
      safetyRequester: { accessToken: null },
      maxDepth: 2,
      requestLanguages: { accepted: ['es'] },
    });
    expect(result.items).toEqual([current]);
    expect(result.slices[0].items.map((item) => item.post)).toEqual([current]);
    expect(result.slices[0].reason).toBeUndefined();
    expect(result.slices[0].isIncompleteThread).toBe(true);
    expect(JSON.stringify(result)).not.toContain('Formerly public');
    expect(result.nextCursor).toBe('ranking-cursor');
  });
  it('withholds a post that embeds a sensitive post once it is re-hydrated', async () => {
    const boost = cached('boost', '');
    const plain = cached('plain', 'Body');
    records.mockResolvedValue([row('boost', ''), row('plain', 'Body')]);
    hydrate.mockResolvedValue([
      { ...boost, repost: { originalPost: { metadata: { isSensitive: true } } } },
      plain,
    ]);
    const result = await revalidateAnonymousFeed({
      page: { items: [boost, plain], totalCount: 2, hasMore: false },
      revisions: {
        boost: postRevision(row('boost', 'before the original was flagged')),
        plain: postRevision(row('plain', 'Body')),
      },
      unratedMaterialAllowed: true,
    });
    expect(result.items).toEqual([plain]);
    expect(result.totalCount).toBe(1);
  });
  it('does not return the cached payload when live authorization fails', async () => {
    records.mockResolvedValue([row('one', 'Cached body')]);
    authorize.mockRejectedValue(new Error('Policy service unavailable'));
    await expect(
      revalidateAnonymousFeed({
        page: { items: [cached('one', 'Cached body')], totalCount: 1, hasMore: false },
        revisions: { one: postRevision(row('one', 'Cached body')) },
        unratedMaterialAllowed: true,
      }),
    ).rejects.toThrow('Policy service unavailable');
  });
});

describe('hasUnresolvedAuthor', () => {
  const by = (id: string, username: string): HydratedPost =>
    ({ id, user: { id: `author-${id}`, username } }) as HydratedPost;
  const pageOf = (...items: HydratedPost[]) => ({
    items,
    totalCount: items.length,
    hasMore: false,
  });

  it('is false when every rendered author resolved', () => {
    expect(hasUnresolvedAuthor(pageOf(by('a', 'ana'), by('b', 'bo')))).toBe(false);
  });

  it('sees the placeholder on a post and on the original it quotes', () => {
    expect(hasUnresolvedAuthor(pageOf(by('a', 'ana'), by('b', '')))).toBe(true);
    const quoting = { ...by('c', 'cy'), quotedPost: by('q', '') } as HydratedPost;
    expect(hasUnresolvedAuthor(pageOf(quoting))).toBe(true);
  });
});

it('fills pending cards in flat and sliced copies after authorization in one cache read', async () => {
  const link = 'https://example.org/article';
  const quote = 'https://example.org/quote';
  const second = 'https://example.org/second';
  const text = [link, quote, second].join(' ');
  const post = cached('one', text);
  post.documentsPending = true;
  post.quotedPostUrls = [quote];
  post.documents = [
    { requestedUrl: second, title: 'Existing' } as NonNullable<HydratedPost['documents']>[number],
  ];
  const copy = structuredClone(post);
  const page = {
    items: [post],
    slices: [{ items: [{ post: copy }] }],
    totalCount: 1,
    hasMore: false,
  } as SlicedFeedResponse;
  records.mockResolvedValue([row('one', text)]);
  authorize.mockResolvedValue(allow('one'));
  cachedCards.mockResolvedValueOnce(
    new Map([[link, { title: 'Ready', requestedUrl: 'https://example.org/alias' }]]),
  );
  await revalidateAnonymousFeed({
    page,
    revisions: { one: postRevision(row('one', text)) },
    unratedMaterialAllowed: true,
  });
  expect(cachedCards).toHaveBeenCalledExactlyOnceWith([link]);
  for (const item of [post, copy]) {
    expect(item.documents?.map((d) => d.requestedUrl)).toEqual([link, second]);
    expect(item.documentsPending).toBeUndefined();
  }
  expect(hydrate).not.toHaveBeenCalled();
});
it.each(['discovered', 'failed'])(
  'retains a %s URL title on a cache miss and upgrades it on the next authorized hit',
  async (status) => {
    const text = 'https://example.org/a-link-with-words';
    const post = cached('one', text);
    if (status === 'discovered') post.documentsPending = true;
    post.documents = [
      { id: 'url:' + text, requestedUrl: text, status, title: 'Provisional' } as NonNullable<
        HydratedPost['documents']
      >[number],
    ];
    records.mockResolvedValue([row('one', text)]);
    authorize.mockResolvedValue(allow('one'));
    const check = () =>
      revalidateAnonymousFeed({
        page: { items: [post], totalCount: 1, hasMore: false },
        revisions: { one: postRevision(row('one', text)) },
        unratedMaterialAllowed: true,
      });
    cachedCards.mockResolvedValueOnce(new Map());
    await check();
    expect(post.documentsPending).toBe(true);
    expect(post.documents[0].title).toBe('Provisional');
    cachedCards.mockResolvedValueOnce(new Map([[text, { status: 'indexed', title: 'Published' }]]));
    await check();
    expect(post.documentsPending).toBeUndefined();
    expect(post.documents.map((d) => d.title)).toEqual(['Published']);
  },
);

it('upgrades a federated preview when Clarity finishes without replacing it with a guess', async () => {
  const text = 'https://example.org/federated';
  const post = cached('one', text);
  const remote = {
    id: 'remote-card:' + text,
    requestedUrl: text,
    status: 'indexed',
    title: 'Remote',
    description: 'Original',
  };
  post.documents = [remote as NonNullable<HydratedPost['documents']>[number]];
  records.mockResolvedValue([row('one', text)]);
  authorize.mockResolvedValue(allow('one'));
  const check = () =>
    revalidateAnonymousFeed({
      page: { items: [post], totalCount: 1, hasMore: false },
      revisions: { one: postRevision(row('one', text)) },
      unratedMaterialAllowed: true,
    });
  for (const hit of [
    undefined,
    'absent',
    { status: 'discovered', title: 'Guess' },
    { status: 'indexed', title: 'Title only' },
  ]) {
    cachedCards.mockResolvedValueOnce(new Map([[text, hit]]));
    await check();
    expect(post.documents).toEqual([remote]);
    expect(post.documentsPending).toBeUndefined();
  }
  const rich = {
    status: 'indexed',
    title: 'Published',
    imageUrl: 'https://api.clarity.surf/images/card',
  };
  cachedCards.mockResolvedValueOnce(new Map([[text, rich]]));
  await check();
  expect(post.documents).toEqual([{ ...rich, requestedUrl: text }]);
});

it('never refreshes a pending card for a revoked post', async () => {
  const text = 'https://example.org/article';
  const post = cached('one', text);
  post.documentsPending = true;
  records.mockResolvedValue([row('one', text)]);
  authorize.mockResolvedValue(allow());
  hydrate.mockResolvedValue([]);
  const result = await revalidateAnonymousFeed({
    page: { items: [post], totalCount: 1, hasMore: false },
    revisions: { one: postRevision(row('one', text)) },
    unratedMaterialAllowed: true,
  });
  expect(result.items).toEqual([]);
  expect(cachedCards).not.toHaveBeenCalled();
});
