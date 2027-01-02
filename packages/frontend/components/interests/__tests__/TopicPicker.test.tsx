import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { useTopicFollows } from '@/hooks/useTopicFollows';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { TopicPicker } from '../TopicPicker';

const mockToast = jest.fn();
jest.mock('@oxy.so/bloom/toast', () => ({ toast: (...args: unknown[]) => mockToast(...args) }));
const mockList = jest.fn();
const mockTarget = jest.fn();
const mockRegister = jest.fn();
const mockFollow = jest.fn();
const mockUnfollow = jest.fn();
const mockEnable = jest.fn();
const mockSeed = jest.fn();
const mockGet = jest.fn();
const mockPut = jest.fn();
const mockRanking = jest.fn();
const mockCatalogue = jest.fn();
let mockViewer: string | undefined;
let mockEpoch = 1;

jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    user: mockViewer ? { id: mockViewer } : undefined,
    canUsePrivateApi: !!mockViewer,
    oxyServices: {
      http: { getSessionEpoch: () => mockEpoch },
      topics: { followTarget: mockTarget },
      follows: {
        list: mockList,
        ensureTarget: mockRegister,
        followTarget: mockFollow,
        unfollowTarget: mockUnfollow,
        restoreInheritance: mockEnable,
      },
    },
  }),
  useSeedFollowTargets: () => mockSeed,
  resolveFollowPrimaryAction: ({
    isFollowing,
    applicationMode,
  }: {
    isFollowing: boolean;
    applicationMode: string;
  }) => (!isFollowing ? 'follow' : applicationMode === 'disabled' ? 'enable-here' : 'unfollow'),
}));
jest.mock('@/lib/accountScope', () => ({ currentAccountId: () => mockViewer }));
jest.mock('@/services/topicService', () => ({
  topicService: { getCategories: (...args: unknown[]) => mockCatalogue(...args) },
}));
jest.mock('@/utils/api', () => ({
  authenticatedClient: {
    get: (...args: unknown[]) => mockGet(...args),
    put: (...args: unknown[]) => mockPut(...args),
  },
  isNotFoundError: () => false,
}));
jest.mock('@/stores/feedRankingInvalidation', () => ({
  notifyFeedRankingChanged: (...args: unknown[]) => mockRanking(...args),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ i18n: { resolvedLanguage: 'en' }, t: (key: string) => key }),
}));
jest.mock('@/components/loading/ContentSkeleton', () => ({ SettingsSkeleton: () => null }));
jest.mock('@oxy.so/bloom/icons/RiAddLine', () => ({ RiAddLine: () => null }));
jest.mock('@oxy.so/bloom/icons/RiCheckLine', () => ({ RiCheckLine: () => null }));
jest.mock('@oxy.so/bloom/theme', () => ({ useTheme: () => ({ colors: { background: '#fff' } }) }));
jest.mock('@oxy.so/bloom/chip', () => ({
  Chip: ({ children }: { children: ReactNode }) => children,
}));
jest.mock('@oxy.so/bloom/button', () => ({
  Button: ({ children }: { children: ReactNode }) => children,
}));
jest.mock('@oxy.so/bloom/typography', () => ({
  Muted: ({ children }: { children: ReactNode }) => children,
}));

function Preview() {
  const choices = useTopicFollows(true);
  return <TopicPicker query="" choices={choices} />;
}

let client: QueryClient;
let tree: ReactTestRenderer;
const active = {
  relationshipId: 'r',
  globalState: 'active',
  applicationMode: 'inherit',
  effectiveState: 'following',
};
const record = { target: { id: 'known', uri: 'https://oxy.so/topics/topic1' }, ...active };

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 15));
  });
}

async function render(preview = false) {
  await act(async () => {
    tree = TestRenderer.create(
      <QueryClientProvider client={client}>
        {preview ? <Preview /> : <TopicPicker query="" />}
      </QueryClientProvider>,
    );
  });
  await settle();
}

function chip(label: string) {
  return tree.root.find((node) => node.props.children === label && !!node.props.onPress);
}

async function press(label: string) {
  await act(async () => {
    chip(label).props.onPress();
  });
  await settle();
}

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mockViewer = 'reader';
  mockCatalogue.mockResolvedValue(
    Array.from({ length: 40 }, (_, i) => ({ slug: `topic${i}`, displayName: `Topic ${i}` })),
  );
  mockGet.mockResolvedValue({ data: {} });
  mockPut.mockResolvedValue({ data: {} });
  mockList.mockResolvedValue({ follows: [] });
  mockTarget.mockResolvedValue({ id: 'target' });
  mockFollow.mockResolvedValue({ status: active });
});
afterEach(() => {
  act(() => tree.unmount());
  client.clear();
  jest.clearAllMocks();
});

