import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MAX_STORY_CLOSE_FRIENDS } from '@mention/shared-types/story';
import { Button } from '@oxy.so/bloom/button';
import { Search } from '@oxy.so/bloom/search';
import { toast } from '@oxy.so/bloom/toast';
import { OxyAuthPrompt } from '@oxy.so/services/ui/client';
import TestRenderer, { act } from 'react-test-renderer';
import { EmptyState } from '@/components/common/EmptyState';
import CloseFriendsPage from '@/components/settings/pages/privacy/close-friends';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import CloseFriends from '../CloseFriends';
import { setCloseFriend } from '../closeFriendService';

let mockViewer: string | null;
let mockEpoch = 1;
let mockPending = false;
const mockSearch = jest.fn();
const mockClient = { get: jest.fn(), post: jest.fn(), delete: jest.fn() };
jest.mock('@/utils/api', () => ({
  get authenticatedClient() {
    return mockClient;
  },
}));
jest.mock('@/lib/oxyServices', () => ({
  oxyServices: { users: { search: (...args: unknown[]) => mockSearch(...args) } },
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    user: mockViewer ? { id: mockViewer } : undefined,
    isAuthenticated: !!mockViewer,
    canUsePrivateApi: !!mockViewer,
    isAuthResolved: true,
    isPrivateApiPending: mockPending,
    oxyServices: { http: { getSessionEpoch: () => mockEpoch } },
  }),
  OxyAuthPrompt: () => null,
}));
jest.mock('@oxy.so/core', () => ({
  getNormalizedUserHandle: (person: { username?: string }) => person.username,
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { name?: string }) =>
      options?.name ? `${key}:${options.name}` : key,
  }),
}));
jest.mock('@oxy.so/bloom/search', () => ({ Search: () => null }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: () => null }));
jest.mock('@oxy.so/bloom/typography', () => ({ Text: 'Text' }));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: jest.fn() }));
jest.mock('@oxy.so/bloom/loading', () => ({ Loading: () => null }));
jest.mock('@oxy.so/bloom/grouped-section', () => require('@/test-support/bloomGroupedSection'));
jest.mock('@oxy.so/bloom/settings-modal', () => ({
  SettingsSection: require('react-native').View,
}));
jest.mock('@/components/ui/AccountAvatar', () => ({ AccountAvatar: () => null }));
jest.mock('@/components/common/EmptyState', () => ({ EmptyState: () => null }));
jest.mock('@/components/loading/ContentSkeleton', () => ({ SettingsSkeleton: () => null }));

const owner = { id: 'me', username: 'owner' };
const alex = { id: 'one', name: { displayName: 'Alex' }, username: 'alex' };
const robin = { id: 'two', username: 'robin' };
const getPage = (...users: unknown[]) => ({ data: { users } });
let client: QueryClient;
let tree: TestRenderer.ReactTestRenderer;
function page(fromEditor = false) {
  return (
    <QueryClientProvider client={client}>
      {fromEditor ? <CloseFriends owner="me" /> : <CloseFriendsPage />}
    </QueryClientProvider>
  );
}
async function tick(time = 1) {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(time);
  });
}
async function mount(fromEditor = false) {
  await act(async () => {
    tree = TestRenderer.create(page(fromEditor));
  });
  await tick();
}
const rows = () => tree.root.findAllByType(Button);
const labels = () => rows().map((node) => node.props.accessibilityLabel);
const search = (value: string) => act(() => tree.root.findByType(Search).props.onChangeText(value));
beforeEach(() => {
  jest.useFakeTimers();
  jest.resetAllMocks();
  mockViewer = 'me';
  mockEpoch = 1;
  mockPending = false;
  signInAs('me');
  client = new QueryClient();
  mockClient.get.mockResolvedValue(getPage(alex));
});
afterEach(() => {
  act(() => tree?.unmount());
  client.clear();
  signOutForTests();
  jest.useRealTimers();
});

it('does no private work for guests, pending or mismatched viewers, including a stale draft', async () => {
  mockViewer = null;
  signInAs(null);
  await mount();
  expect(tree.root.findAllByType(OxyAuthPrompt)).toHaveLength(1);
  mockPending = true;
  mockViewer = 'me';
  await act(async () => tree.update(page()));
  mockPending = false;
  await act(async () => tree.update(page()));
  mockViewer = 'other';
  await act(async () => {
    signInAs('other');
    tree.update(page(true));
  });
  expect(tree.root.findAllByType(Search)).toHaveLength(0);
  expect(mockClient.get).not.toHaveBeenCalled();
  expect(mockSearch).not.toHaveBeenCalled();
  expect(mockClient.post).not.toHaveBeenCalled();
  expect(mockClient.delete).not.toHaveBeenCalled();
});

