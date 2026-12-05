/**
 * MentionFeed's row model (`Sources/MentionFeed/FeedRows.bloom`) against `feedRows.tsx`'s
 * `buildFeedRows`: the same input gives the same rows, keys and recycle buckets.
 *
 * Every `buildFeedRows` case of `feedRows.test.ts` runs here through `both`, which builds the rows
 * with each model, requires them equal, and hands back the Bloom rows for the case's own
 * assertions. The fixtures below add threads and reposts, and a seeded generator compares the two
 * over thousands of random feeds.
 */

import type {
  FeedInterstitialSlot,
  FeedPostSlice,
  FeedType,
  HydratedPost,
  PostUser,
} from '@mention/shared-types';
import {
  buildFeedRows as buildTsRows,
  feedRowKey as tsRowKey,
  feedRowType as tsRowType,
  type BuildFeedRowsParams,
  type FeedRow as TsFeedRow,
} from '../feedRows';
import {
  buildFeedRows as buildBloomRows,
  feedRowKey as bloomRowKey,
  feedRowType as bloomRowType,
  type FeedLocalStamp,
  type FeedRow as BloomFeedRow,
  type FeedRowsInput,
} from '@/Sources/MentionFeed/FeedRows.bloom';

(globalThis as { __DEV__?: boolean }).__DEV__ = false;

// `feedRows.tsx` renders too; none of its render-side imports take part in building rows.
jest.mock('../PostItem', () => ({ __esModule: true, default: () => null }));
jest.mock('../PostErrorBoundary', () => ({ __esModule: true, PostErrorBoundary: () => null }));
jest.mock('../interstitials/FeedInterstitialSlot', () => ({
  __esModule: true,
  default: () => null,
}));
jest.mock('@oxy.so/bloom/subtle-hover', () => ({ __esModule: true, SubtleHover: () => null }));
jest.mock('@/stores/threadHoverStore', () => ({
  __esModule: true,
  useThreadHoverStore: () => undefined,
  enterThreadHover: () => undefined,
  leaveThreadHover: () => undefined,
}));

// ── The two models side by side ─────────────────────────────────────────────

/** The cache's local fields `buildFeedRows` reads off a post (`db/schema.ts`' `FeedItem`). */
type LocalPost = HydratedPost & { isLocalNew?: boolean; date?: string };

/** The Bloom model's input for the TS model's params: the cache's local marks, and the clock. */
function bloomInput(params: BuildFeedRowsParams, now: number): FeedRowsInput {
  // By id, the first post of an id winning: the one the page keeps (`deduplicateItems`).
  const localStamps = new Map<string, FeedLocalStamp>();
  for (const item of params.items as LocalPost[]) {
    if (localStamps.has(item.id)) continue;
    localStamps.set(item.id, { isLocalNew: Boolean(item.isLocalNew), date: item.date });
  }
  return {
    slices: params.slices,
    socialContexts: params.socialContexts,
    items: params.items,
    feedType: params.type,
    currentUserId: params.currentUserId,
    blockedSet: params.blockedSet,
    threaded: Boolean(params.threaded),
    threadPostId: params.threadPostId,
    interstitials: params.interstitials,
    leadingPostId: params.leadingPostId,
    localStamps,
    now,
  } as unknown as FeedRowsInput;
}

/** A Bloom row in the TS row's shape (`{ kind: 'post', …row }`; `repostShownAbove` only when set). */
function asTsShape(row: BloomFeedRow): unknown {
  if (row.kind === 'interstitial')
    return { kind: 'interstitial', slot: row.slot, ordinal: row.ordinal };
  const { repostShownAbove, ...rest } = row.row;
  return { kind: 'post', ...rest, ...(repostShownAbove && { repostShownAbove: true }) };
}

/** Drops the keys TS writes as `undefined`, so the two shapes compare strictly. */
function defined(value: unknown): unknown {
  return JSON.parse(JSON.stringify(value));
}

