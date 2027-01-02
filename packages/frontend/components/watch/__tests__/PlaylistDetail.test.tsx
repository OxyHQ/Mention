import type { ReactNode } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { HydratedPost } from '@mention/shared-types/post';
import type { Playlist, PlaylistDetailResponse } from '@mention/shared-types/watch';
import { Button } from '@oxy.so/bloom/button';
import { RadioGroup } from '@oxy.so/bloom/radio';
import { TextFieldInput } from '@oxy.so/bloom/text-field';
import { toast } from '@oxy.so/bloom/toast';
import { showCancelableActionMenu } from '@/components/common/ActionMenu';
import { VideoPreviewCard } from '@/components/videos/VideoPreviewCard';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { confirmDialog } from '@/utils/alerts';
import { authenticatedClient, publicClient } from '@/utils/api';
import PlaylistRoute from '../PlaylistDetail';

const mockRouter = { push: jest.fn(), back: jest.fn(), replace: jest.fn(), canGoBack: jest.fn() };
let mockViewer: string | undefined;
let mockId: string;
let mockReady: boolean;
const mockEpoch = () => 1;
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    user: mockViewer ? { id: mockViewer } : undefined,
    isAuthenticated: !!mockViewer,
    isAuthResolved: mockReady,
    canUsePrivateApi: mockReady && !!mockViewer,
    oxyServices: { http: { getSessionEpoch: mockEpoch } },
  }),
}));
jest.mock('@/lib/navigation/router', () => ({
  useRouter: () => mockRouter,
  useLocalSearchParams: () => ({ id: mockId }),
  useFocusEffect: jest.requireActual('react').useEffect,
}));
jest.mock('@/utils/api', () => ({
  publicClient: { get: jest.fn() },
  authenticatedClient: { get: jest.fn(), delete: jest.fn(), patch: jest.fn(), put: jest.fn() },
}));
jest.mock('@/utils/alerts', () => ({ confirmDialog: jest.fn() }));
jest.mock('@/components/common/ActionMenu', () => ({ showCancelableActionMenu: jest.fn() }));
jest.mock('@/components/SEO', () => ({ SEO: 'SEO' }));
jest.mock('@/components/loading/ContentSkeleton', () => ({ ListSkeleton: 'Skeleton' }));
jest.mock('@/components/common/SignInRequired', () => ({ SignInRequired: 'SignInRequired' }));
jest.mock('@/components/common/EmptyState', () => ({ EmptyState: 'Empty' }));
jest.mock('@/components/videos/VideoPreviewCard', () => ({
  VideoPreviewCard: 'Card',
  VideoPreviewGrid: ({ cards }: { cards: ReactNode }) => cards,
}));
jest.mock('@/components/videos/videoMetadata', () => ({
  videoTitleText: (value: string) => value,
}));
jest.mock('@/stores/postsStore', () => ({ usePostSelector: jest.fn() }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, args?: { name?: string }) => (args?.name ? `${key} ${args.name}` : key),
    i18n: { language: 'en' },
  }),
}));
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'Button' }));
jest.mock('@oxy.so/bloom/screen', () => ({
  Screen: 'Screen',
  ScreenScrollView: 'ScreenScrollView',
}));
jest.mock('@oxy.so/bloom/page-header', () => ({ PageHeader: 'PageHeader' }));
jest.mock('@oxy.so/bloom/loading', () => ({ Loading: 'Loading' }));
jest.mock('@oxy.so/bloom/checkbox', () => ({ Checkbox: 'Checkbox' }));
jest.mock('@oxy.so/bloom/radio', () => ({ RadioGroup: 'RadioGroup' }));
jest.mock('@oxy.so/bloom/text-field', () => ({ TextField: 'Field', TextFieldInput: 'Input' }));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: jest.fn() }));
jest.mock('@oxy.so/bloom/dialog', () => ({ Dialog: 'Dialog' }));