it('filters the owner, existing and repeated people, writes once and shares the result with the editor', async () => {
  mockClient.get.mockResolvedValue(getPage(alex, alex, owner));
  mockSearch.mockResolvedValue({
    data: [owner, alex, robin, robin, { id: '../bad', username: 'bad' }],
  });
  await mount();
  expect(mockClient.get).toHaveBeenCalledWith('/stories/close-friends', {
    signal: expect.any(AbortSignal),
  });
  expect(labels()).toEqual(['stories.closeFriends.removeLabel:Alex']);
  expect(mockSearch).not.toHaveBeenCalled();
  expect(mockClient.post).not.toHaveBeenCalled();
  expect(mockClient.delete).not.toHaveBeenCalled();
  search(' @ro ');
  await tick(299);
  expect(mockSearch).not.toHaveBeenCalled();
  await tick();
  expect(mockSearch).toHaveBeenCalledWith('ro', { limit: 8 }, { signal: expect.any(AbortSignal) });
  expect(labels()).toEqual([
    'stories.closeFriends.addLabel:@robin',
    'stories.closeFriends.removeLabel:Alex',
  ]);
  const add = rows()[0].props.onPress;
  await act(async () => {
    await Promise.all([add(), add()]);
  });
  await tick();
  expect(mockClient.post).toHaveBeenCalledTimes(1);
  expect(mockClient.post).toHaveBeenCalledWith('/stories/close-friends/two', undefined, {
    signal: expect.any(AbortSignal),
  });
  expect(labels()[0]).toBe('stories.closeFriends.removeLabel:@robin');
  await act(async () => tree.update(page(true)));
  expect(labels()).toEqual([
    'stories.closeFriends.removeLabel:@robin',
    'stories.closeFriends.removeLabel:Alex',
  ]);
  await act(async () => rows()[0].props.onPress());
  expect(mockClient.delete).toHaveBeenCalledWith('/stories/close-friends/two', {
    signal: expect.any(AbortSignal),
  });
  await tick();
  expect(labels()).toEqual(['stories.closeFriends.removeLabel:Alex']);
  expect(mockClient.get).toHaveBeenCalledTimes(1);
});

it('restores a removed member on error and keeps failed additions available for retry', async () => {
  mockClient.delete.mockRejectedValueOnce(new Error('offline'));
  mockClient.post.mockRejectedValueOnce(new Error('offline'));
  mockSearch.mockResolvedValue({ data: [robin] });
  await mount();
  await act(async () => rows()[0].props.onPress());
  expect(labels()).toEqual(['stories.closeFriends.removeLabel:Alex']);
  search('robin');
  await tick(300);
  await act(async () => rows()[0].props.onPress());
  expect(labels()).toEqual([
    'stories.closeFriends.addLabel:@robin',
    'stories.closeFriends.removeLabel:Alex',
  ]);
  expect(toast).toHaveBeenCalledTimes(2);
  expect(toast).toHaveBeenCalledWith('stories.actionFailed', { type: 'error' });
});

it('keeps a failed read distinct from an empty list and cancels a superseded search', async () => {
  mockClient.get.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(getPage());
  await mount();
  const retry = tree.root.findByType(EmptyState).props.error.onRetry;
  expect(tree.root.findAllByType(Search)).toHaveLength(0);
  await act(async () => retry());
  await tick();
  expect(tree.root.findByType(EmptyState).props.title).toBe('stories.closeFriends.empty');
  let finish!: (page: unknown) => void;
  mockSearch
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    )
    .mockResolvedValueOnce({ data: [robin] });
  search('alex');
  await tick(300);
  search('robin');
  expect(mockSearch.mock.calls[0][2].signal.aborted).toBe(true);
  await tick(300);
  await act(async () => finish({ data: [alex] }));
  expect(labels()).toEqual(['stories.closeFriends.addLabel:@robin']);
  act(() => tree.root.findByType(Search).props.onClearText());
  expect(labels()).toEqual([]);
});

