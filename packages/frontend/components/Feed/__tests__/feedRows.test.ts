/**
 * Unit tests for the shared feed-row model: `buildFeedRows` splicing the server's
 * recommendation-card placements between post slices, and the row key / recycle
 * bucket helpers for both branches of the `FeedRow` union.
 *
 * Only the PURE row-building functions are exercised, so the render-side imports
 * of `feedRows.tsx` (PostItem, the interstitial cards, Bloom, the hover store) are
 * mocked out: they pull the whole component tree into the jest-expo environment
 * and none of them participate in row construction.
 */

import React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import type { FeedInterstitialSlot, FeedPostSlice, HydratedPost } from '@mention/shared-types';
import {
  buildFeedRows,
  renderFeedRow,
  type RenderFeedRowDeps,
  feedRowKey,
  feedRowType,
  type FeedRow,
  type InterstitialFeedRow,
  type PostFeedRow,
  boundFeedRows,
  canLoadMoreFeed,
} from '../feedRows';

(globalThis as { __DEV__?: boolean }).__DEV__ = false;

// Hoisted above the imports by babel-jest, so `feedRows` resolves these mocks.
jest.mock('../PostItem', () => ({ __esModule: true, default: () => null }));
jest.mock('../PostErrorBoundary', () => ({ __esModule: true, PostErrorBoundary: () => null }));
/** Mounts of the recommendation card — one per React instance, not per render. */
let mockInterstitialMounts = 0;
jest.mock('../interstitials/FeedInterstitial', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  return {
    __esModule: true,
    default: function MockFeedInterstitial() {
      useEffect(() => {
        mockInterstitialMounts += 1;
      }, []);
      return null;
    },
  };
});
jest.mock('@oxy.so/bloom/subtle-hover', () => ({ __esModule: true, SubtleHover: () => null }));
jest.mock('@/stores/threadHoverStore', () => ({
  __esModule: true,
  useThreadHoverStore: () => undefined,
}));

// ── Fixtures ────────────────────────────────────────────────────────────────

/** Minimal post shape the row builder actually reads: `id` and `user.id`. */
function post(id: string, authorId: string = 'author-1'): HydratedPost {
  return { id, user: { id: authorId } } as unknown as HydratedPost;
}

/** A standalone (single-post) slice. Its key mirrors the backend's: the post id. */
function slice(id: string, authorId?: string): FeedPostSlice {
  return {
    _sliceKey: id,
    isIncompleteThread: false,
    items: [
      {
        post: post(id, authorId),
        isThreadParent: false,
        isThreadChild: false,
        isThreadLastChild: false,
      },
    ],
  };
}

/** A thread slice: several posts under ONE slice key (the backend joins ids with '+'). */
function threadSlice(ids: string[], authorId?: string): FeedPostSlice {
  return {
    _sliceKey: ids.join('+'),
    isIncompleteThread: false,
    items: ids.map((id, i) => ({
      post: post(id, authorId),
      isThreadParent: i < ids.length - 1,
      isThreadChild: i > 0,
      isThreadLastChild: i === ids.length - 1 && i > 0,
    })),
  };
}

function slot(kind: FeedInterstitialSlot['kind'], afterSliceKey: string): FeedInterstitialSlot {
  return { key: `int:${kind}:${afterSliceKey}`, kind, afterSliceKey };
}

const NO_BLOCKS = new Set<string>();

function build(params: {
  postFilter?: Parameters<typeof buildFeedRows>[0]['postFilter'];
  leadingPostId?: string;
  slices?: FeedPostSlice[];
  socialContexts?: NonNullable<FeedPostSlice['socialContext']>[];
  items?: HydratedPost[];
  interstitials?: FeedInterstitialSlot[];
  blockedSet?: Set<string>;
  hiddenRecommendations?: Set<string>;
}): FeedRow[] {
  return buildFeedRows({
    postFilter: params.postFilter,
    leadingPostId: params.leadingPostId,
    slices: params.slices,
    socialContexts: params.socialContexts,
    items: params.items ?? [],
    interstitials: params.interstitials,
    type: 'for_you',
    blockedSet: params.blockedSet ?? NO_BLOCKS,
    hiddenRecommendations: params.hiddenRecommendations,
  });
}