it('loads one sweep, resolves only the pressed slug via public topics and reuses its relationship', async () => {
  await render();
  expect(mockCatalogue).toHaveBeenCalledWith('en');
  expect(mockList).toHaveBeenCalledTimes(1);
  expect(mockTarget).not.toHaveBeenCalled();
  expect(mockPut).not.toHaveBeenCalled();
  const onPress = chip('Topic 3').props.onPress;
  act(() => {
    onPress();
    onPress();
  });
  await settle();
  expect(mockTarget.mock.calls).toEqual([['topic3']]);
  expect(mockFollow.mock.calls).toEqual([['target']]);
  expect(mockSeed).toHaveBeenCalledWith({ target: active });
  expect(chip('Topic 3').props.checked).toBe(true);
  await press('Topic 3');
  expect(mockUnfollow).toHaveBeenCalledWith('r');
  expect(mockRegister).not.toHaveBeenCalled();
  expect(mockPut.mock.calls).toEqual(
    [true, false].map((enabled) => ['/profile/settings/interests', { slug: 'topic3', enabled }]),
  );
  expect(mockRanking).toHaveBeenCalledTimes(2);
});

it('restores the application override without unfollowing or registering the topic', async () => {
  mockList.mockResolvedValueOnce({
    follows: [{ ...record, applicationMode: 'disabled', effectiveState: 'not_following' }],
  });
  await render();
  expect(chip('Topic 1').props.accessibilityLabel).toBe('settings.interests.chipOffHere');
  await press('Topic 1');
  expect(mockEnable).toHaveBeenCalledWith('r');
  expect(mockTarget).not.toHaveBeenCalled();
  expect(mockUnfollow).not.toHaveBeenCalled();
  expect(chip('Topic 1').props.checked).toBe(true);
});

it('keeps friends and family local to Mention and preserves other interests', async () => {
  mockGet.mockResolvedValueOnce({ data: { interests: { tags: ['music'] } } });
  await render();
  await press('welcome.interests.friends');
  expect(mockTarget).not.toHaveBeenCalled();
  expect(mockPut).toHaveBeenCalledWith('/profile/settings/interests', {
    slug: 'friends-and-family',
    enabled: true,
  });
  expect(client.getQueryData(viewerQueryKeys.settings('reader'))).toMatchObject({
    interests: { tags: ['music', 'friends-and-family'] },
  });
  mockPut.mockRejectedValueOnce(new Error('unavailable'));
  await press('welcome.interests.friends');
  expect(chip('welcome.interests.friends').props.checked).toBe(true);
});

it.each([
  [undefined, false],
  [undefined, true],
  ['reader', true],
] as const)('does no private work for viewer %s with preview=%s', async (viewer, preview) => {
  mockViewer = viewer;
  await render(preview);
  await press('Topic 1');
  expect(chip('Topic 1').props.checked).toBe(preview);
  expect(mockList).not.toHaveBeenCalled();
  expect(mockGet).not.toHaveBeenCalled();
  expect(mockTarget).not.toHaveBeenCalled();
  expect(mockRegister).not.toHaveBeenCalled();
  expect(mockPut).not.toHaveBeenCalled();
});

it('drops a lookup that completes after an account switch or sign-out and back', async () => {
  mockTarget.mockImplementationOnce(async () => {
    mockEpoch++;
    return { id: 'stale' };
  });
  await render();
  await press('Topic 1');
  expect(mockFollow).not.toHaveBeenCalled();
  expect(mockPut).not.toHaveBeenCalled();
  expect(chip('Topic 1').props.checked).toBe(false);
});

it('rolls back a rejected target and allows a deliberate retry without retrying other chips', async () => {
  mockTarget.mockRejectedValueOnce(Object.assign(new Error('Forbidden'), { status: 403 }));
  await render();
  await press('Topic 1');
  expect(mockTarget).toHaveBeenCalledTimes(1);
  expect(chip('Topic 1').props.checked).toBe(false);
  expect(mockPut).not.toHaveBeenCalled();
  expect(JSON.stringify(tree.toJSON())).toContain('settings.interests.followUnavailable');
  await press('Topic 1');
  expect(chip('Topic 1').props.checked).toBe(true);
  expect(JSON.stringify(tree.toJSON())).not.toContain('settings.interests.followUnavailable');
});

it('reports a transient network error without marking a topic unavailable', async () => {
  mockTarget.mockRejectedValueOnce(new Error('Network request failed'));
  await render();
  await press('Topic 1');
  expect(mockToast).toHaveBeenCalledWith('common.error', { type: 'error' });
  expect(JSON.stringify(tree.toJSON())).not.toContain('settings.interests.followUnavailable');
  expect(mockTarget).toHaveBeenCalledTimes(1);
  expect(mockFollow).not.toHaveBeenCalled();
  expect(chip('Topic 1').props.checked).toBe(false);
});
