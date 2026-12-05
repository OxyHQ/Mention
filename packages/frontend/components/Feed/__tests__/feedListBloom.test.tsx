/**
 * MentionFeed's list (`Sources/MentionFeed/FeedList.bloom`) draws each row as `renderFeedRow`
 * does: PostItem in its place in a thread, the thread's links under it, the opened post routed
 * to the thread's subject, and the caller's card for an interstitial. PostItem itself is
 * MentionPost's and is stood in for here, so what is checked is what the list hands it.
 */

import TestRenderer, { act } from 'react-test-renderer';
import { toElement } from '@oxy.so/bloom-language';
import type { FeedPostSlice, HydratedPost } from '@mention/shared-types';

import {
  buildFeedRows,
  type FeedRow,
  type FeedRowsInput,
} from '@/Sources/MentionFeed/FeedRows.bloom';
import { FeedRowView, type FeedActions } from '@/Sources/MentionFeed/FeedList.bloom';

(globalThis as { __DEV__?: boolean }).__DEV__ = false;

/** Each PostItem the list draws, by its props. */
const mockPostItems: Record<string, unknown>[] = [];
jest.mock('@/Sources/MentionPost/PostItem.bloom', () => ({
  __esModule: true,
  // A language node, as the real view's call gives.
  PostItem: (props: Record<string, unknown>) => {
    mockPostItems.push(props);
    return jest.requireActual('@oxy.so/bloom-language/core').VStack();
  },
  PostThread: undefined,
}));

function post(id: string, extra: Partial<HydratedPost> = {}): HydratedPost {
  return {
    id,
    user: { id: 'author' },
    engagement: { replies: 0 },
    ...extra,
  } as unknown as HydratedPost;
}

function threadSlice(ids: string[], extra: Partial<FeedPostSlice> = {}): FeedPostSlice {
  return {
    _sliceKey: ids.join('+'),
    isIncompleteThread: false,
    items: ids.map((id) => ({
      post: post(id),
      isThreadParent: false,
      isThreadChild: false,
      isThreadLastChild: false,
    })),
    ...extra,
  };
}

function rows(input: Partial<FeedRowsInput>): FeedRow[] {
  return [
    ...buildFeedRows({
      items: [],
      blockedSet: new Set(),
      threaded: false,
      localStamps: new Map(),
      now: 0,
      ...input,
    } as FeedRowsInput),
  ];
}

/** What the list hands PostItem, as the tests read it. */
interface DrawnItem {
  post: HydratedPost;
  thread: unknown;
  repostedBy?: unknown;
  repostPlacement?: string;
  social?: unknown;
  replyBranch?: boolean;
  onOpen(id: string): void;
  onLike(): void;
  onSocial(): void;
}

const card = jest.fn((..._args: unknown[]) => null);

function draw(row: FeedRow, actions: Partial<FeedActions> = {}) {
  mockPostItems.length = 0;
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      toElement(
        FeedRowView({
          row,
          actions: actions as FeedActions,
          muted: true,
          feedDescriptor: 'for_you',
          card,
        }),
      ),
    );
  });
  return { tree, item: mockPostItems[0] as unknown as DrawnItem | undefined };
}