/** Narrowing helpers — a failed cast here would silently pass a wrong assertion. */
function asPost(row: FeedRow): PostFeedRow {
  if (row.kind !== 'post') throw new Error(`expected a post row, got ${row.kind}`);
  return row;
}

function asInterstitial(row: FeedRow): InterstitialFeedRow {
  if (row.kind !== 'interstitial') throw new Error(`expected an interstitial row, got ${row.kind}`);
  return row;
}

/** The row layout as a readable list: post ids and card kinds in feed order. */
function layout(rows: FeedRow[]): string[] {
  return rows.map((row) => (row.kind === 'post' ? String(row.item.id) : `card:${row.slot.kind}`));
}

// ── Placement ───────────────────────────────────────────────────────────────

describe('scoped feeds', () => {
  it('removes unrelated posts including parents and recommendations without bypassing blocks', () => {
    const params = {
      postFilter: ({ id }: { id: string }) => id !== 'unrelated',
      blockedSet: new Set(['blocked']),
    };
    const thread = threadSlice(['unrelated', 'matches']);
    const rows = build({
      ...params,
      slices: [thread, slice('hidden', 'blocked')],
      interstitials: [slot('suggestedUsers', thread._sliceKey)],
    });
    expect(layout(rows)).toEqual(['matches']);
    expect(asPost(rows[0])).toMatchObject({ isThreadChild: false, isThreadParent: false });
    expect(asPost(rows[0]).threadOpenId).toBeUndefined();
    expect(
      layout(
        build({
          ...params,
          items: [post('hidden', 'blocked'), post('matches'), post('unrelated')],
        }),
      ),
    ).toEqual(['matches']);
  });
});

describe('buildFeedRows — interstitial placement', () => {
  it('splices a slot directly after its anchor slice', () => {
    const rows = build({
      slices: [slice('p1'), slice('p2'), slice('p3')],
      interstitials: [slot('suggestedUsers', 'p2')],
    });

    expect(layout(rows)).toEqual(['p1', 'p2', 'card:suggestedUsers', 'p3']);
    expect(asInterstitial(rows[2]).slot.afterSliceKey).toBe('p2');
  });

  it('splices a slot after the LAST row of a thread slice, never inside the thread', () => {
    const thread = threadSlice(['t1', 't2', 't3']);
    const rows = build({
      slices: [slice('p1'), thread, slice('p2')],
      interstitials: [slot('suggestedFeeds', thread._sliceKey)],
    });

    expect(layout(rows)).toEqual(['p1', 't1', 't2', 't3', 'card:suggestedFeeds', 'p2']);
  });

  it('places a slot anchored to the last slice at the very end of the feed', () => {
    const rows = build({
      slices: [slice('p1'), slice('p2')],
      interstitials: [slot('suggestedStarterPacks', 'p2')],
    });

    expect(layout(rows)).toEqual(['p1', 'p2', 'card:suggestedStarterPacks']);
  });

  it('discards a slot whose anchor slice was dropped by the blocked-author filter', () => {
    const rows = build({
      slices: [slice('p1', 'author-1'), slice('p2', 'blocked-author'), slice('p3', 'author-1')],
      interstitials: [slot('suggestedUsers', 'p2')],
      blockedSet: new Set(['blocked-author']),
    });

    // p2 never made it into the rows, so its card must not re-anchor elsewhere.
    expect(layout(rows)).toEqual(['p1', 'p3']);
  });

  it('keeps the surviving slots when a sibling slot is discarded, and renumbers ordinals over what was emitted', () => {
    const rows = build({
      slices: [slice('p1', 'author-1'), slice('p2', 'blocked-author'), slice('p3', 'author-1')],
      interstitials: [slot('suggestedUsers', 'p2'), slot('suggestedFeeds', 'p3')],
      blockedSet: new Set(['blocked-author']),
    });

    expect(layout(rows)).toEqual(['p1', 'p3', 'card:suggestedFeeds']);
    // The discarded slot must not burn ordinal 0 — the emitted card is the first.
    expect(asInterstitial(rows[2]).ordinal).toBe(0);
  });

  it('discards a slot whose anchor slice is not in the feed at all', () => {
    const rows = build({
      slices: [slice('p1')],
      interstitials: [slot('suggestedUsers', 'p-does-not-exist')],
    });

    expect(layout(rows)).toEqual(['p1']);
  });

  it('numbers ordinals correlatively in feed order', () => {
    const rows = build({
      slices: [slice('p1'), slice('p2'), slice('p3')],
      interstitials: [
        slot('suggestedUsers', 'p1'),
        slot('suggestedFeeds', 'p2'),
        slot('suggestedStarterPacks', 'p3'),
      ],
    });

    const ordinals = rows
      .filter((r) => r.kind === 'interstitial')
      .map((r) => asInterstitial(r).ordinal);
    expect(ordinals).toEqual([0, 1, 2]);
    expect(layout(rows)).toEqual([
      'p1',
      'card:suggestedUsers',
      'p2',
      'card:suggestedFeeds',
      'p3',
      'card:suggestedStarterPacks',
    ]);
  });

  it('anchors on the flat-items path too (a single-post slice key is the post id)', () => {
    const rows = build({
      items: [post('p1'), post('p2')],
      interstitials: [slot('suggestedUsers', 'p1')],
    });

    expect(layout(rows)).toEqual(['p1', 'card:suggestedUsers', 'p2']);
  });

  it('emits no card for an empty feed', () => {
    const rows = build({ items: [], interstitials: [slot('suggestedUsers', 'p1')] });
    expect(rows).toEqual([]);
  });
});

