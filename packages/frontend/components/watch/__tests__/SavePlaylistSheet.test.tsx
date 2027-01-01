import type { ReactNode } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { HydratedPost } from '@mention/shared-types';
import { MAX_PLAYLIST_TITLE_LENGTH, type Playlist } from '@mention/shared-types/watch';
import { Button } from '@oxy.so/bloom/button';
import { Chip } from '@oxy.so/bloom/chip';
import { TextFieldInput } from '@oxy.so/bloom/text-field';
import { toast } from '@oxy.so/bloom/toast';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { authenticatedClient } from '@/utils/api';
import { presentCancelableSheet } from '@/utils/sheet';
import { useWatchSave } from '../useWatchSave';

let mockViewer: string | undefined;
let mockReady: boolean;
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    user: mockViewer ? { id: mockViewer } : undefined,
    isAuthResolved: mockReady,
    isAuthenticated: !!mockViewer,
    canUsePrivateApi: mockReady && !!mockViewer,
    oxyServices: { http: { getSessionEpoch: () => 1 } },
  }),
}));
jest.mock('@/utils/api', () => ({
  authenticatedClient: { get: jest.fn(), post: jest.fn(), delete: jest.fn() },
}));
jest.mock('@/stores/postsStore', () => ({ usePostSelector: () => undefined }));
jest.mock('@/utils/sheet', () => ({ presentCancelableSheet: jest.fn() }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, args?: { name?: string }) => (args?.name ? `${key} ${args.name}` : key),
  }),
}));
jest.mock('@oxy.so/bloom/toast', () => ({
  toast: Object.assign(jest.fn(), { dismiss: jest.fn() }),
}));
jest.mock('@oxy.so/bloom/loading', () => ({ Loading: 'Loading' }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'Button' }));
jest.mock('@oxy.so/bloom/checkbox', () => ({ Checkbox: 'Checkbox' }));
jest.mock('@oxy.so/bloom/chip', () => ({ Chip: 'Chip', ChipRow: 'ChipRow' }));
jest.mock('@oxy.so/bloom/text-field', () => ({ TextField: 'TextField', TextFieldInput: 'Input' }));
jest.mock('@oxy.so/bloom/dialog', () => ({ useDialogHeader: jest.fn() }));
jest.mock('@oxy.so/bloom/icons/OxyAdd', () => ({ OxyAdd: () => null }));

const api = jest.mocked(authenticatedClient);
const sheet = jest.mocked(presentCancelableSheet);
const commands = { requireSession: jest.fn(), toggleSave: jest.fn() };
const mix = {
  id: 'mix',
  ownerId: 'reader',
  kind: 'playlist',
  title: 'Music',
  visibility: 'public',
} as Playlist;
const later = {
  ...mix,
  id: 'private-id',
  title: '',
  kind: 'watch_later',
  visibility: 'private',
} as Playlist;
const post = { id: 'a/b', viewerState: { isSaved: true } } as HydratedPost;
function SaveAction(_props: ReturnType<typeof useWatchSave>) {
  return null;
}
const action = () => root().findByType(SaveAction).props as ReturnType<typeof useWatchSave>;
let client: QueryClient;
let tree: TestRenderer.ReactTestRenderer | undefined;
function root() {
  if (!tree) throw new Error('The Watch surface did not mount');
  return tree.root;
}
const checkbox = (label: string) => root().findByProps({ label }).props;
const button = (label: string) =>
  root().find(({ type, props }) => type === Button && props.children === label).props;
const chip = (value: string) =>
  root().find(({ type, props }) => type === Chip && props.children === `watch.playlists.${value}`)
    .props;
