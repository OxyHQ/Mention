import TestRenderer, { act } from 'react-test-renderer';
import { QueryClientProvider } from '@tanstack/react-query';
import { Button } from '@oxy.so/bloom/button';
import { queryClient } from '@/lib/queryClient';
import { TopicPicker } from '../TopicPicker';

const mockList = jest.fn();
const mockTopicTarget = jest.fn();
const mockFollow = jest.fn();
const mockToast = jest.fn();
const mockServices = {
  topics: { followTarget: mockTopicTarget },
  follows: { list: mockList, followTarget: mockFollow },
};
const FOLLOWING = {
  relationshipId: 'r1',
  globalState: 'active',
  applicationMode: 'inherit',
  effectiveState: 'following',
};
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ user: { id: 'viewer' }, canUsePrivateApi: true, oxyServices: mockServices }),
  // The SDK's store, seeded by the caller.
  useFollowTarget: (_id?: string, options?: { initialStatus: { globalState: string } }) => ({
    status: options?.initialStatus ?? {},
    isFollowing: options?.initialStatus.globalState === 'active',
    isPending: false,
  }),
  resolveFollowPrimaryAction: jest.fn(),
}));
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'Button' }));
jest.mock('@oxy.so/bloom/typography', () => ({ Muted: 'Muted' }));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: (...args: unknown[]) => mockToast(...args) }));
jest.mock('@/components/loading/ContentSkeleton', () => ({ SettingsSkeleton: 'Skeleton' }));
jest.mock('@/services/topicService', () => ({
  topicService: {
    getCategories: async () =>
      Array.from({ length: 30 }, (_, i) => ({ slug: `topic-${i}`, displayName: `Topic ${i}` })),
  },
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

let tree: TestRenderer.ReactTestRenderer;
const chip = (index: number) => tree.root.findAllByType(Button)[index];
const notices = () => tree.root.findAll((node) => (node.type as unknown) === 'Muted');
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}
async function press(index: number) {
  act(() => chip(index).props.onPress());
  await settle();
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  jest.clearAllMocks();
  mockList.mockResolvedValue({ follows: [] });
  mockTopicTarget.mockImplementation(async (slug: string) => ({ id: `target-${slug}` }));
  mockFollow.mockResolvedValue({ relationshipId: 'r1', created: true, status: FOLLOWING });
  act(() => {
    tree = TestRenderer.create(
      <QueryClientProvider client={queryClient}>
        <TopicPicker query="" />
      </QueryClientProvider>,
    );
  });
  await settle();
});
afterEach(() => {
  act(() => tree.unmount());
  queryClient.clear();
});

it('asks for nothing until a topic is pressed, then follows that one', async () => {
  expect(tree.root.findAllByType(Button)).toHaveLength(30);
  expect(mockTopicTarget).not.toHaveBeenCalled();

  await press(3);
  expect(mockTopicTarget.mock.calls).toEqual([['topic-3']]);
  expect(mockFollow.mock.calls).toEqual([['target-topic-3']]);
  expect(chip(3).props['aria-pressed']).toBe(true);
  expect(chip(4).props['aria-pressed']).toBe(false);
});

it('says so once when the server refuses, without asking again', async () => {
  mockTopicTarget.mockRejectedValue(Object.assign(new Error('Forbidden'), { status: 403 }));
  await press(0);
  expect(mockTopicTarget).toHaveBeenCalledTimes(1);
  expect(mockFollow).not.toHaveBeenCalled();
  expect(chip(0).props).toMatchObject({ 'aria-pressed': false, disabled: false });
  expect(notices().map((node) => node.props.children)).toEqual([
    'settings.interests.followUnavailable',
  ]);
});

it('treats a lost connection as a failed press, not as a refusal', async () => {
  mockTopicTarget.mockRejectedValue(new Error('Network request failed'));
  await press(0);
  expect(mockToast).toHaveBeenCalledWith('common.error', { type: 'error' });
  expect(notices()).toHaveLength(0);
});