// ── Regression guard: a feed without interstitials is unchanged ──────────────

describe('buildFeedRows — no interstitials (regression guard)', () => {
  const slices = [slice('p1'), threadSlice(['t1', 't2']), slice('p2')];

  it('produces the same rows whether the field is absent or an empty array', () => {
    const withoutField = build({ slices });
    const withEmptyArray = build({ slices, interstitials: [] });

    expect(withoutField).toEqual(withEmptyArray);
    expect(withoutField.every((row) => row.kind === 'post')).toBe(true);
    expect(layout(withoutField)).toEqual(['p1', 't1', 't2', 'p2']);
  });

  it('carries the thread state of every post row through untouched', () => {
    const rows = build({ slices });
    const [p1, t1, t2, p2] = rows.map(asPost);

    expect(p1).toMatchObject({
      sliceKey: 'p1',
      isThreadParent: false,
      isThreadChild: false,
      nestingDepth: 0,
    });
    expect(t1).toMatchObject({
      sliceKey: 't1+t2',
      isThreadParent: true,
      isThreadChild: false,
      threadOpenId: 't1',
    });
    expect(t2).toMatchObject({
      sliceKey: 't1+t2',
      isThreadParent: false,
      isThreadChild: true,
      isThreadLastChild: true,
      threadOpenId: 't1',
    });
    expect(p2).toMatchObject({ sliceKey: 'p2', isThreadParent: false });
  });
});

describe('buildFeedRows — a boosted reply under its parent', () => {
  it('draws "Reposted by" on the parent heading the slice, not between parent and reply', () => {
    const reposter = { id: 'nate' };
    const repost = {
      ...post('boost-1', 'nate'),
      repost: { originalPost: post('reply-1', 'nate'), actor: reposter },
    } as unknown as HydratedPost;
    const pair = {
      ...threadSlice(['parent-1', 'boost-1']),
      reason: { type: 'replyContext' as const },
    };
    pair.items[1] = { ...pair.items[1], post: repost };

    const [head, reply] = build({ slices: [pair] }).map(asPost);

    // Either row opens the reply (the slice's subject), not the parent above it.
    expect(head.threadOpenId).toBe('reply-1');
    expect(reply.threadOpenId).toBe('reply-1');

    expect(head).toMatchObject({ headReposter: reposter });
    expect(head.repostShownAbove).toBeUndefined();
    expect(reply).toMatchObject({ repostShownAbove: true });
    expect(reply.headReposter).toBeUndefined();
  });
});