const api = jest.mocked(authenticatedClient);
const menu = jest.mocked(showCancelableActionMenu);
const confirm = jest.mocked(confirmDialog);
const owner = 'owner';
const mix: Playlist = {
  id: 'mix',
  ownerId: owner,
  title: 'Chapters',
  kind: 'playlist',
  visibility: 'public',
  description: null,
  coverPostId: null,
  itemCount: 3,
  createdAt: '2026-12-21',
  updatedAt: '2026-12-22',
};
const later: Playlist = { ...mix, id: 'private-id', kind: 'watch_later', visibility: 'private' };
const movie = {
  type: 'video',
  id: 'video',
  orientation: 'landscape',
  url: 'https://example.invalid/v',
  posterUrl: 'cover.jpg',
};
function row(id: string, position: number, sensitive = false) {
  return {
    postId: id,
    position,
    addedAt: '2026-11-01',
    post: {
      id,
      content: { title: id, media: [{ type: 'image' }, movie] },
      metadata: { isSensitive: sensitive },
      viewerState: { resumeMediaIndex: 1, resumePosition: 12 },
    } as HydratedPost,
  };
}
const first = row('first', 0);
const second = row('second', 2, true);
const third = row('third', 3);
const page: PlaylistDetailResponse = {
  playlist: mix,
  items: [first, { postId: 'hidden', position: 1, addedAt: '2026-12-12' }, second, third],
  hasMore: false,
};
let client: QueryClient;
let tree: TestRenderer.ReactTestRenderer | undefined;
function root() {
  if (!tree) throw new Error('The playlist did not mount');
  return tree.root;
}
const props = (id: string) => root().findByProps({ testID: id }).props;
const menus = () =>
  root()
    .findAllByType(Button)
    .filter((button) => button.props.accessibilityLabel?.startsWith('common.options'));
const cards = () => root().findAllByType(VideoPreviewCard);
const order = () => cards().map((card) => card.props.video.post.id);
const field = () => root().findByType(TextFieldInput).props;
const visibility = () => root().findByType(RadioGroup).props;
const buttons = (testID: string) => root().findAllByProps({ testID });
const rows = () => menu.mock.calls[menu.mock.calls.length - 1][0].groups.flat();

async function tick(fn?: () => void) {
  await act(async () => {
    fn?.();
    await jest.advanceTimersByTimeAsync(20);
  });
}
async function render() {
  const screen = (
    <QueryClientProvider client={client}>
      <PlaylistRoute />
    </QueryClientProvider>
  );
  await act(async () => {
    if (tree) tree.update(screen);
    else tree = TestRenderer.create(screen);
  });
  await tick();
}
beforeEach(() => {
  jest.resetAllMocks();
  jest.useFakeTimers();
  mockReady = true;
  mockViewer = owner;
  mockId = mix.id;
  mockRouter.canGoBack.mockReturnValue(true);
  signInAs(owner);
  client = new QueryClient();
  api.get.mockResolvedValue({ data: page });
  jest
    .mocked(publicClient)
    .get.mockResolvedValue({ data: page, status: 200, statusText: 'OK', headers: {} });
});
afterEach(() => {
  act(() => tree?.unmount());
  tree = undefined;
  client.clear();
  signOutForTests();
  jest.useRealTimers();
});

it('shows no controls or private reads to guests, unresolved readers or visitors', async () => {
  mockReady = false;
  await render();
  expect(api.get).not.toHaveBeenCalled();
  expect(publicClient.get).not.toHaveBeenCalled();
  mockReady = true;
  mockViewer = undefined;
  act(() => signInAs(null));
  await render();
  expect(publicClient.get).toHaveBeenCalledTimes(1);
  expect(api.get).not.toHaveBeenCalled();
  expect(order()).toEqual(['first', 'second', 'third']);
  expect(menus()).toHaveLength(0);
  expect(buttons('playlist-edit')).toHaveLength(0);
  mockViewer = 'another';
  act(() => signInAs('another'));
  await render();
  expect(menus()).toHaveLength(0);
  expect(buttons('playlist-delete')).toHaveLength(0);
  expect(api.put).not.toHaveBeenCalled();
  expect(api.patch).not.toHaveBeenCalled();
  expect(api.delete).not.toHaveBeenCalled();
});