it('cancels an old mutation on A → B → A, ignoring both its completion and an obsolete button', async () => {
  let finish!: () => void;
  mockClient.delete.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      finish = resolve;
    }),
  );
  await mount();
  const remove = rows()[0].props.onPress;
  let pending!: Promise<void>;
  act(() => {
    pending = remove();
  });
  expect(labels()).toEqual([]);
  mockClient.get.mockResolvedValueOnce(getPage(robin));
  await act(async () => {
    signInAs('other');
    mockEpoch++;
    signInAs('me');
  });
  await tick();
  expect(mockClient.delete.mock.calls[0][1].signal.aborted).toBe(true);
  await act(async () => {
    finish();
    await pending;
    await remove();
  });
  expect(mockClient.delete).toHaveBeenCalledTimes(1);
  expect(labels()).toEqual(['stories.closeFriends.removeLabel:@robin']);
  expect(client.getQueryData(viewerQueryKeys.closeFriends('me', 1))).toBeUndefined();
  expect(toast).not.toHaveBeenCalled();
});

it('limits rows per paint and allows removing unavailable accounts from a full list', async () => {
  const users = Array.from({ length: MAX_STORY_CLOSE_FRIENDS }, (_, index) => ({
    id: `account-${index}`,
  }));
  mockClient.get.mockResolvedValue(getPage(...users));
  await mount();
  expect(tree.root.findAllByType(Search)).toHaveLength(0);
  expect(rows()).toHaveLength(26);
  act(() => rows().at(-1)?.props.onPress());
  expect(rows()).toHaveLength(51);
  await act(async () => rows()[0].props.onPress());
  await tick();
  expect(mockClient.delete).toHaveBeenCalledWith(
    '/stories/close-friends/account-0',
    expect.anything(),
  );
  expect(tree.root.findAllByType(Search)).toHaveLength(1);
});

it('only changes membership for someone else under the current reader', async () => {
  for (const id of ['me', '', '..', 'other/id', 'a?b']) {
    await expect(setCloseFriend('me', id, true)).rejects.toThrow();
  }
  await expect(setCloseFriend('other', 'one', false)).rejects.toThrow();
  expect(mockClient.post).not.toHaveBeenCalled();
  expect(mockClient.delete).not.toHaveBeenCalled();
});

it('can refresh a valid empty answer and handles a server-side membership limit', async () => {
  mockClient.get.mockResolvedValueOnce(getPage());
  mockSearch.mockResolvedValueOnce({ data: [robin] });
  mockClient.post.mockRejectedValueOnce({ code: 'CLOSE_FRIENDS_LIMIT', status: 429 });
  await mount();
  await act(async () => tree.root.findByType(EmptyState).props.action.onPress());
  await tick();
  expect(labels()).toEqual(['stories.closeFriends.removeLabel:Alex']);
  search('robin');
  await tick(300);
  await act(async () => rows()[0].props.onPress());
  expect(toast).toHaveBeenCalledWith('stories.closeFriends.full', { type: 'error' });
  expect(labels()).toEqual([
    'stories.closeFriends.addLabel:@robin',
    'stories.closeFriends.removeLabel:Alex',
  ]);
});

it('discards the prior reader’s pending load when another account signs in', async () => {
  let finish!: (page: unknown) => void;
  mockClient.get
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    )
    .mockResolvedValueOnce(getPage(robin));
  await mount();
  mockViewer = 'other';
  await act(async () => {
    signInAs('other');
    tree.update(page());
  });
  expect(mockClient.get.mock.calls[0][1].signal.aborted).toBe(true);
  await act(async () => finish(getPage(alex)));
  await tick();
  expect(labels()).toEqual(['stories.closeFriends.removeLabel:@robin']);
  expect(toast).not.toHaveBeenCalled();
});

it('allows retrying a failed directory search without clearing the audience', async () => {
  mockSearch.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ data: [robin] });
  await mount(true);
  search('robin');
  await tick(300);
  expect(labels()).toEqual(['stories.closeFriends.removeLabel:Alex']);
  await act(async () => tree.root.findByType(EmptyState).props.error.onRetry());
  await tick(300);
  expect(labels()).toEqual([
    'stories.closeFriends.addLabel:@robin',
    'stories.closeFriends.removeLabel:Alex',
  ]);
  expect(mockClient.get).toHaveBeenCalledTimes(1);
  expect(mockClient.post).not.toHaveBeenCalled();
  expect(mockClient.delete).not.toHaveBeenCalled();
});
