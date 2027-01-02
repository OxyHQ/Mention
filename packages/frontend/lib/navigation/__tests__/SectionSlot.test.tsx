import 'expo-router/build/testing-library/mocks';
import {
  ExpoRoot,
  ExperimentalStack,
  Slot,
  router,
  useLocalSearchParams,
  usePreventRemove,
} from 'expo-router';
import { navigationRef } from 'expo-router/build/global-state/navigationRef';
import { getRouteInfoFromState } from 'expo-router/build/global-state/getRouteInfoFromState';
import { getMockContext } from 'expo-router/build/testing-library/mock-config';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { Text } from 'react-native';
import { Tabs } from '@oxy.so/bloom/tabs';
import LiveRoomsLayout from '@/app/(app)/live-rooms/_layout';
import LiveRoomRedirect from '@/app/(app)/live-rooms/live/[id]';
import { exploreListTabs } from '@/components/explore/ExploreTabs';
import ExploreLayout from '@/app/(app)/explore/_layout';
import UsernameLayout from '@/app/(app)/[username]/_layout';
import LaneLayout from '@/app/(app)/[username]/lane/_layout';
import { useSectionPathname } from '../SectionSlot';

// Use Android's section in the iOS Jest preset. Keep Expo's actual matching,
// action dispatch, stack, mounted scenes and native Back ownership registry.
jest.mock('../SectionSlot', () => jest.requireActual('../SectionSlot.android'));
const mockRequestRuntime = jest.fn();
const mockJoinLiveRoom = jest.fn();
const mockGetRoom = jest.fn();
jest.mock('@/lib/syraApi', () => ({
  roomsService: { getRoom: (id: string) => mockGetRoom(id) },
}));
jest.mock('@/context/LiveRoomContext', () => ({
  useLiveRoom: () => ({ requestRuntime: mockRequestRuntime, joinLiveRoom: mockJoinLiveRoom }),
}));
jest.mock('@/components/NotFoundScreen', () => () => null);
jest.mock('@/components/SEO', () => ({ SEO: () => null }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: () => null }));
jest.mock('@oxy.so/bloom/screen', () => ({
  Screen: ({ children, header }: { children: React.ReactNode; header: React.ReactNode }) => (
    <>
      {header}
      {children}
    </>
  ),
}));
jest.mock('@oxy.so/bloom/page-header', () => ({
  PageHeader: ({ tabs }: { tabs: React.ReactNode }) => tabs,
}));
jest.mock('@oxy.so/bloom/tabs', () => ({ Tabs: () => null, TabsTrigger: () => null }));

function Page() {
  const params = useLocalSearchParams();
  const pathname = useSectionPathname();
  usePreventRemove(params.unsaved === 'yes');
  return <Text testID={pathname}>{JSON.stringify(params)}</Text>;
}

// On native these tabs scroll with the list in each route. The web section
// owns the strip in its layout. Keep the real tab element in the native stub.
function ExplorePage() {
  return (
    <>
      {exploreListTabs}
      <Page />
    </>
  );
}

const context = getMockContext({
  _layout: () => <Slot />,
  '(app)/_layout': () => <ExperimentalStack screenOptions={{ headerShown: false }} />,
  '(app)/index': () => null,
  '(app)/live-rooms/_layout': LiveRoomsLayout,
  '(app)/live-rooms/index': Page,
  '(app)/live-rooms/[id]': Page,
  '(app)/live-rooms/live/[id]': LiveRoomRedirect,
  '(app)/explore/_layout': ExploreLayout,
  '(app)/explore/index': ExplorePage,
  '(app)/explore/trending': ExplorePage,
  '(app)/explore/who-to-follow/index': ExplorePage,
  '(app)/explore/who-to-follow/new': ExplorePage,
  '(app)/[username]/_layout': UsernameLayout,
  '(app)/[username]/index': Page,
  '(app)/[username]/about': Page,
  '(app)/[username]/following': Page,
  '(app)/[username]/followers': Page,
  '(app)/[username]/media': Page,
  '(app)/[username]/lane/_layout': LaneLayout,
  '(app)/[username]/lane/[laneId]': Page,
});

let tree: ReactTestRenderer;
afterEach(() => act(() => tree?.unmount()));

async function start(location: string) {
  await act(async () => {
    tree = create(<ExpoRoot context={context} location={location} />);
  });
}

function expectScreen(href: string, index: number) {
  const root = navigationRef.getRootState();
  expect(getRouteInfoFromState(root).pathnameWithParams).toBe(href);
  const stack = root.routes[0].state?.routes[0].state;
  expect(stack?.index).toBe(index);
  for (const route of stack?.routes.slice(0, index + 1) ?? []) {
    if (route.state) expect(route.state.index).toBe(0);
  }
  expect(navigationRef.current?.isNativeBackNavigationOwned()).toBe(true);
}

