import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Text as MockText } from 'react-native';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import EditFeedScreen from '../feeds/[id]/edit';

const mockGet = jest.fn();

jest.mock('@/services/customFeedsService', () => ({
  customFeedsService: { get: (id: string) => mockGet(id) },
}));
jest.mock('@/lib/navigation/router', () => ({
  useLocalSearchParams: () => ({ id: 'feed-1' }),
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ user: { id: 'owner-1' }, isAuthResolved: true, canUsePrivateApi: true }),
}));
jest.mock('@oxy.so/bloom/screen', () => ({
  ...jest.requireActual('@oxy.so/bloom/screen'), useScreenBack: () => jest.fn() }));
jest.mock('@oxy.so/bloom/page-header', () => ({
  ...jest.requireActual('@oxy.so/bloom/page-header'), PageHeader: () => null }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/components/SupervisedFeatureGate', () => ({
  SupervisedFeatureGate: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/loading/ContentSkeleton', () => ({
  FormSkeleton: () => <MockText testID="loading" />,
}));
jest.mock('@/components/feeds/LazyFeedBuilder', () => {
  return function MockFeedBuilder() {
    return <MockText testID="editor" />;
  };
});
jest.mock('@/components/common/EmptyState', () => ({
  EmptyState: ({ error }: { error?: { onRetry: () => Promise<void> } }) => (
    <MockText testID={error ? 'load-error' : 'access-denied'} onPress={error?.onRetry} />
  ),
}));

it('replaces the loading state with a retry after an initial feed read fails', async () => {
  mockGet.mockRejectedValueOnce(new Error('network unavailable'));
  mockGet.mockResolvedValueOnce({ ownerOxyUserId: 'owner-1' });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  let tree!: ReactTestRenderer;

  await act(async () => {
    tree = TestRenderer.create(
      <QueryClientProvider client={client}>
        <EditFeedScreen />
      </QueryClientProvider>,
    );
  });
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(tree.root.findAllByProps({ testID: 'loading' })).toHaveLength(0);
  const error = tree.root.findAllByProps({ testID: 'load-error' })[0];
  expect(error).toBeDefined();

  await act(async () => {
    await error.props.onPress();
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(mockGet.mock.calls).toEqual([['feed-1'], ['feed-1']]);
  expect(tree.root.findAllByProps({ testID: 'editor' }).length).toBeGreaterThan(0);
  act(() => tree.unmount());
});