const NOW = Date.parse('2026-12-01T12:00:00.000Z');

/** Both models over one input: their rows, keys and buckets must agree. Gives the Bloom rows. */
function both(params: BuildFeedRowsParams): BloomFeedRow[] {
  const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(NOW);
  let tsRows: TsFeedRow[];
  try {
    tsRows = buildTsRows(params);
  } finally {
    nowSpy.mockRestore();
  }
  const bloomRows = [...buildBloomRows(bloomInput(params, NOW))];
  expect(defined(bloomRows.map(asTsShape))).toEqual(defined(tsRows));
  expect(bloomRows.map(bloomRowKey)).toEqual(tsRows.map(tsRowKey));
  expect(bloomRows.map(bloomRowType)).toEqual(tsRows.map(tsRowType));
  return bloomRows;
}

// ── Fixtures (feedRows.test.ts' own) ────────────────────────────────────────

function post(id: string, authorId: string = 'author-1'): HydratedPost {
  return { id, user: { id: authorId } } as unknown as HydratedPost;
}

function item(p: HydratedPost) {
  return { post: p, isThreadParent: false, isThreadChild: false, isThreadLastChild: false };
}

function slice(id: string, authorId?: string): FeedPostSlice {
  return { _sliceKey: id, isIncompleteThread: false, items: [item(post(id, authorId))] };
}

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
    items: [item(repostOf(repostId, originalId, actorId))],
  };
}

const NO_BLOCKS = new Set<string>();

function build(params: {
  leadingPostId?: string;
  slices?: FeedPostSlice[];
  socialContexts?: NonNullable<FeedPostSlice['socialContext']>[];
  items?: HydratedPost[];
  interstitials?: FeedInterstitialSlot[];
  blockedSet?: Set<string>;
  type?: FeedType;
  currentUserId?: string;
}): BloomFeedRow[] {
  return both({
    leadingPostId: params.leadingPostId,
    slices: params.slices,
    socialContexts: params.socialContexts,
    items: params.items ?? [],
    interstitials: params.interstitials,
    type: params.type ?? 'for_you',
    currentUserId: params.currentUserId,
    blockedSet: params.blockedSet ?? NO_BLOCKS,
  });
}

type BloomPostRow = Extract<BloomFeedRow, { kind: 'post' }>['row'];

function asPost(row: BloomFeedRow): BloomPostRow {
  if (row.kind !== 'post') throw new Error(`expected a post row, got ${row.kind}`);
  return row.row;
}

function layout(rows: BloomFeedRow[]): string[] {
  return rows.map((row) =>
    row.kind === 'post' ? String(row.row.item.id) : `card:${row.slot.kind}`,
  );
}

// ── feedRows.test.ts, on both models ────────────────────────────────────────