function Watch({ children }: { children?: ReactNode }) {
  const save = useWatchSave(post, commands);
  return (
    <>
      <SaveAction {...save} />
      {children}
    </>
  );
}
async function settle(operation?: () => void) {
  await act(async () => {
    operation?.();
    await jest.advanceTimersByTimeAsync(20);
  });
}
async function render(content?: ReactNode) {
  const element = (
    <QueryClientProvider client={client}>
      <Watch>{content}</Watch>
    </QueryClientProvider>
  );
  await act(async () => {
    if (tree) tree.update(element);
    else tree = TestRenderer.create(element);
  });
  await settle();
}
async function open() {
  await render();
  action().open();
  const [surface, options] = sheet.mock.calls[0];
  expect(options.label).toBe('watch.save.title');
  await render(surface({ dismiss: jest.fn(), present: jest.fn() }));
}

beforeEach(() => {
  jest.resetAllMocks();
  jest.useFakeTimers();
  mockViewer = 'reader';
  mockReady = true;
  signInAs(mockViewer);
  client = new QueryClient();
  commands.requireSession.mockReturnValue(true);
  api.get.mockImplementation(async (path) => ({
    data: path === '/playlists' ? { playlists: [mix], hasMore: false } : { playlistIds: [] },
  }));
});
afterEach(() => {
  act(() => tree?.unmount());
  tree = undefined;
  client.clear();
  signOutForTests();
  jest.useRealTimers();
});

it('waits for a resolved private reader, requires a session and defers list pages until opening', async () => {
  mockViewer = undefined;
  signInAs(null);
  await render();
  action().open();
  mockViewer = 'reader';
  mockReady = false;
  act(() => signInAs('reader'));
  await render();
  action().open();
  expect(api.get).not.toHaveBeenCalled();
  mockReady = true;
  await render();
  expect(api.get).toHaveBeenCalledTimes(1);
  expect(api.get).toHaveBeenCalledWith(
    '/playlists/containing/a%2Fb',
    expect.objectContaining({ retry: false }),
  );
  commands.requireSession.mockReturnValue(false);
  action().open();
  expect(sheet).not.toHaveBeenCalled();
  expect(commands.toggleSave).not.toHaveBeenCalled();
});

it('resolves a later-page Watch later id once and never presents another person’s lists', async () => {
  api.get
    .mockResolvedValueOnce({ data: { playlistIds: [later.id] } })
    .mockResolvedValueOnce({
      data: {
        playlists: [mix, { ...mix, id: 'other', title: 'Hidden', ownerId: 'other' }],
        hasMore: true,
        nextCursor: 'two',
      },
    })
    .mockResolvedValueOnce({ data: { playlists: [later, mix], hasMore: false } });
  await open();
  await settle();
  expect(action().saved).toBe(true);
  expect(checkbox('watch.watchLater').checked).toBe(true);
  expect(checkbox('Music').checked).toBe(false);
  expect(root().findAllByProps({ label: 'Hidden' })).toHaveLength(0);
  expect(api.get.mock.calls.map(([url]) => url)).toEqual([
    '/playlists/containing/a%2Fb',
    '/playlists',
    '/playlists',
  ]);
  expect(api.get.mock.calls[2][1]?.params).toEqual({ limit: 20, cursor: 'two' });
  api.delete.mockResolvedValueOnce({ data: { playlist: later, removed: true } });
  await settle(() => checkbox('watch.watchLater').onCheckedChange(false));
  expect(action().saved).toBe(false);
  expect(checkbox('watch.watchLater').checked).toBe(false);
  expect(checkbox('screens.saved.title').checked).toBe(true);
  expect(commands.toggleSave).not.toHaveBeenCalled();
  checkbox('screens.saved.title').onCheckedChange(false);
  expect(commands.toggleSave).toHaveBeenCalledWith(post, 'videos');
});

