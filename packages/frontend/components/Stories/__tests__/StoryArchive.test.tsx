import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TestRenderer, { act } from 'react-test-renderer';
import { Image } from 'expo-image';
import { OxyAuthPrompt } from '@oxy.so/services/ui/client';
import { VirtualList } from '@oxy.so/bloom/list';
import type { HydratedStory } from '@mention/shared-types/story';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { authenticatedClient } from '@/utils/api';
import StoryArchiveScreen from '@/app/(app)/stories/archive';
import { StoryThumbnail } from '../StoryThumbnail';
import StoryDialog from '../StoryDialog';

const mockAuth = {
  user: { id: 'owner', username: 'reader', name: { displayName: 'Reader' } },
  canUsePrivateApi: true,
  isAuthResolved: true,
  isPrivateApiPending: false,
};
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => mockAuth,
  OxyAuthPrompt: () => null,
}));
jest.mock('@/utils/api', () => ({ authenticatedClient: { get: jest.fn(), post: jest.fn() } }));
jest.mock('@/components/SEO', () => ({ SEO: () => null }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: () => null }));
jest.mock('@oxy.so/bloom/page-header', () => ({ PageHeader: () => null }));
jest.mock('@oxy.so/bloom/list', () => ({ VirtualList: () => null }));
jest.mock('@oxy.so/bloom/loading', () => ({ Loading: () => null }));
jest.mock('@oxy.so/bloom/skeleton', () => ({ Region: () => null, Box: () => null }));
jest.mock('@oxy.so/bloom/locale', () => ({
  useBloomLocale: () => 'en',
  formatGregorian: () => 'Dec 25',
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-linear-gradient', () => ({
  LinearGradient: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/components/common/EmptyState', () => ({ EmptyState: () => null }));
jest.mock('../StoryDialog', () => ({ __esModule: true, default: () => null }));

const get = jest.mocked(authenticatedClient.get);
const expired = {
  id: 'expired',
  kind: 'text',
  text: 'Old',
  createdAt: '2026-01-02',
  expiresAt: '2026-01-03',
  overlays: [],
} as unknown as HydratedStory;
const recent = { ...expired, id: 'recent' };
const oldest = { ...expired, id: 'oldest' };
const cursor = 'opaque +/token&==';
let root: TestRenderer.ReactTestRenderer;
let client: QueryClient;
const list = () => root.root.findByType(VirtualList).props;
const dialog = () => root.root.findByType(StoryDialog).props;
const page = () => (
  <QueryClientProvider client={client}>
    <StoryArchiveScreen />
  </QueryClientProvider>
);
async function mount() {
  await act(async () => {
    root = TestRenderer.create(page());
  });
}
async function waitFor(predicate: () => boolean) {
  for (let n = 0; n < 40 && !predicate(); n++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
  }
  expect(predicate()).toBe(true);
}
beforeEach(() => {
  jest.resetAllMocks();
  Object.assign(mockAuth, {
    canUsePrivateApi: true,
    isAuthResolved: true,
    isPrivateApiPending: false,
  });
  signInAs('owner');
  client = new QueryClient();
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  signOutForTests();
});

it('waits for the active reader and prompts a guest without any private read', async () => {
  mockAuth.isAuthResolved = false;
  mockAuth.canUsePrivateApi = false;
  await mount();
  expect(root.root.findAllByType(OxyAuthPrompt)).toHaveLength(0);
  mockAuth.isAuthResolved = true;
  await act(async () => root.update(page()));
  expect(root.root.findByType(OxyAuthPrompt).props.description).toBe('stories.archiveSignIn');
  expect(get).not.toHaveBeenCalled();
});

it('loads the opaque cursor once, drops duplicates, and navigates expired stories without receipts', async () => {
  get
    .mockResolvedValueOnce({ data: { items: [recent, expired], nextCursor: cursor } })
    .mockResolvedValueOnce({ data: { items: [expired, oldest], nextCursor: cursor } });
  await mount();
  await waitFor(() => list().data.length === 2);
  expect(get).toHaveBeenCalledWith('/stories/archive', { signal: expect.anything() });
  await act(async () => {
    list().onEndReached();
    list().onEndReached();
  });
  await waitFor(() => list().data.length === 3);
  expect(get).toHaveBeenCalledTimes(2);
  expect(get).toHaveBeenLastCalledWith('/stories/archive', {
    params: { cursor },
    signal: expect.anything(),
  });
  expect(list().data).toEqual([recent, expired, oldest]);
  expect(list().onEndReached).toBeUndefined();
  await act(async () => list().renderItem({ item: expired }).props.onPress());
  expect(dialog().position).toMatchObject({
    index: 1,
    item: expired,
    previous: { item: recent.id },
    next: { item: oldest.id },
    group: { isOwn: true },
  });
  expect(dialog().onSeen).toBeUndefined();
  await act(async () => dialog().select(dialog().position.next));
  expect(dialog().position.item.id).toBe('oldest');
  await act(async () => {
    signInAs('replacement');
  });
  expect(root.root.findAllByType(VirtualList)).toHaveLength(0);
  expect(root.root.findAllByType(StoryDialog)).toHaveLength(0);
  expect(authenticatedClient.post).not.toHaveBeenCalled();
});

it('retries only on request, then shows a localized empty state', async () => {
  get.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ data: { items: [] } });
  await mount();
  await waitFor(() => !!list().ListEmptyComponent.props.error);
  expect(get).toHaveBeenCalledTimes(1);
  await act(async () => list().ListEmptyComponent.props.error.onRetry());
  await waitFor(() => list().ListEmptyComponent.props.title === 'stories.highlight.archiveEmpty');
  expect(get).toHaveBeenCalledTimes(2);
});

it('preserves the first page and exposes a retry when the next page fails', async () => {
  get
    .mockResolvedValueOnce({ data: { items: [recent], nextCursor: cursor } })
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ data: { items: [expired] } });
  await mount();
  await waitFor(() => list().data.length === 1);
  await act(async () => list().onEndReached());
  await waitFor(() => !!list().ListFooterComponent?.props.onPress);
  expect(list().data).toEqual([recent]);
  await act(async () => list().ListFooterComponent.props.onPress());
  await waitFor(() => list().data.length === 2);
  expect(get).toHaveBeenCalledTimes(3);
});

it('uses only video stills and never loads hidden or withheld assets as thumbnails', async () => {
  const video: HydratedStory = { ...expired, kind: 'video', posterUrl: 'still', url: 'video' };
  const hidden = { ...video, revealed: false };
  const withheld = {
    ...expired,
    kind: 'post',
    sharedPost: {
      id: 'hidden-post',
      available: true,
      media: { id: 'file', type: 'image', url: 'private', withheld: 'private' },
    },
  } as HydratedStory;
  await act(async () => {
    root = TestRenderer.create(
      <>
        <StoryThumbnail item={video} />
        <StoryThumbnail item={hidden} />
        <StoryThumbnail item={withheld} />
      </>,
    );
  });
  expect(root.root.findAllByType(Image).map((entry) => entry.props.source.uri)).toEqual(['still']);
});