it('keeps both Explore tabs mounted in the app stack for predictive Back', async () => {
  await start('/');
  await act(async () => router.push('/explore'));
  await act(async () => router.prefetch('/explore/trending?sort=latest#first'));
  expectScreen('/explore', 1);
  await act(async () => router.push('/explore/trending?sort=latest#first'));
  expectScreen('/explore/trending?sort=latest#first', 2);
  expect(tree.root.findAllByType(Tabs).map((tab) => tab.props.value)).toEqual(['all', 'trending']);
  await act(async () => router.push('/explore/who-to-follow/new'));
  expectScreen('/explore/who-to-follow/new', 3);
  expect(tree.root.findAllByType(Tabs).at(-1)?.props.value).toBe('people');
  await act(async () => router.back());
  expectScreen('/explore/trending?sort=latest#first', 2);
  await act(async () => router.back());
  expectScreen('/explore', 1);
  await act(async () => router.back());
  expectScreen('/', 0);
});

it('owns Back from scheduled rooms while keeping the live list mounted', async () => {
  await start('/');
  await act(async () => router.navigate('/live-rooms'));
  expectScreen('/live-rooms', 1);
  expect(mockRequestRuntime).toHaveBeenCalled();
  await act(async () => router.push('/live-rooms/scheduled-one'));
  expectScreen('/live-rooms/scheduled-one', 2);
  expect(tree.root.findByProps({ testID: '/live-rooms' })).toBeDefined();
  await act(async () => router.push('/live-rooms/scheduled-two'));
  expectScreen('/live-rooms/scheduled-two', 3);
  await act(async () => router.back());
  expectScreen('/live-rooms/scheduled-one', 2);
  await act(async () => router.back());
  expectScreen('/live-rooms', 1);
  expect(mockJoinLiveRoom).not.toHaveBeenCalled();
});

it('opens a direct radio room from a live link on its own screen, joining nothing', async () => {
  mockGetRoom.mockResolvedValue({ _id: 'room-one', radio: { playback: 'direct' } });
  await start('/live-rooms/live/room-one');
  await act(async () => {});
  expect(mockJoinLiveRoom).not.toHaveBeenCalled();
  expectScreen('/live-rooms/room-one', 0);
});

it('joins once from a live link and replaces the redirect with the list', async () => {
  mockGetRoom.mockResolvedValue(null);
  await start('/live-rooms/live/room-one');
  await act(async () => {});
  expect(mockJoinLiveRoom).toHaveBeenCalledTimes(1);
  expect(mockJoinLiveRoom).toHaveBeenCalledWith('room-one');
  expectScreen('/live-rooms', 0);
  expect(router.canGoBack()).toBe(false);
});

it('keeps each retained profile and connection list on its own URL', async () => {
  const profile = '/@reader@social.test';
  await start(profile);
  expectScreen(profile, 0);
  expect(router.canGoBack()).toBe(false);
  await act(async () => router.push(`${profile}/about`));
  expectScreen(`${profile}/about`, 1);
  await act(async () => router.push(`${profile}/followers`));
  await act(async () => router.push(`${profile}/following`));
  expectScreen(`${profile}/following`, 3);
  for (const list of ['followers', 'following']) {
    expect(tree.root.findByProps({ testID: `${profile}/${list}` }).props.children).toBe(
      JSON.stringify({ username: '@reader@social.test' }),
    );
  }
  await act(async () => router.back());
  expectScreen(`${profile}/followers`, 2);
  await act(async () => router.back());
  expectScreen(`${profile}/about`, 1);
  await act(async () => router.back());
  expectScreen(profile, 0);
});

it('replaces a profile tab and restores lane and query params only on their own entry', async () => {
  await start('/');
  await act(async () => router.push('/@river'));
  await act(async () => router.replace('/@river/media'));
  expectScreen('/@river/media', 1);
  const lane = '/@river/lane/favorites?sort=latest#p2';
  await act(async () => router.push(lane));
  expectScreen(lane, 2);
  await act(async () => router.push('/@river/followers?order=new#first'));
  expectScreen('/@river/followers?order=new#first', 3);
  await act(async () => router.push('/@friend'));
  expectScreen('/@friend', 4);
  await act(async () => router.push('/explore'));
  expectScreen('/explore', 5);
  await act(async () => router.back());
  expectScreen('/@friend', 4);
  await act(async () => router.back());
  expectScreen('/@river/followers?order=new#first', 3);
  await act(async () => router.back());
  expectScreen(lane, 2);
});

it('opens an Explore deep link without inventing an earlier root tab', async () => {
  await start('/explore/trending?label=a%2Fb#here');
  expectScreen('/explore/trending?label=a%2Fb#here', 0);
  expect(router.canGoBack()).toBe(false);
  await act(async () => router.navigate('/explore'));
  expectScreen('/explore', 0);
});

it('leaves protected navigation to JavaScript', async () => {
  await start('/explore');
  await act(async () => router.push('/explore/trending?unsaved=yes'));
  expect(navigationRef.current?.isNativeBackNavigationOwned()).toBe(false);
  await act(async () => router.back());
  expect(getRouteInfoFromState(navigationRef.getRootState()).pathnameWithParams).toBe(
    '/explore/trending?unsaved=yes',
  );
});