describe('FeedRowView', () => {
  it('draws a thread row in its place: the line in, the line on, no room or separator under it', () => {
    const [head, middle, last] = rows({ slices: [threadSlice(['a', 'b', 'c'])] });
    expect(draw(head).item?.thread).toEqual({
      fromAbove: false,
      below: true,
      closed: true,
      separator: true,
    });
    expect(draw(middle).item?.thread).toEqual({
      fromAbove: true,
      below: true,
      closed: true,
      separator: true,
    });
    expect(draw(last).item?.thread).toEqual({
      fromAbove: true,
      below: false,
      closed: false,
      separator: true,
    });
  });

  it('opens a thread at its subject from any of its rows, and any other post as itself', () => {
    const onOpen = jest.fn();
    const [parent, reply] = rows({
      slices: [threadSlice(['parent', 'reply'], { reason: { type: 'replyContext' } })],
    });
    const head = draw(parent, { onOpen }).item;
    act(() => head?.onOpen('parent'));
    const { item } = draw(reply, { onOpen });
    act(() => item?.onOpen('reply'));
    // "Replying to" and a quote open their own post.
    act(() => item?.onOpen('parent'));
    act(() => item?.onOpen('quoted'));
    expect(onOpen.mock.calls).toEqual([['reply'], ['reply'], ['parent'], ['quoted']]);
  });

  it('closes an incomplete thread with "Show this thread", which opens the post', () => {
    const onOpen = jest.fn();
    const last = rows({ slices: [threadSlice(['a', 'b'], { isIncompleteThread: true })] })[1];
    const { tree, item } = draw(last, { onOpen });
    expect(item?.thread).toMatchObject({ closed: true });
    const link = tree.root.findAll((node) => node.props.children === 'Show this thread');
    expect(link.length).toBeGreaterThan(0);
  });

  it("acts on a repost's original", () => {
    const onLike = jest.fn();
    const repost = post('boost', {
      repost: { actor: { id: 'fan' }, originalPost: post('orig') } as never,
    });
    const [row] = rows({ items: [repost] });
    const { item } = draw(row, { onLike });
    expect(item?.post.id).toBe('boost');
    act(() => item?.onLike());
    expect(onLike.mock.calls[0][0].id).toBe('orig');
  });

  it('draws a reposted reply\'s "Reposted by" on the parent heading it, and none on the repost', () => {
    const repost = post('boost', {
      repost: { actor: { id: 'fan' }, originalPost: post('reply') } as never,
    });
    const pair = threadSlice(['parent', 'boost'], { reason: { type: 'replyContext' } });
    pair.items[1] = { ...pair.items[1], post: repost };
    const [head, tail] = rows({ slices: [pair] });
    expect(draw(head).item).toMatchObject({
      repostedBy: { id: 'fan' },
      repostPlacement: 'headOnly',
    });
    const below = draw(tail).item;
    expect(below?.repostedBy).toBeUndefined();
    expect(below?.repostPlacement).toBe('shownAbove');
    const [plain] = rows({ items: [post('p')] });
    expect(draw(plain).item?.repostPlacement).toBe('full');
  });

  it("hands the social evidence to its target row as PostItem's line, and its press back", () => {
    const onSocial = jest.fn();
    const socialContext = {
      type: 'boostedBy' as const,
      postId: 'p',
      actors: [{ id: 'f' }] as never,
      total: 3,
    };
    const [row] = rows({ slices: [{ ...threadSlice(['p']), socialContext }] });
    const { item } = draw(row, { onSocial });
    expect(item?.social).toEqual({ reposted: true, postId: 'p', actors: [{ id: 'f' }], total: 3 });
    act(() => item?.onSocial());
    expect(onSocial.mock.calls[0][1]).toBe(socialContext);
  });

  it("draws a nested reply's elbow, and a top-level reply's none", () => {
    const reply = (id: string, parentPostId: string) => post(id, { parentPostId });
    const [top, nested] = rows({
      items: [reply('a', 'focus'), reply('b', 'a')],
      threaded: true,
      threadPostId: 'focus',
    });
    expect(draw(top).item?.replyBranch).toBe(false);
    expect(draw(nested).item?.replyBranch).toBe(true);
    expect(draw(nested).item?.thread).toMatchObject({ separator: false });
  });

  it("hands an interstitial to the caller's card, with its ordinal", () => {
    const [, slot] = rows({
      slices: [threadSlice(['p'])],
      interstitials: [{ key: 'k', kind: 'suggestedUsers', afterSliceKey: 'p' }],
    });
    card.mockClear();
    draw(slot);
    expect(card).toHaveBeenCalledWith({ key: 'k', kind: 'suggestedUsers', afterSliceKey: 'p' }, 0);
  });
});