it('retains an empty playlist’s draft on failure, rejects blanks and commits the new visibility on retry', async () => {
  api.get.mockResolvedValueOnce({ data: { ...page, items: [] } });
  await render();
  await tick(() => props('playlist-edit').onPress());
  expect(field().value).toBe(mix.title);
  expect(visibility()).toMatchObject({
    label: 'watch.playlist.visibility',
    value: 'public',
    options: [
      { value: 'private', label: 'watch.playlists.private' },
      { value: 'unlisted', label: 'watch.playlists.unlisted' },
      { value: 'public', label: 'watch.playlists.public' },
    ],
  });
  await tick(() => field().onChangeText('  '));
  expect(props('playlist-edit-save').disabled).toBe(true);
  await tick(() => field().onSubmitEditing());
  expect(api.put).not.toHaveBeenCalled();
  await tick(() => field().onChangeText('  Updated  '));
  await tick(() => visibility().onValueChange('unlisted'));
  api.put.mockRejectedValueOnce(new Error('Forbidden'));
  await tick(() => field().onSubmitEditing());
  expect(root().findByProps({ accessibilityRole: 'alert' }).props.children).toBe(
    'watch.playlist.failed',
  );
  expect(field().value).toBe('  Updated  ');
  expect(visibility().value).toBe('unlisted');
  api.put.mockResolvedValueOnce({
    data: { playlist: { ...mix, title: 'Updated', visibility: 'unlisted' } },
  });
  await tick(() => props('playlist-edit-save').onPress());
  expect(api.put).toHaveBeenLastCalledWith(
    '/playlists/mix',
    { title: 'Updated', visibility: 'unlisted' },
    expect.objectContaining({ retry: false }),
  );
  expect(root().findAllByType(TextFieldInput)).toHaveLength(0);
  expect(root().findByProps({ accessibilityRole: 'header' }).props.children).toBe('Updated');
});

it('offers only applicable row actions for Watch later and retains positions, queue links and content warnings', async () => {
  mockId = 'watch-later';
  api.get.mockResolvedValueOnce({ data: { ...page, playlist: later } });
  await render();
  expect(buttons('playlist-edit')).toHaveLength(0);
  expect(buttons('playlist-delete')).toHaveLength(0);
  expect(menus()).toHaveLength(3);
  expect(menus()[1].props.accessibilityLabel).toBe('common.options, videos.reel');
  expect(cards()[0].props).toMatchObject({
    position: 12,
    destination: { params: { list: mockId, id: 'first', mediaIndex: '1' } },
  });
  await tick(() => menus()[0].props.onPress());
  expect(rows().map((row) => row.label)).toEqual([
    'watch.playlist.moveDown',
    'watch.playlist.remove watch.watchLater',
  ]);
  await tick(() => menus()[2].props.onPress());
  expect(rows().map((row) => row.label)).toEqual([
    'watch.playlist.moveUp',
    'watch.playlist.remove watch.watchLater',
  ]);
  expect(rows().at(-1)?.color).toBe('destructive');
  expect(mockRouter.push).not.toHaveBeenCalled();
});

it('previews a move, suppresses duplicate taps and restores the order after a failed write', async () => {
  await render();
  await tick(() => menus()[0].props.onPress());
  const move = rows()[0].onPress;
  let reject!: (error: Error) => void;
  api.patch.mockImplementationOnce(
    () =>
      new Promise((_, no) => {
        reject = no;
      }),
  );
  await tick(() => {
    move();
    move();
  });
  expect(api.patch).toHaveBeenCalledTimes(1);
  expect(api.patch).toHaveBeenCalledWith(
    '/playlists/mix/items',
    { postId: 'first', position: 2 },
    expect.anything(),
  );
  expect(order()).toEqual(['second', 'first', 'third']);
  expect(menus()[0].props.disabled).toBe(true);
  await tick(() => reject(new Error('Failed')));
  expect(order()).toEqual(['first', 'second', 'third']);
  expect(toast).toHaveBeenCalledWith('watch.playlist.failed', { type: 'error' });
});

it('refreshes the cursor after a removal and uses the new first video for Play all', async () => {
  await render();
  await tick(() => menus()[0].props.onPress());
  const playlist = { ...mix, itemCount: 2 };
  api.delete.mockResolvedValueOnce({ data: { playlist, removed: true } });
  api.get.mockResolvedValueOnce({
    data: { playlist, items: [second, third], hasMore: true, nextCursor: 'new' },
  });
  await tick(() => rows()[1].onPress());
  expect(order()).toEqual(['second', 'third']);
  await tick(() =>
    root()
      .find(({ type, props }) => type === Button && props.children === 'watch.playlist.playAll')
      .props.onPress(),
  );
  expect(mockRouter.push).toHaveBeenCalledWith(
    expect.objectContaining({ params: { list: 'mix', id: 'second', mediaIndex: '1' } }),
  );
  api.get.mockResolvedValueOnce({ data: { playlist, items: [], hasMore: false } });
  await tick(() =>
    root()
      .find(({ type, props }) => type === Button && props.children === 'common.loadMore')
      .props.onPress(),
  );
  expect(api.get).toHaveBeenLastCalledWith(
    '/playlists/mix',
    expect.objectContaining({ params: { limit: 20, cursor: 'new' } }),
  );
});

