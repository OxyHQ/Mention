import 'expo-router/build/testing-library/mocks';
import { ExpoRoot, Slot } from 'expo-router';
import { getMockContext } from 'expo-router/build/testing-library/mock-config';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { redirectSystemPath } from '@/app/+native-intent';
import FeedView from '@/app/(app)/feeds/view';

const mockFeed = jest.fn((_props?: unknown) => null);
const mockAuth = { canUsePrivateApi: false, isPrivateApiPending: false };
const mockHeader = jest.fn((_props?: unknown) => null);
const mockEmpty = jest.fn((_props?: unknown) => null);
const mockSkeleton = jest.fn((_props?: unknown) => null);
jest.mock('@oxy.so/services/ui/client', () => ({ useAuth: () => mockAuth }));
jest.mock('@/components/Feed/Feed', () => ({
  __esModule: true,
  default: (props: unknown) => mockFeed(props),
}));
jest.mock('@/components/SEO', () => ({ SEO: () => null }));
jest.mock('@/components/common/EmptyState', () => ({
  EmptyState: (props: unknown) => mockEmpty(props),
}));
jest.mock('@/components/loading/ContentSkeleton', () => ({ FeedSkeleton: () => mockSkeleton() }));
jest.mock('@oxy.so/bloom/page-header', () => ({
  PageHeader: (props: unknown) => mockHeader(props),
}));
jest.mock('@oxy.so/bloom/screen', () => ({
  Screen: ({ header, children }: { header: React.ReactNode; children: React.ReactNode }) => (
    <>
      {header}
      {children}
    </>
  ),
}));
jest.mock('react-i18next', () =>
  jest.requireActual('@/test-support/catalog').catalogTranslationMock(),
);

let mounted: ReactTestRenderer | undefined;
afterEach(() => {
  act(() => mounted?.unmount());
  mounted = undefined;
  jest.clearAllMocks();
  mockAuth.canUsePrivateApi = mockAuth.isPrivateApiPending = false;
});

async function open(path: string) {
  const context = getMockContext({
    '+native-intent': { redirectSystemPath },
    _layout: () => <Slot />,
    index: () => null,
    'feeds/view': FeedView,
  });
  await act(async () => {
    mounted = create(<ExpoRoot context={context} location={path} />);
  });
}

it.each([
  'following',
  'trend|#C++ & 東京?tag=one|top',
  'feedgen|at://did:plc:example/app.bsky.feed.generator/alpha',
])('opens the same descriptor for cold and warm links to %s', async (descriptor) => {
  mockAuth.canUsePrivateApi = true;
  const encoded = encodeURIComponent(descriptor);
  const path = `/feeds/view/${encoded}?descriptor=trending&title=overridden#other`;
  const canonical = `/feeds/view?descriptor=${encoded}`;
  expect(redirectSystemPath({ path: `mention:/${path}`, initial: false })).toBe(canonical);
  expect(redirectSystemPath({ path: `https://mention.org${path}`, initial: true })).toBe(canonical);
  await open(path);
  expect(mockFeed).toHaveBeenCalledWith({ type: descriptor });
  if (descriptor.startsWith('trend|'))
    expect(mockHeader).toHaveBeenCalledWith(
      expect.objectContaining({ title: '#C++ & 東京?tag=one' }),
    );
});

it('preserves the title on the existing query route', async () => {
  await open('/feeds/view?descriptor=trending&title=Popular');
  expect(mockHeader).toHaveBeenCalledWith(expect.objectContaining({ title: 'Popular' }));
  expect(mockFeed).toHaveBeenCalledWith({ type: 'trending' });
});

it('waits for account restoration on a personal feed', async () => {
  mockAuth.isPrivateApiPending = true;
  await open('/feeds/view/following');
  expect(mockSkeleton).toHaveBeenCalled();
  expect(mockEmpty).not.toHaveBeenCalled();
  expect(mockFeed).not.toHaveBeenCalled();
});

it('does not expose a private feed when signed out', async () => {
  await open('/feeds/view/following');
  expect(mockEmpty).toHaveBeenCalledWith(expect.objectContaining({ sticker: 'operatorOnly' }));
  expect(mockFeed).not.toHaveBeenCalled();
});

it.each([
  'trend|',
  'trend|term|invalid',
  'feedgen|  ',
  'unknown',
  'saved|other',
  'topicstat|topic|stat',
])('rejects unsupported and incomplete viewer descriptors %s', async (descriptor) => {
  await open(`/feeds/view/${encodeURIComponent(descriptor)}`);
  expect(mockEmpty).toHaveBeenCalledWith(expect.objectContaining({ sticker: 'feedNotFound' }));
  expect(mockFeed).not.toHaveBeenCalled();
});

it.each([
  '/feeds/view/trend%7C%GG',
  '/feeds/view/trend%7Cbad%00',
  '/feeds/view/trend%7Ctag/extra',
  '/feeds/view?descriptor=following',
])('keeps non-legacy or malformed paths unchanged (%s)', (path) =>
  expect(redirectSystemPath({ path, initial: true })).toBe(path),
);