describe('interstitial placement', () => {
  it('splices a slot directly after its anchor slice', () => {
    const rows = build({
      slices: [slice('p1'), slice('p2'), slice('p3')],
      interstitials: [slot('suggestedUsers', 'p2')],
    });
    expect(layout(rows)).toEqual(['p1', 'p2', 'card:suggestedUsers', 'p3']);
  });

  it('splices a slot after the LAST row of a thread slice', () => {
    const thread = threadSlice(['t1', 't2', 't3']);
    const rows = build({
      slices: [slice('p1'), thread, slice('p2')],
      interstitials: [slot('suggestedFeeds', thread._sliceKey)],
    });
    expect(layout(rows)).toEqual(['p1', 't1', 't2', 't3', 'card:suggestedFeeds', 'p2']);
  });

  it('places a slot anchored to the last slice at the very end', () => {
    const rows = build({
      slices: [slice('p1'), slice('p2')],
      interstitials: [slot('suggestedStarterPacks', 'p2')],
    });
    expect(layout(rows)).toEqual(['p1', 'p2', 'card:suggestedStarterPacks']);
  });

  it('discards a slot whose anchor was dropped by the blocked-author filter', () => {
    const rows = build({
      slices: [slice('p1'), slice('p2', 'blocked-author'), slice('p3')],
      interstitials: [slot('suggestedUsers', 'p2'), slot('suggestedFeeds', 'p3')],
      blockedSet: new Set(['blocked-author']),
    });
    expect(layout(rows)).toEqual(['p1', 'p3', 'card:suggestedFeeds']);
    expect(rows[2]).toMatchObject({ kind: 'interstitial', ordinal: 0 });
  });

  it('discards a slot whose anchor is not in the feed', () => {
    expect(
      layout(build({ slices: [slice('p1')], interstitials: [slot('suggestedUsers', 'nope')] })),
    ).toEqual(['p1']);
  });

  it('numbers ordinals in feed order', () => {
    const rows = build({
      slices: [slice('p1'), slice('p2'), slice('p3')],
      interstitials: [
        slot('suggestedUsers', 'p1'),
        slot('suggestedFeeds', 'p2'),
        slot('suggestedStarterPacks', 'p3'),
      ],
    });
    expect(rows.flatMap((r) => (r.kind === 'interstitial' ? [r.ordinal] : []))).toEqual([0, 1, 2]);
  });

  it('anchors on the flat path too, and emits nothing for an empty feed', () => {
    expect(
      layout(
        build({ items: [post('p1'), post('p2')], interstitials: [slot('suggestedUsers', 'p1')] }),
      ),
    ).toEqual(['p1', 'card:suggestedUsers', 'p2']);
    expect(build({ items: [], interstitials: [slot('suggestedUsers', 'p1')] })).toEqual([]);
  });

  it('keeps one row when malformed input repeats a slot key', () => {
    const duplicate = slot('suggestedUsers', 'p1');
    expect(layout(build({ slices: [slice('p1')], interstitials: [duplicate, duplicate] }))).toEqual(
      ['p1', 'card:suggestedUsers'],
    );
  });
});

describe('thread state', () => {
  it('carries each slice row through, with the thread opening at its root', () => {
    const rows = build({ slices: [slice('p1'), threadSlice(['t1', 't2']), slice('p2')] }).map(
      asPost,
    );
    expect(rows[1]).toMatchObject({ sliceKey: 't1+t2', isThreadParent: true, threadOpenId: 't1' });
    expect(rows[2]).toMatchObject({
      isThreadChild: true,
      isThreadLastChild: true,
      threadOpenId: 't1',
    });
    expect(rows[0].threadOpenId).toBeUndefined();
  });

  it('drops an overlapping post from a later slice and recomputes the flags', () => {
    const rows = build({ slices: [threadSlice(['p1', 'p2']), threadSlice(['p2', 'p3'])] });
    expect(layout(rows)).toEqual(['p1', 'p2', 'p3']);
    expect(asPost(rows[2])).toMatchObject({
      isThreadParent: false,
      isThreadChild: false,
      threadOpenId: 'p2',
    });
  });

  it('draws "Reposted by" over a reposted reply on the parent heading the slice', () => {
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
    expect(head).toMatchObject({
      threadOpenId: 'reply-1',
      headReposter: reposter,
      repostShownAbove: false,
    });
    expect(reply).toMatchObject({ threadOpenId: 'reply-1', repostShownAbove: true });
    expect(reply.headReposter).toBeUndefined();
  });
});