it.each([true, false])(
  'only goes back after a confirmed and accepted delete, history available = %s',
  async (canGoBack) => {
    mockRouter.canGoBack.mockReturnValue(canGoBack);
    await render();
    const remove = () => props('playlist-delete').onPress();
    confirm.mockResolvedValueOnce(false).mockResolvedValue(true);
    await tick(remove);
    expect(confirm).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'watch.playlist.deleteTitle',
        message: 'watch.playlist.deleteMessage',
        destructive: true,
        okText: 'common.delete',
        cancelText: 'common.cancel',
      }),
    );
    expect(api.delete).not.toHaveBeenCalled();
    api.delete.mockRejectedValueOnce(new Error('Failure'));
    await tick(remove);
    expect(mockRouter.back).not.toHaveBeenCalled();
    expect(mockRouter.replace).not.toHaveBeenCalled();
    expect(toast).toHaveBeenCalledWith('watch.playlist.failed', { type: 'error' });
    api.delete.mockResolvedValueOnce({ data: undefined });
    await tick(remove);
    expect(mockRouter.back).toHaveBeenCalledTimes(canGoBack ? 1 : 0);
    expect(mockRouter.replace).toHaveBeenCalledTimes(canGoBack ? 0 : 1);
    if (!canGoBack) expect(mockRouter.replace).toHaveBeenCalledWith('/watch');
  },
);

it('aborts pending confirmations and menus across a switch away and back, even before React commits', async () => {
  await render();
  await tick(() => menus()[0].props.onPress());
  const stale = rows()[0].onPress;
  confirm.mockImplementationOnce(async () => {
    signInAs('another');
    signInAs(owner);
    return true;
  });
  await tick(() => props('playlist-delete').onPress());
  await tick(stale);
  expect(confirm.mock.calls[0][0].signal?.aborted).toBe(true);
  expect(menu.mock.calls[0][0].signal.aborted).toBe(true);
  expect(api.delete).not.toHaveBeenCalled();
  expect(api.patch).not.toHaveBeenCalled();
  expect(mockRouter.back).not.toHaveBeenCalled();
});

it('unmounts private drafts on a switch before the projected account catches up', async () => {
  await render();
  await tick(() => props('playlist-edit').onPress());
  await tick(() => field().onChangeText('My unsubmitted title'));
  const stale = field().onSubmitEditing;
  await tick(() => signInAs('another'));
  expect(root().findAllByType(TextFieldInput)).toHaveLength(0);
  expect(order()).toEqual([]);
  await tick(stale);
  expect(api.put).not.toHaveBeenCalled();
  await tick(() => signInAs(owner));
  await tick(() => props('playlist-edit').onPress());
  expect(field().value).toBe(mix.title);
});

it('withholds a private or fixed playlist when the response belongs to a different reader', async () => {
  mockViewer = 'another';
  act(() => signInAs('another'));
  api.get.mockResolvedValueOnce({ data: { ...page, playlist: { ...mix, visibility: 'private' } } });
  await render();
  expect(order()).toEqual([]);
  expect(menus()).toHaveLength(0);
  mockId = 'watch-later';
  api.get.mockResolvedValueOnce({ data: { ...page, playlist: later } });
  await render();
  expect(order()).toEqual([]);
  expect(menus()).toHaveLength(0);
});

it('discards an open editor even if both account switches occur in the same render', async () => {
  await render();
  await tick(() => props('playlist-edit').onPress());
  await tick(() => field().onChangeText('Old draft'));
  const stale = field().onSubmitEditing;
  await tick(() => {
    signInAs('another');
    signInAs(owner);
  });
  expect(root().findAllByType(TextFieldInput)).toHaveLength(0);
  await tick(stale);
  expect(api.put).not.toHaveBeenCalled();
});
