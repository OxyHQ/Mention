import TestRenderer, { act } from 'react-test-renderer';
import { FlatList, Text } from 'react-native';
import { QueryClient } from '@tanstack/react-query';
import type {
  HydratedStory,
  StoryTrayUser,
  StoryViewerEntry,
  StoryViewersResponse,
} from '@mention/shared-types/story';
import { useDialogHeader } from '@oxy.so/bloom/dialog';
import { Button } from '@oxy.so/bloom/button';
import { ProfileCard } from '@/components/ProfileCard';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { authenticatedClient } from '@/utils/api';
import StoryViewers from '../StoryViewers';

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { count: number }) => (options ? `${key}:${options.count}` : key),
  }),
}));
jest.mock('@oxy.so/bloom/dialog', () => ({ useDialogHeader: jest.fn() }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: () => null }));
jest.mock('@oxy.so/bloom/loading', () => ({ Loading: () => null }));
jest.mock('@oxy.so/bloom/theme', () => ({ useTheme: () => ({ colors: { error: 'red' } }) }));
jest.mock('@/utils/api', () => ({ authenticatedClient: { get: jest.fn() } }));
jest.mock('@/components/ProfileCard', () => ({
  ProfileCard: () => null,
  ProfileCardSkeletonList: () => null,
}));
jest.mock('@/components/Profile/profileRoute', () => ({
  profileHrefForUser: (user: { username: string }) => (user.username ? `/@${user.username}` : null),
}));

const viewer = 'reader';
const item = { id: 'own/one', viewerCount: 0 } as HydratedStory;
const tray = viewerQueryKeys.storyTray(viewer);
const onProfile = jest.fn();
const api = jest.mocked(authenticatedClient);
const heading = () => jest.mocked(useDialogHeader).mock.calls.at(-1)?.[0]?.title;
const audience = (id: string, liked = false, reaction?: string) =>
  ({
    user: { id, username: id },
    liked,
    reaction,
  }) as StoryViewerEntry;
let client: QueryClient;
let root: TestRenderer.ReactTestRenderer;
let controller: AbortController;
const list = () => root.root.findByType(FlatList).props;
const text = () => root.root.findAllByType(Text).map(({ props }) => props.children);

async function mount(owner = viewer) {
  const action = { viewer, owner, client, item, signal: controller.signal };
  await act(async () => {
    root = TestRenderer.create(<StoryViewers action={action} onProfile={onProfile} />);
  });
}

beforeEach(() => {
  jest.resetAllMocks();
  signInAs(viewer);
  controller = new AbortController();
  client = new QueryClient();
  client.setQueryData(tray, [{ user: { id: viewer }, isOwn: true, items: [item] }]);
});
afterEach(() => {
  act(() => root.unmount());
  controller.abort();
  client.clear();
  signOutForTests();
});

it('does not ask for anyone else’s viewers', async () => {
  await mount('someone');
  expect(api.get).not.toHaveBeenCalled();
  expect(root.toJSON()).toBeNull();
});

it('shows the server total even when a profile is omitted, updates the tray and stops repeats', async () => {
  api.get
    .mockResolvedValueOnce({
      data: {
        total: 8,
        viewers: [audience('ann', true), audience('ben', true, '🔥')],
        nextCursor: 'next',
      },
    })
    .mockResolvedValueOnce({
      data: {
        total: 9,
        viewers: [audience('ann'), audience('tom')],
        nextCursor: 'next',
      },
    });
  await mount();
  expect(api.get).toHaveBeenCalledWith('/stories/own%2Fone/viewers', { signal: expect.anything() });
  expect(heading()).toBe('stories.seenBy:8');
  const rows = root.root.findAllByType(ProfileCard);
  expect(rows[0].props.accessory.props.accessibilityLabel).toBe('stories.liked');
  expect(rows[1].props.accessory.props.children).toBe('🔥');
  act(() => rows[1].props.onPress());
  expect(onProfile).toHaveBeenCalledWith('/@ben');
  await act(async () => list().onEndReached());
  expect(api.get).toHaveBeenLastCalledWith('/stories/own%2Fone/viewers', {
    params: { cursor: 'next' },
    signal: expect.anything(),
  });
  expect(list().data.map(({ user }: StoryViewerEntry) => user.id)).toEqual(['ann', 'ben', 'tom']);
  expect(list().onEndReached).toBeUndefined();
  expect(heading()).toBe('stories.seenBy:9');
  expect(client.getQueryData<StoryTrayUser[]>(tray)?.[0].items[0].viewerCount).toBe(9);
});

it('keeps the current page on a later error and retries exactly its cursor', async () => {
  api.get
    .mockResolvedValueOnce({ data: { total: 3, viewers: [audience('ann')], nextCursor: 'p' } })
    .mockRejectedValueOnce(new Error('Offline'))
    .mockResolvedValueOnce({ data: { total: 3, viewers: [audience('eve')] } });
  await mount();
  await act(async () => list().onEndReached());
  expect(list().data).toHaveLength(1);
  expect(text()).toContain('stories.actionFailed');
  expect(list().onEndReached).toBeUndefined();
  await act(async () => root.root.findByType(Button).props.onPress());
  expect(api.get.mock.calls[2][1]?.params).toEqual({ cursor: 'p' });
  expect(list().data).toHaveLength(2);
});

it('distinguishes a failed initial request from zero views', async () => {
  api.get
    .mockRejectedValueOnce(new Error('Unavailable'))
    .mockResolvedValueOnce({ data: { total: 0, viewers: [] } });
  await mount();
  expect(text()).toContain('stories.actionFailed');
  expect(text()).not.toContain('stories.noViewers');
  await act(async () => root.root.findByType(Button).props.onPress());
  expect(text()).toContain('stories.noViewers');
  expect(heading()).toBe('stories.seenBy:0');
});

it('discards a late page after cancellation even if the transport still resolves', async () => {
  let release!: (data: StoryViewersResponse) => void;
  api.get.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        release = (data) => resolve({ data });
      }),
  );
  await mount();
  await act(async () => {
    controller.abort();
    release({ total: 1, viewers: [audience('private')] });
  });
  expect(api.get.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(client.getQueryData<StoryTrayUser[]>(tray)?.[0].items[0].viewerCount).toBe(0);
  expect(root.root.findAllByType(ProfileCard)).toHaveLength(0);
});

it('does not label unresolved profiles as zero views', async () => {
  api.get.mockResolvedValueOnce({ data: { total: 3, viewers: [] } });
  await mount();
  expect(heading()).toBe('stories.seenBy:3');
  expect(text()).toContain('search.noResults');
  expect(text()).not.toContain('stories.noViewers');
});