describe('one post, one row', () => {
  it('drops the original under a repost of it, and later reposts of a drawn post', () => {
    expect(
      layout(build({ slices: [repostSlice('boost-1', 'orig'), slice('orig'), slice('other')] })),
    ).toEqual(['boost-1', 'other']);
    expect(
      layout(
        build({
          slices: [
            slice('orig'),
            repostSlice('boost-1', 'orig'),
            repostSlice('boost-2', 'orig', 'author-2'),
          ],
        }),
      ),
    ).toEqual(['orig']);
    expect(
      layout(build({ items: [repostOf('boost-1', 'orig'), post('orig'), post('other')] })),
    ).toEqual(['boost-1', 'other']);
  });

  it('keeps quotes of a drawn post, and never removes a post from a thread', () => {
    const original = post('original');
    const quotes = ['quote-1', 'quote-2'].map((id) => ({
      ...post(id),
      quotedPost: original,
      originalPost: original,
    }));
    expect(layout(build({ items: [original, ...quotes] }))).toEqual([
      'original',
      'quote-1',
      'quote-2',
    ]);
    expect(
      layout(
        build({ slices: [original, ...quotes].map((p) => ({ ...slice(p.id), items: [item(p)] })) }),
      ),
    ).toEqual(['original', 'quote-1', 'quote-2']);
    expect(
      layout(build({ slices: [repostSlice('boost-1', 'root'), threadSlice(['root', 'reply'])] })),
    ).toEqual(['boost-1', 'root', 'reply']);
  });

  it('does not hide an original behind a repost by a blocked account', () => {
    expect(
      layout(
        build({
          items: [repostOf('boost-1', 'orig', 'blocked'), post('orig')],
          blockedSet: new Set(['blocked']),
        }),
      ),
    ).toEqual(['orig']);
  });
});

describe('pinned post', () => {
  it.each(['flat', 'slices'])('is left out across pages and back on unpin (%s)', (mode) => {
    const data =
      mode === 'flat'
        ? { items: [post('latest'), post('older'), post('latest')] }
        : { slices: [slice('latest'), slice('older'), slice('latest')] };
    expect(layout(build({ ...data, leadingPostId: 'latest' }))).toEqual(['older']);
    expect(layout(build(data))).toEqual(['latest', 'older']);
    expect(layout(build({ ...data, leadingPostId: 'older' }))).toEqual(['latest']);
  });

  it('recomputes thread positions after leaving out the pinned parent', () => {
    const rows = build({ slices: [threadSlice(['pinned', 'reply'])], leadingPostId: 'pinned' });
    expect(layout(rows)).toEqual(['reply']);
    expect(asPost(rows[0]).isThreadChild).toBe(false);
  });
});