// ── Row identity helpers ────────────────────────────────────────────────────

describe('feedRowKey', () => {
  it('keys a standalone post row by its post id', () => {
    const [row] = build({ slices: [slice('p1')] });
    expect(feedRowKey(row)).toBe('p1');
  });

  it('scopes a thread post row by its slice key', () => {
    const rows = build({ slices: [threadSlice(['t1', 't2'])] });
    expect(feedRowKey(rows[0])).toBe('t1+t2:t1');
    expect(feedRowKey(rows[1])).toBe('t1+t2:t2');
  });

  it('keys an interstitial row by the slot key the server issued', () => {
    const rows = build({ slices: [slice('p1')], interstitials: [slot('suggestedUsers', 'p1')] });
    expect(feedRowKey(rows[1])).toBe('int:suggestedUsers:p1');
  });

  it('gives every row of a feed a distinct key', () => {
    const rows = build({
      slices: [slice('p1'), threadSlice(['t1', 't2']), slice('p2')],
      interstitials: [slot('suggestedUsers', 'p1'), slot('suggestedFeeds', 'p2')],
    });
    const keys = rows.map(feedRowKey);
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('drops an overlapping post from a later slice and recomputes thread flags', () => {
    const rows = build({
      slices: [threadSlice(['p1', 'p2']), threadSlice(['p2', 'p3'])],
    });

    expect(layout(rows)).toEqual(['p1', 'p2', 'p3']);
    expect(asPost(rows[2])).toMatchObject({
      sliceKey: 'p2+p3',
      isThreadParent: false,
      isThreadChild: false,
      isThreadLastChild: false,
      threadOpenId: 'p2',
    });
    expect(new Set(rows.map(feedRowKey)).size).toBe(rows.length);
  });

  it('keeps only one row when malformed input repeats an interstitial key', () => {
    const duplicate = slot('suggestedUsers', 'p1');
    const rows = build({
      slices: [slice('p1')],
      interstitials: [duplicate, duplicate],
    });

    expect(layout(rows)).toEqual(['p1', 'card:suggestedUsers']);
    expect(new Set(rows.map(feedRowKey)).size).toBe(rows.length);
  });
});

describe('feedRowType', () => {
  it('buckets a plain post row as a post', () => {
    const [row] = build({ slices: [slice('p1')] });
    expect(feedRowType(row)).toBe('post');
  });

  it('buckets thread rows by their thread position', () => {
    const rows = build({ slices: [threadSlice(['t1', 't2'])] });
    expect(feedRowType(rows[0])).toBe('threadParent');
    expect(feedRowType(rows[1])).toBe('threadChild');
  });

  it('uses only canonical hydrated relations for boost, quote, and reply buckets', () => {
    const original = post('original');
    const quoted = post('quoted');
    const repost = {
      ...post('boost'),
      originalPost: original,
      repost: {
        actor: post('booster').user,
        originalPost: original,
      },
    };
    const quote = {
      ...post('quote'),
      // Hydration currently exposes the quote through both fields; the
      // specific `quotedPost` relation must win over `originalPost`.
      originalPost: quoted,
      quotedPost: quoted,
    };
    const reply = {
      ...post('reply'),
      parentPostId: 'parent',
    };

    const rows = build({ items: [repost, quote, reply] });
    expect(rows.map(feedRowType)).toEqual(['repost', 'quote', 'reply']);
  });

  it('gives each interstitial kind its own recycle bucket, distinct from any post bucket', () => {
    const rows = build({
      slices: [slice('p1'), slice('p2'), slice('p3')],
      interstitials: [
        slot('suggestedUsers', 'p1'),
        slot('suggestedFeeds', 'p2'),
        slot('suggestedStarterPacks', 'p3'),
      ],
    });

    const cardTypes = rows.filter((r) => r.kind === 'interstitial').map(feedRowType);
    expect(cardTypes).toEqual([
      'interstitial:suggestedUsers',
      'interstitial:suggestedFeeds',
      'interstitial:suggestedStarterPacks',
    ]);

    const postTypes = new Set(rows.filter((r) => r.kind === 'post').map(feedRowType));
    for (const cardType of cardTypes) {
      expect(postTypes.has(cardType)).toBe(false);
    }
  });
});

describe('embedded preview bound (#1103)', () => {
  // An embedded Feed is not virtualized, so its row count IS its mounted-row
  // count; `previewLimit` caps it and stops paging.
  it('caps the rows at the preview limit and leaves unbounded feeds untouched', () => {
    const rows = Array.from({ length: 25 }, (_, i) => i);
    expect(boundFeedRows(rows, 10)).toHaveLength(10);
    expect(boundFeedRows(rows, 10)[9]).toBe(9);
    expect(boundFeedRows(rows, undefined)).toBe(rows);
    expect(boundFeedRows(rows, 40)).toBe(rows);
    expect(boundFeedRows(rows, 0)).toEqual([]);
  });

  it('never pages a bounded preview', () => {
    expect(canLoadMoreFeed({ previewLimit: 10, hasMore: true, isLoading: false })).toBe(false);
    expect(canLoadMoreFeed({ hasMore: true, isLoading: false })).toBe(true);
    expect(canLoadMoreFeed({ hasMore: true, isLoading: true })).toBe(false);
    expect(canLoadMoreFeed({ hasMore: false, isLoading: false })).toBe(false);
  });
});

// A boost and the post it boosts are two entries with two ids. The profile of an
// account that boosted its own post drew the post twice in a row (#1140).
describe('one post, one row', () => {
  /** A boost wrapper of `originalId`, the shape hydration emits. */
  function repostOf(repostId: string, originalId: string, actorId = 'author-1'): HydratedPost {
    return {
      ...post(repostId, actorId),
      repost: { actor: { id: actorId }, originalPost: post(originalId) },
    } as unknown as HydratedPost;
  }
  function repostSlice(repostId: string, originalId: string, actorId?: string): FeedPostSlice {
    return {
      _sliceKey: repostId,
      isIncompleteThread: false,
      items: [
        {
          post: repostOf(repostId, originalId, actorId),
          isThreadParent: false,
          isThreadChild: false,
          isThreadLastChild: false,
        },
      ],
    };
  }

  it('drops the original when a boost of it was already drawn above (slices)', () => {
    const rows = build({ slices: [repostSlice('boost-1', 'orig'), slice('orig'), slice('other')] });
    expect(layout(rows)).toEqual(['boost-1', 'other']);
  });

  it('drops a later boost of a post already drawn, and a second boost of the same post', () => {
    const rows = build({
      slices: [
        slice('orig'),
        repostSlice('boost-1', 'orig'),
        repostSlice('boost-2', 'orig', 'author-2'),
      ],
    });
    expect(layout(rows)).toEqual(['orig']);
  });

  it('applies the same rule on the flat-items path', () => {
    const rows = build({ items: [repostOf('boost-1', 'orig'), post('orig'), post('other')] });
    expect(layout(rows)).toEqual(['boost-1', 'other']);
  });

  it('keeps distinct quote commentary when its original was already shown', () => {
    const original = post('original');
    const quotes = ['quote-1', 'quote-2'].map((id) => ({
      ...post(id),
      content: { text: `Commentary ${id}` },
      quotedPost: original,
      originalPost: original,
    }));
    const items = [original, ...quotes];
    expect(layout(build({ items }))).toEqual(['original', 'quote-1', 'quote-2']);
    const slices = items.map((item) => ({
      ...slice(item.id),
      items: [
        { post: item, isThreadParent: false, isThreadChild: false, isThreadLastChild: false },
      ],
    }));
    expect(layout(build({ slices }))).toEqual(['original', 'quote-1', 'quote-2']);
  });

  it('never removes a post from a thread slice', () => {
    const rows = build({
      slices: [repostSlice('boost-1', 'root'), threadSlice(['root', 'reply'])],
    });
    expect(layout(rows)).toEqual(['boost-1', 'root', 'reply']);
  });

  it('a boost by a blocked account does not hide the original', () => {
    const rows = build({
      items: [repostOf('boost-1', 'orig', 'blocked'), post('orig')],
      blockedSet: new Set(['blocked']),
    });
    expect(layout(rows)).toEqual(['orig']);
  });
});

function Cell({ row }: { row: FeedRow }) {
  const deps = { router: {}, threadLineColor: '#000' } as unknown as RenderFeedRowDeps;
  return renderFeedRow(row, deps);
}

describe('renderFeedRow — a recycled cell never inherits another card', () => {
  // FlashList recycles a cell across rows of the same type, so two "who to
  // follow" cards in one scroll can land in ONE React instance. Without a key
  // per slot, the second card would inherit the first one's state: its
  // dismissals, its carousel's scroll position — and the flag that says its
  // impression was already reported, so the second card would never count as
  // seen.
  it('remounts the card when the cell is recycled for a different slot of the same kind', () => {
    const [first, second] = build({
      slices: [slice('p1'), slice('p2')],
      interstitials: [slot('suggestedUsers', 'p1'), slot('suggestedUsers', 'p2')],
    }).filter((row) => row.kind === 'interstitial');
    mockInterstitialMounts = 0;

    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(React.createElement(Cell, { row: first }));
    });
    act(() => renderer.update(React.createElement(Cell, { row: first })));
    expect(mockInterstitialMounts).toBe(1);

    act(() => renderer.update(React.createElement(Cell, { row: second })));
    expect(mockInterstitialMounts).toBe(2);
    act(() => renderer.unmount());
  });
});

