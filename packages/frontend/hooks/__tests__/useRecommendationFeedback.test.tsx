import type { HydratedPost } from '@mention/shared-types';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createRef, useImperativeHandle } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { followSessionRuntime } from '@/lib/accountScope';
import { resetReaderState, useReaderStateStore } from '@/stores/readerStateStore';
import { useFeedbackHistory, useRecommendationFeedback } from '../useRecommendationFeedback';

const mockGet = jest.fn();
const mockPost = jest.fn();
const mockDelete = jest.fn();
const mockToast = jest.fn();
jest.mock('@/utils/api', () => ({
  authenticatedClient: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
    delete: (...args: unknown[]) => mockDelete(...args),
  },
}));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: (...args: unknown[]) => mockToast(...args) }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const post = {
  id: 'p/1',
  user: { id: 'other' },
  metadata: { visibility: 'public' },
  viewerState: { isOwner: false },
} as HydratedPost;
let client: QueryClient;
let account: string;
let detach: () => void;
let sessionChanged: () => void;
let tree: TestRenderer.ReactTestRenderer;
const actions = createRef<ReturnType<typeof useRecommendationFeedback>>();
const history = createRef<ReturnType<typeof useFeedbackHistory>>();
const hidden = () => useReaderStateStore.getState().hiddenRecommendations;

function Menu({ source, item, viewer }: { source: string; item: HydratedPost; viewer?: string }) {
  const menu = useRecommendationFeedback(viewer, item, source);
  useImperativeHandle(actions, () => menu);
  return null;
}
function History() {
  const entries = useFeedbackHistory(account);
  const menu = useRecommendationFeedback(account);
  useImperativeHandle(history, () => entries);
  useImperativeHandle(actions, () => menu);
  return null;
}
async function start(node = <Menu viewer="me" item={post} source="for_you" />) {
  await act(async () => {
    tree = TestRenderer.create(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
  });
  await act(async () => {
    await jest.advanceTimersByTimeAsync(2);
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  mockToast.mockReset();
  mockGet.mockReset().mockResolvedValue({ data: { enabled: true } });
  mockPost.mockReset().mockResolvedValue({ data: { recorded: true } });
  mockDelete.mockReset().mockResolvedValue({ data: { recorded: false } });
  client = new QueryClient();
  account = 'me';
  detach = followSessionRuntime(
    {
      getSnapshot: () => ({ account: { id: account } }),
      subscribe: (listener) => {
        sessionChanged = listener;
        return () => {};
      },
    },
    resetReaderState,
  );
});

afterEach(async () => {
  await act(async () => tree?.unmount());
  client.clear();
  detach();
  resetReaderState();
  jest.useRealTimers();
});

it.each([
  ['following', 'me', post],
  ['author|other', 'me', post],
  ['for_you', undefined, post],
  ['videos', 'old-session', post],
  ['explore', 'me', { ...post, metadata: { visibility: 'private' } }],
  ['for_you', 'me', { ...post, viewerState: { isOwner: true } }],
  ['photos', 'me', { ...post, user: { id: 'me' } }],
] as const)('does not query ineligible menus (%s, %s)', async (source, viewer, item) => {
  await start(<Menu viewer={viewer} source={source} item={item as HydratedPost} />);
  expect(mockGet).not.toHaveBeenCalled();
  expect(actions.current?.showLess).toBeUndefined();
});

it('only offers the action when the server confirms enforcement', async () => {
  mockGet.mockResolvedValueOnce({ data: { enabled: false } });
  await start();
  expect(actions.current?.showLess).toBeUndefined();
});

it('waits for confirmation, prevents duplicate requests, and supports undo after the menu closed', async () => {
  const first = Promise.withResolvers<unknown>();
  mockPost.mockReturnValueOnce(first.promise);
  await start();
  const recorded = actions.current?.showLess?.();
  await actions.current?.showLess?.();
  expect(mockPost).toHaveBeenCalledTimes(1);
  expect(mockPost).toHaveBeenCalledWith(
    '/posts/p%2F1/less-like-this',
    undefined,
    expect.objectContaining({ signal: expect.anything() }),
  );
  expect(hidden().size).toBe(0);
  await act(async () => tree.unmount());
  first.resolve({ data: { recorded: true } });
  await recorded;
  expect(hidden().get('for_you')?.has(post.id)).toBe(true);
  const undo = mockToast.mock.calls[0][1].action.onClick;
  await act(async () => {
    undo();
  });
  expect(mockDelete).toHaveBeenCalledWith('/posts/p%2F1/less-like-this', expect.anything());
  expect(hidden().size).toBe(0);
});

it('keeps content visible if the server refuses the signal and keeps a failed undo reversible', async () => {
  mockPost.mockResolvedValueOnce({ data: { recorded: false } });
  await start();
  await actions.current?.showLess?.();
  expect(hidden().size).toBe(0);
  expect(mockToast).toHaveBeenCalledWith('postActions.lessLikeThisFailed', { type: 'error' });
  await actions.current?.showLess?.();
  mockDelete.mockRejectedValueOnce(new Error('offline'));
  await actions.current?.undo(post.id);
  expect(hidden().size).toBe(1);
  expect(mockToast).toHaveBeenCalledWith('postActions.lessLikeThisUndoFailed', { type: 'error' });
});

it('cancels an in-flight request on account change and rejects a retained callback after return', async () => {
  await start();
  const pending = Promise.withResolvers<unknown>();
  mockPost.mockReturnValueOnce(pending.promise);
  const request = actions.current?.showLess?.();
  account = 'other';
  sessionChanged();
  expect(mockPost.mock.calls[0][2].signal.aborted).toBe(true);
  account = 'me';
  sessionChanged();
  pending.resolve({ data: { recorded: true } });
  await request;
  await actions.current?.showLess?.();
  expect(mockPost).toHaveBeenCalledTimes(1);
  expect(hidden().size).toBe(0);
  expect(mockToast).not.toHaveBeenCalled();
});

it('lists feedback by cursor and undoes an unavailable post without the availability gate', async () => {
  mockGet
    .mockResolvedValueOnce({ data: { items: [{ postId: 'gone' }], nextCursor: 'cursor' } })
    .mockResolvedValue({ data: { items: [] } });
  await start(<History />);
  await act(async () => {
    await history.current?.fetchNextPage();
  });
  expect(mockGet).toHaveBeenNthCalledWith(
    2,
    '/posts/less-like-this/mine',
    expect.objectContaining({ params: { cursor: 'cursor' } }),
  );
  await act(async () => {
    await actions.current?.undo('gone');
  });
  expect(mockDelete).toHaveBeenCalledWith('/posts/gone/less-like-this', expect.anything());
  expect(mockGet.mock.calls.every(([path]) => path === '/posts/less-like-this/mine')).toBe(true);
});