describe('reply branches', () => {
  function reply(id: string, parentPostId: string, replies = 0): HydratedPost {
    return { ...post(id), parentPostId, engagement: { replies } } as HydratedPost;
  }
  function branches(items: HydratedPost[], blockedSet = NO_BLOCKS) {
    return both({ items, type: 'replies', blockedSet, threaded: true, threadPostId: 'focus' }).map(
      asPost,
    );
  }

  it('keeps a sibling trunk through descendants and closes each conversation', () => {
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
  });

  it('offers the conversation when the preview omits children, and caps indentation', () => {
    const preview = branches([reply('a', 'focus', 5), reply('b', 'a', 2)]);
    expect(preview[0]).toMatchObject({ isIncompleteThread: true, truncatedChildCount: 4 });
    const deep = branches([
      reply('a', 'focus'),
      reply('b', 'a'),
      reply('c', 'b'),
      reply('d', 'c'),
      reply('e', 'd'),
    ]);
    expect(deep.map((row) => row.item.id)).toEqual(['a', 'b', 'c', 'd']);
    expect(deep[3]).toMatchObject({
      nestingDepth: 3,
      isThreadParent: false,
      truncatedChildCount: 1,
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

  it('reads a reply that names itself as its parent as TS does', () => {
    branches([reply('a', 'a', 1), reply('b', 'focus')]);
    branches([reply('a', 'b'), reply('b', 'a'), reply('c', 'focus')]);
  });
});

describe('social evidence', () => {
  const socialContext = {
    type: 'likedBy' as const,
    postId: 'reply',
    actors: [{ id: 'liker' } as PostUser],
    total: 1,
  };

  it('labels only its target, on the sliced and the flat path, and never a blocked actor', () => {
    const threaded = {
      ...threadSlice(['parent', 'reply']),
      reason: { type: 'replyContext' as const },
      socialContext,
    };
    const rows = build({ slices: [threaded] }).map(asPost);
    expect(rows[0].socialContext).toBeUndefined();
    expect(rows[1].socialContext).toEqual(socialContext);
    const flat = build({
      items: [post('parent'), post('reply')],
      socialContexts: [socialContext],
    }).map(asPost);
    expect(flat[1].socialContext).toEqual(socialContext);
    const blockedSet = new Set(['liker']);
    expect(
      asPost(build({ slices: [{ ...slice('reply'), socialContext }], blockedSet })[0])
        .socialContext,
    ).toBeUndefined();
    expect(
      asPost(build({ items: [post('reply')], socialContexts: [socialContext], blockedSet })[0])
        .socialContext,
    ).toBeUndefined();
  });
});

// ── New fixtures: threads and reposts ───────────────────────────────────────

describe('threads', () => {
  it('a self-thread opens at its root; an incomplete one keeps its flag on every row', () => {
    const self = {
      ...threadSlice(['r', 'c1', 'c2']),
      reason: { type: 'selfThread' as const },
      isIncompleteThread: true,
    };
    const rows = build({ slices: [self] }).map(asPost);
    expect(rows.map((r) => [r.threadOpenId, r.isIncompleteThread, r.isThreadLastChild])).toEqual([
      ['r', true, false],
      ['r', true, false],
      ['r', true, true],
    ]);
  });

  it('a reply slice without its parent is a standalone row that opens itself', () => {
    const lone = { ...slice('reply'), reason: { type: 'replyContext' as const } };
    const [row] = build({ slices: [lone] }).map(asPost);
    expect(row).toMatchObject({
      isThreadParent: false,
      isThreadChild: false,
      sliceReason: { type: 'replyContext' },
    });
    expect(row.threadOpenId).toBeUndefined();
  });

  it('a reply slice whose reply is blocked keeps its parent alone, still opening the reply', () => {
    const pair = { ...threadSlice(['parent', 'reply']), reason: { type: 'replyContext' as const } };
    pair.items[1] = item(post('reply', 'blocked'));
    const rows = build({ slices: [pair], blockedSet: new Set(['blocked']) }).map(asPost);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ isThreadParent: false, threadOpenId: 'reply' });
  });

  it('a thread whose middle post an earlier slice drew closes over the gap', () => {
    const rows = build({ slices: [slice('m'), threadSlice(['a', 'm', 'z'])] }).map(asPost);
    expect(rows.map((r) => [r.item.id, r.isThreadParent, r.isThreadChild])).toEqual([
      ['m', false, false],
      ['a', true, false],
      ['z', false, true],
    ]);
  });
});

describe('reposts', () => {
  it('a repost slice keeps its reason and draws its original once', () => {
    const boost = {
      ...repostSlice('b1', 'o1', 'fan'),
      reason: { type: 'repost' as const, actor: { id: 'fan' } as PostUser },
    };
    const rows = build({ slices: [boost, slice('o1')] }).map(asPost);
    expect(rows.map((r) => r.item.id)).toEqual(['b1']);
    expect(rows[0].sliceReason).toEqual({ type: 'repost', actor: { id: 'fan' } });
  });

  it('a repost whose original is gone is its own row, with no reposter line', () => {
    const gone = {
      ...post('b1', 'fan'),
      repost: { actor: { id: 'fan' }, originalPost: null, unavailable: true },
    } as unknown as HydratedPost;
    const pair = { ...threadSlice(['parent', 'b1']), reason: { type: 'replyContext' as const } };
    pair.items[1] = item(gone);
    const rows = build({ slices: [pair, slice('b1')] }).map(asPost);
    expect(rows.map((r) => r.item.id)).toEqual(['parent', 'b1']);
    expect(rows[0].headReposter).toBeUndefined();
    expect(rows[1].repostShownAbove).toBe(false);
  });

  it('a repost of the pinned post is left out with it', () => {
    expect(
      layout(build({ slices: [repostSlice('b1', 'pin'), slice('x')], leadingPostId: 'pin' })),
    ).toEqual(['x']);
    expect(
      layout(build({ items: [repostOf('b1', 'pin'), post('x')], leadingPostId: 'pin' })),
    ).toEqual(['x']);
  });

  it('a repost of a reply under its parent loses its head line when the parent is pinned', () => {
    const pair = { ...threadSlice(['parent', 'b1']), reason: { type: 'replyContext' as const } };
    pair.items[1] = item(repostOf('b1', 'reply', 'fan'));
    const rows = build({ slices: [pair], leadingPostId: 'parent' }).map(asPost);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ repostShownAbove: false, threadOpenId: 'reply' });
  });
});