describe('profile pinned post deduplication', () => {
  it.each(['flat', 'slices'])(
    'excludes the pinned post across pages and restores it on unpin (%s)',
    (mode) => {
      const data =
        mode === 'flat'
          ? { items: [post('latest'), post('older'), post('latest')] }
          : { slices: [slice('latest'), slice('older'), slice('latest')] };
      expect(build({ ...data, leadingPostId: 'latest' }).map((row) => asPost(row).item.id)).toEqual(
        ['older'],
      );
      expect(build(data).map((row) => asPost(row).item.id)).toEqual(['latest', 'older']);
      expect(build({ ...data, leadingPostId: 'older' }).map((row) => asPost(row).item.id)).toEqual([
        'latest',
      ]);
    },
  );

  it('recomputes thread positions after excluding the pinned parent', () => {
    const rows = build({ slices: [threadSlice(['pinned', 'reply'])], leadingPostId: 'pinned' });
    expect(rows).toHaveLength(1);
    expect(asPost(rows[0]).item.id).toBe('reply');
    expect(asPost(rows[0]).isThreadChild).toBe(false);
  });
});

describe('reply branches', () => {
  function reply(id: string, parentPostId: string, replies = 0): HydratedPost {
    return { ...post(id), parentPostId, engagement: { replies } } as HydratedPost;
  }
  function branches(items: HydratedPost[], blockedSet = NO_BLOCKS) {
    return buildFeedRows({
      items,
      type: 'replies',
      blockedSet,
      threaded: true,
      threadPostId: 'focus',
    }).map(asPost);
  }

  it('keeps a sibling trunk through descendants and closes each independent conversation', () => {
    const rows = branches([
      reply('a', 'focus', 2),
      reply('b', 'a', 1),
      reply('c', 'b'),
      reply('d', 'a'),
      reply('e', 'focus'),
    ]);
    expect(rows.map((row) => [row.item.id, row.nestingDepth, row.replyBranch])).toEqual([
      ['a', 0, { continuingDepths: [], endsGroup: false }],
      ['b', 1, { continuingDepths: [0], endsGroup: false }],
      ['c', 2, { continuingDepths: [0], endsGroup: false }],
      ['d', 1, { continuingDepths: [], endsGroup: true }],
      ['e', 0, { continuingDepths: [], endsGroup: true }],
    ]);
    // A nested reply has an elbow to its actual parent, never a straight line
    // implying it answers the previous flattened row (which may be a cousin).
    expect(rows.every((row) => !row.isThreadChild)).toBe(true);
    expect(rows.filter((row) => row.isThreadParent).map((row) => row.item.id)).toEqual(['a', 'b']);
  });

  it('offers the conversation when the bounded preview omits children', () => {
    const rows = branches([reply('a', 'focus', 5), reply('b', 'a', 2)]);
    expect(rows[0]).toMatchObject({ isIncompleteThread: true, truncatedChildCount: 4 });
    expect(rows[1]).toMatchObject({ isIncompleteThread: true, truncatedChildCount: 2 });
  });

  it('caps indentation and offers deeper replies without drawing a dangling outgoing line', () => {
    const rows = branches([
      reply('a', 'focus'),
      reply('b', 'a'),
      reply('c', 'b'),
      reply('d', 'c'),
      reply('e', 'd'),
    ]);
    expect(rows.map((row) => row.item.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(rows[3]).toMatchObject({
      nestingDepth: 3,
      isThreadParent: false,
      isIncompleteThread: true,
      truncatedChildCount: 1,
      replyBranch: { continuingDepths: [], endsGroup: true },
    });
  });

  it('does not connect replies whose parent is absent or filtered', () => {
    const hidden = { ...reply('a', 'focus'), user: { id: 'blocked' } } as HydratedPost;
    const rows = branches([hidden, reply('b', 'a'), reply('c', 'missing')], new Set(['blocked']));
    expect(rows.map((row) => [row.nestingDepth, row.replyBranch?.endsGroup])).toEqual([
      [0, true],
      [0, true],
    ]);
  });
});

describe('social recommendation evidence', () => {
  const socialContext = {
    type: 'likedBy' as const,
    postId: 'reply',
    actors: [post('liker', 'liker-actor').user],
    total: 1,
  };

  it('labels only the target inside a reply slice and keeps the grouping reason', () => {
    const threaded = {
      ...threadSlice(['parent', 'reply']),
      reason: { type: 'replyContext' as const },
      socialContext,
    };
    const rows = build({ slices: [threaded] }).filter((row) => row.kind === 'post');
    expect(rows[0].socialContext).toBeUndefined();
    expect(rows[1].socialContext).toEqual(socialContext);
    expect(rows[1].sliceReason).toEqual({ type: 'replyContext' });
  });

  it('uses the separate native evidence without attaching it to stored posts', () => {
    const items = [post('parent'), post('reply')];
    const rows = build({ items, socialContexts: [socialContext] }).filter(
      (row) => row.kind === 'post',
    );
    expect(rows[0].socialContext).toBeUndefined();
    expect(rows[1].socialContext).toEqual(socialContext);
    expect(items[1]).not.toHaveProperty('socialContext');
  });

  it('withholds a stale social label when its named actor is now blocked', () => {
    const blockedSet = new Set([socialContext.actors[0].id]);
    const sliced = { ...slice('reply'), socialContext };
    for (const rows of [
      build({ slices: [sliced], blockedSet }),
      build({ items: [post('reply')], socialContexts: [socialContext], blockedSet }),
    ]) {
      expect(rows).toHaveLength(1);
      expect(rows[0].kind === 'post' && rows[0].socialContext).toBeUndefined();
    }
  });
});

it('omits recommendations from flat pages and from slices before deriving thread connectors', () => {
  const hiddenRecommendations = new Set(['a']);
  const items = [post('a'), post('b')];
  const slices = [threadSlice(['a', 'b'])];
  expect(layout(build({ items, hiddenRecommendations }))).toEqual(['b']);
  const rows = build({ slices, hiddenRecommendations });
  expect(layout(rows)).toEqual(['b']);
  expect(asPost(rows[0]).isThreadChild).toBeFalsy();
  expect(layout(build({ slices }))).toEqual(['a', 'b']);
  expect(layout(build({ items }))).toEqual(['a', 'b']);
});
