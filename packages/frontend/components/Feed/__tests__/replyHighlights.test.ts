import { toast } from '@oxy.so/bloom/toast';
import { QueryClient } from '@tanstack/react-query';
import type { TFunction } from 'i18next';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { resetReaderState } from '@/stores/readerStateStore';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { authenticatedClient } from '@/utils/api';
import { replyHighlightActions } from '../replyHighlightActions';
import { replyHighlight } from '../replyThread';

jest.mock('@/utils/api', () => ({ authenticatedClient: { post: jest.fn(), delete: jest.fn() } }));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: jest.fn() }));

const viewer = 'manager';
const root = {
  id: 'root',
  user: { id: 'publication', username: 'daily', name: { displayName: ' Daily ' } },
  viewerState: {
    isOwner: true,
    isLiked: false,
    isSaved: false,
    isReposted: false,
    isCollaborator: false,
  },
};
const child = { id: 'reply', parentPostId: root.id };
const post = authenticatedClient.post as jest.Mock;
const remove = authenticatedClient.delete as jest.Mock;
const queryClient = new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } });

function menu(overrides: Partial<Parameters<typeof replyHighlightActions>[0]> = {}) {
  return replyHighlightActions({
    reply: replyHighlight(root, child),
    viewer,
    queryClient,
    canUsePrivateApi: true,
    iconColor: '#000',
    t: ((key: string) => key) as TFunction,
    ...overrides,
  });
}

beforeEach(() => {
  signInAs(viewer);
  post.mockResolvedValue({ data: {} });
  remove.mockResolvedValue({ status: 204 });
});
afterEach(() => {
  signOutForTests();
  jest.clearAllMocks();
  queryClient.clear();
});

it('attributes the mark to the publisher and requires a direct child, parent management and a ready session', () => {
  expect(replyHighlight(root, child)?.name).toBe('Daily');
  expect(
    replyHighlight({ ...root, user: { ...root.user, name: { displayName: '  ' } } }, child)?.name,
  ).toBe('@daily');
  expect(replyHighlight(null, child)).toBeUndefined();
  expect(replyHighlight(root, { ...child, parentPostId: 'thread-continuation' })).toBeUndefined();
  expect(
    menu({
      reply: replyHighlight(
        { ...root, viewerState: { ...root.viewerState, isOwner: false } },
        child,
      ),
    }),
  ).toEqual([]);
  expect(menu({ canUsePrivateApi: false })).toEqual([]);
  expect(menu({ viewer: undefined })).toEqual([]);
  signInAs('another-viewer');
  expect(menu()).toEqual([]);
  expect(post).not.toHaveBeenCalled();
});

it('attributes a deeper heart only when the server made the actual parent author visible', () => {
  const childOfChild = { id: 'grandchild', parentPostId: child.id, creatorHeart: true };
  expect(replyHighlight(root, childOfChild)).toBeUndefined();
  const reply = replyHighlight(root, {
    ...childOfChild,
    replyContext: { parentAuthor: { id: 'writer', name: { displayName: 'River' } } },
  });
  expect(reply).toMatchObject({ name: 'River', creatorHeart: true, canManage: false });
  expect(menu({ reply })).toEqual([]);
});

it('pins on the parent and refetches only this reader’s reply feeds for that parent', async () => {
  const keys = [
    viewerQueryKeys.feed(viewer, 'replies', undefined, { parentPostId: root.id }),
    viewerQueryKeys.feed(viewer, 'replies', undefined, { postId: root.id }),
    viewerQueryKeys.feed(viewer, 'replies', undefined, { parentPostId: 'other' }),
    viewerQueryKeys.feed(viewer, 'posts', undefined, { postId: root.id }),
    viewerQueryKeys.feed('other', 'replies', undefined, { parentPostId: root.id }),
  ];
  for (const key of keys) queryClient.setQueryData(key, ['original']);
  const entries = menu();
  expect(entries.map(({ label }) => label)).toEqual(['watch.replies.pin', 'watch.replies.heart']);
  await entries[0].onPress();
  expect(post).toHaveBeenCalledWith(
    '/posts/root/pin-reply',
    { replyId: child.id },
    { signal: expect.anything() },
  );
  expect(keys.map((key) => queryClient.getQueryState(key)?.isInvalidated)).toEqual([
    true,
    true,
    false,
    false,
    false,
  ]);
});

it('hearts the reply, then removes each mark on its corresponding resource', async () => {
  await menu()[1].onPress();
  expect(post).toHaveBeenCalledWith('/posts/reply/creator-heart', undefined, {
    signal: expect.anything(),
  });
  const marked = menu({
    reply: replyHighlight(root, { ...child, pinned: true, creatorHeart: true }),
  });
  expect(marked.map(({ label }) => label)).toEqual([
    'watch.replies.unpin',
    'watch.replies.removeHeart',
  ]);
  await marked[0].onPress();
  await marked[1].onPress();
  expect(remove.mock.calls.map(([path]) => path)).toEqual([
    '/posts/root/pin-reply',
    '/posts/reply/creator-heart',
  ]);
});

it.each([
  [0, 'pinFailed'],
  [1, 'heartFailed'],
] as const)(
  'rejects a revoked permission without changing the cache for action %s',
  async (index, error) => {
    const key = viewerQueryKeys.feed(viewer, 'replies', undefined, { parentPostId: root.id });
    queryClient.setQueryData(key, [child]);
    post.mockRejectedValueOnce({ response: { status: 403 } });
    await menu()[index].onPress();
    expect(toast).toHaveBeenCalledWith(`watch.replies.${error}`, { type: 'error' });
    expect(queryClient.getQueryState(key)?.isInvalidated).toBe(false);
    expect(queryClient.getQueryData(key)).toEqual([child]);
  },
);

it('ignores old menu callbacks after session changes and after returning to the same account', async () => {
  const stale = menu();
  signInAs('someone-else');
  await stale[0].onPress();
  resetReaderState();
  signInAs(viewer);
  await stale[1].onPress();
  expect(post).not.toHaveBeenCalled();
});

it('serializes pin writes on one parent and cancels a pending write on switching accounts', async () => {
  let reject!: (reason: Error) => void;
  post.mockReturnValueOnce(
    new Promise((_, fail) => {
      reject = fail;
    }),
  );
  const first = menu()[0].onPress();
  await menu({ reply: replyHighlight(root, { ...child, id: 'second' }) })[0].onPress();
  expect(post).toHaveBeenCalledTimes(1);
  const { signal } = post.mock.calls[0][2];
  signInAs('other');
  expect(signal.aborted).toBe(true);
  reject(new Error('cancelled'));
  await first;
  expect(toast).not.toHaveBeenCalled();
});