it('previews one write, rolls it back on failure and prevents duplicate presses', async () => {
  await open();
  let reject!: (error: Error) => void;
  api.post.mockImplementationOnce(
    () =>
      new Promise((_resolve, fail) => {
        reject = fail;
      }),
  );
  const toggle = checkbox('Music').onCheckedChange;
  await settle(() => {
    toggle(true);
    toggle(true);
  });
  expect(checkbox('Music')).toMatchObject({ checked: true, disabled: true });
  expect(api.post).toHaveBeenCalledTimes(1);
  await settle(() => reject(new Error('not allowed')));
  expect(checkbox('Music')).toMatchObject({ checked: false, disabled: false });
  expect(action().saved).toBe(false);
  expect(toast).toHaveBeenCalledWith(
    'watch.save.failed',
    expect.objectContaining({ type: 'error' }),
  );
});

it('keeps a rejected create editable and saves the trimmed title and chosen visibility on retry', async () => {
  await open();
  await settle(() => button('watch.save.newPlaylist').onPress());
  const field = () => root().findByType(TextFieldInput).props;
  expect(field().maxLength).toBe(MAX_PLAYLIST_TITLE_LENGTH);
  expect(chip('private').selected).toBe(true);
  await settle(() => field().onChangeText('   '));
  expect(button('watch.save.create').disabled).toBe(true);
  api.post.mockRejectedValueOnce(new Error('failed'));
  await settle(() => field().onChangeText(' Films '));
  await settle(() => chip('unlisted').onPress());
  await settle(() => field().onSubmitEditing());
  expect(toast).toHaveBeenCalledWith(
    'watch.save.createFailed',
    expect.objectContaining({ type: 'error' }),
  );
  expect(chip('unlisted').selected).toBe(true);
  expect(field().value).toBe(' Films ');
  const created = { ...mix, id: 'film', title: 'Films', visibility: 'unlisted' };
  api.post
    .mockResolvedValueOnce({ data: { playlist: created } })
    .mockResolvedValueOnce({ data: { playlist: { ...created, itemCount: 1 } } });
  await settle(() => button('watch.save.create').onPress());
  expect(api.post).toHaveBeenNthCalledWith(
    2,
    '/playlists',
    { title: 'Films', visibility: 'unlisted' },
    expect.anything(),
  );
  expect(api.post).toHaveBeenNthCalledWith(
    3,
    '/playlists/film/items',
    { postId: post.id },
    expect.anything(),
  );
  expect(checkbox('Films').checked).toBe(true);
  expect(action().saved).toBe(true);
  expect(toast).toHaveBeenLastCalledWith(
    'watch.save.added Films',
    expect.objectContaining({ type: 'success' }),
  );
});

it('keeps bookmarks available on load failure and fetches unneeded pages only on request', async () => {
  api.get
    .mockResolvedValueOnce({ data: { playlistIds: [] } })
    .mockRejectedValueOnce(new Error('unavailable'));
  await open();
  expect(checkbox('screens.saved.title').checked).toBe(true);
  api.get
    .mockResolvedValueOnce({ data: { playlists: [mix], hasMore: true, nextCursor: 'two' } })
    .mockResolvedValueOnce({ data: { playlists: [later], hasMore: false } });
  await settle(() => button('common.retry').onPress());
  expect(checkbox('watch.watchLater').checked).toBe(false);
  expect(api.get).toHaveBeenCalledTimes(3);
  await settle(() => button('common.loadMore').onPress());
  expect(api.get).toHaveBeenCalledTimes(4);
  expect(checkbox('watch.watchLater').checked).toBe(false);
});

it('closes on any reader change and refuses callbacks retained from the old sheet', async () => {
  await open();
  const bookmark = checkbox('screens.saved.title').onCheckedChange;
  const toggle = checkbox('Music').onCheckedChange;
  await settle(() => {
    signInAs('other');
    signInAs('reader');
  });
  expect(sheet.mock.calls[0][1].signal.aborted).toBe(true);
  await settle(() => {
    toggle(true);
    bookmark(false);
  });
  expect(commands.toggleSave).not.toHaveBeenCalled();
  expect(api.post).not.toHaveBeenCalled();
});