describe("For you: the reader's fresh posts first", () => {
  const fresh = (id: string, secondsAgo: number, extra: Partial<LocalPost> = {}) =>
    ({
      ...post(id, 'me'),
      date: new Date(NOW - secondsAgo * 1000).toISOString(),
      ...extra,
    }) as LocalPost;

  it('lifts my posts of the last minute, newest first, and leaves older ones in place', () => {
    const items = [post('a'), fresh('old', 120), fresh('m1', 50), post('b'), fresh('m2', 10)];
    expect(layout(build({ items, currentUserId: 'me' }))).toEqual(['m2', 'm1', 'a', 'old', 'b']);
    expect(layout(build({ items, currentUserId: 'me', type: 'following' }))).toEqual([
      'a',
      'old',
      'm1',
      'b',
      'm2',
    ]);
    expect(layout(build({ items }))).toEqual(['a', 'old', 'm1', 'b', 'm2']);
  });

  it('lifts a local new post by anyone, and never a post without a date', () => {
    const items = [
      post('a'),
      fresh('n', 5, { user: { id: 'other' } as PostUser, isLocalNew: true }),
      post('mine', 'me'),
    ];
    expect(layout(build({ items, currentUserId: 'me' }))).toEqual(['n', 'a', 'mine']);
  });
});

// ── Random feeds ────────────────────────────────────────────────────────────

/** A small seeded generator (mulberry32), so a failure names the feed that broke. */
function random(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (n: number) => Math.floor(next() * n);
  const pick = <T>(xs: readonly T[]): T => xs[int(xs.length)];
  return { next, int, pick };
}

const IDS = ['p0', 'p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p7', 'p8', 'p9'];
const AUTHORS = ['me', 'a1', 'a2', 'blocked'];

function randomPost(r: ReturnType<typeof random>): LocalPost {
  const id = r.pick(IDS);
  const p: LocalPost = {
    ...post(id, r.pick(AUTHORS)),
    engagement: { replies: r.int(4) },
  } as unknown as LocalPost;
  const roll = r.next();
  if (roll < 0.2) {
    (p as { repost?: unknown }).repost = {
      actor: { id: r.pick(AUTHORS) },
      originalPost: r.next() < 0.85 ? post(r.pick(IDS)) : null,
    };
  } else if (roll < 0.3) {
    (p as { quotedPost?: unknown }).quotedPost = post(r.pick(IDS));
  }
  if (r.next() < 0.5) p.parentPostId = r.pick([...IDS, 'focus', 'gone']);
  if (r.next() < 0.3) p.date = new Date(NOW - r.int(180) * 1000).toISOString();
  if (r.next() < 0.1) p.isLocalNew = true;
  return p;
}

function randomFeed(seed: number): BuildFeedRowsParams {
  const r = random(seed);
  const sliced = r.next() < 0.5;
  const reasons = [undefined, { type: 'replyContext' as const }, { type: 'selfThread' as const }];
  const slices: FeedPostSlice[] = Array.from({ length: r.int(7) }, (_, s) => {
    const items = Array.from({ length: 1 + r.int(3) }, () => item(randomPost(r)));
    const target = r.pick(items).post;
    return {
      _sliceKey: r.next() < 0.1 ? `dup${r.int(2)}` : `s${s}`,
      items,
      isIncompleteThread: r.next() < 0.2,
      reason: r.pick(reasons),
      ...(r.next() < 0.3 && {
        socialContext: {
          type: 'likedBy' as const,
          postId: target.repost?.originalPost?.id ?? target.id,
          actors: [{ id: r.pick(AUTHORS) } as PostUser],
          total: 1,
        },
      }),
    };
  });
  const items = Array.from({ length: r.int(9) }, () => randomPost(r));
  const anchors = [...slices.map((s) => s._sliceKey), ...IDS, 'nowhere'];
  const kinds = ['suggestedUsers', 'suggestedFeeds', 'trendingTopics'] as const;
  return {
    slices: sliced ? slices : undefined,
    items,
    socialContexts: Array.from({ length: r.int(3) }, () => ({
      type: 'boostedBy' as const,
      postId: r.pick(IDS),
      actors: [{ id: r.pick(AUTHORS) } as PostUser],
      total: 1,
    })),
    interstitials: Array.from({ length: r.int(4) }, () => {
      const kind = r.pick(kinds);
      const at = r.pick(anchors);
      return { key: `int:${kind}:${at}`, kind, afterSliceKey: at };
    }),
    type: r.pick<FeedType>(['for_you', 'following', 'posts', 'replies']),
    currentUserId: r.next() < 0.7 ? 'me' : undefined,
    blockedSet: r.next() < 0.5 ? new Set(['blocked']) : NO_BLOCKS,
    threaded: r.next() < 0.3,
    threadPostId: r.next() < 0.8 ? 'focus' : undefined,
    leadingPostId: r.next() < 0.3 ? r.pick(IDS) : undefined,
  };
}

describe('random feeds', () => {
  it('give the same rows on both models', () => {
    for (let seed = 1; seed <= 3000; seed++) {
      try {
        both(randomFeed(seed));
      } catch (error) {
        throw new Error(`seed ${seed}: ${(error as Error).message}`);
      }
    }
  });
});

describe('keys named like an object member', () => {
  // A `[String: V]` table once read through to JS's object prototype on TS, so an id such as
  // "constructor" found a value in an empty table. Every table the model keeps is read here.
  const ids = ['constructor', 'toString', '__proto__', 'hasOwnProperty'];

  it('anchors cards, labels evidence and nests replies by those ids as TS does', () => {
    const rows = build({
      slices: ids.map((id) => slice(id)),
      interstitials: [slot('suggestedUsers', 'toString')],
      socialContexts: [
        { type: 'likedBy', postId: 'constructor', actors: [{ id: 'liker' } as PostUser], total: 1 },
      ],
    });
    expect(layout(rows)).toEqual([
      'constructor',
      'toString',
      'card:suggestedUsers',
      '__proto__',
      'hasOwnProperty',
    ]);
    expect(rows.filter((row) => row.kind === 'post' && row.row.socialContext)).toHaveLength(0);
    const flat = build({
      items: ids.map((id) => post(id)),
      socialContexts: [
        { type: 'likedBy', postId: 'toString', actors: [{ id: 'liker' } as PostUser], total: 1 },
      ],
    }).map(asPost);
    expect(flat.map((row) => Boolean(row.socialContext))).toEqual([false, true, false, false]);
    const replies = both({
      items: [
        {
          ...post('constructor'),
          parentPostId: 'focus',
          engagement: { replies: 0 },
        } as HydratedPost,
        {
          ...post('toString'),
          parentPostId: 'valueOf',
          engagement: { replies: 0 },
        } as HydratedPost,
      ],
      type: 'replies',
      blockedSet: NO_BLOCKS,
      threaded: true,
      threadPostId: 'focus',
    }).map(asPost);
    expect(replies.map((row) => row.nestingDepth)).toEqual([0, 0]);
  });
});
