import 'expo-router/build/testing-library/mocks';
import { ExpoRoot, ExperimentalStack, Slot, router, useLocalSearchParams } from 'expo-router';
import { navigationRef } from 'expo-router/build/global-state/navigationRef';
import { getRouteInfoFromState } from 'expo-router/build/global-state/getRouteInfoFromState';
import { getMockContext } from 'expo-router/build/testing-library/mock-config';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { Platform, Text } from 'react-native';
import { SectionSlot } from '../SectionSlot.android';

function Page() {
  const params = useLocalSearchParams();
  return <Text testID="route">{JSON.stringify(params)}</Text>;
}

let tree: ReactTestRenderer;
afterEach(() => {
  act(() => tree?.unmount());
  jest.restoreAllMocks();
});

async function start(platform: 'android' | 'web', location: string) {
  jest.replaceProperty(Platform, 'OS', platform);
  const Section = platform === 'android' ? SectionSlot : Slot;
  const context = getMockContext({
    _layout: () => <Slot />,
    '(app)/_layout': () =>
      platform === 'android' ? (
        <ExperimentalStack screenOptions={{ headerShown: false }} />
      ) : (
        <Slot />
      ),
    '(app)/index': Page,
    '(app)/explore/_layout': () => <Section />,
    '(app)/explore/trending': Page,
    '(app)/[username]/_layout': function Profile() {
      const { username } = useLocalSearchParams();
      return username ? <Section /> : null;
    },
    '(app)/[username]/index': Page,
    '(app)/[username]/about': Page,
    '(app)/[username]/followers': Page,
    '(app)/[username]/lane/_layout': () => <Slot />,
    '(app)/[username]/lane/[laneId]': Page,
    '(app)/p/[id]': Page,
  });
  await act(async () => {
    tree = create(<ExpoRoot context={context} location={location} />);
  });
}

function expectRoute(href: string, params: Record<string, string>) {
  expect(getRouteInfoFromState(navigationRef.getRootState()).pathnameWithParams).toBe(href);
  const page = tree.root
    .findAllByType(Text)
    .findLast((element) => element.props.testID === 'route');
  expect(JSON.parse(page?.props.children)).toEqual(params);
}

describe.each(['android', 'web'] as const)('cold route params on %s', (platform) => {
  it('keeps a lane id out of sibling and unrelated URLs, then restores it on Back', async () => {
    const lane = '/@river@social.test/lane/favorites?sort=latest#p2';
    const params = {
      username: '@river@social.test',
      laneId: 'favorites',
      sort: 'latest',
      '#': 'p2',
    };
    await start(platform, lane);
    expectRoute(lane, params);
    await act(async () => router.push('/@river@social.test/followers?order=new#first'));
    expectRoute('/@river@social.test/followers?order=new#first', {
      username: '@river@social.test',
      order: 'new',
      '#': 'first',
    });
    await act(async () => router.push('/@friend/about'));
    expectRoute('/@friend/about', { username: '@friend' });
    await act(async () => router.push('/explore/trending'));
    expectRoute('/explore/trending', {});
    await act(async () => router.back());
    expectRoute('/@friend/about', { username: '@friend' });
    await act(async () => router.back());
    expectRoute('/@river@social.test/followers?order=new#first', {
      username: '@river@social.test',
      order: 'new',
      '#': 'first',
    });
    await act(async () => router.back());
    expectRoute(lane, params);
  });

  it('preserves post and notification ids only on the intended history entries', async () => {
    const post = '/p/post-one?notificationId=n-1#reply';
    const params = { id: 'post-one', notificationId: 'n-1', '#': 'reply' };
    await start(platform, post);
    expectRoute(post, params);
    await act(async () => router.push('/@river'));
    expectRoute('/@river', { username: '@river' });
    await act(async () => router.push('/p/post-two?notificationId=n-2'));
    expectRoute('/p/post-two?notificationId=n-2', { id: 'post-two', notificationId: 'n-2' });
    await act(async () => router.back());
    expectRoute('/@river', { username: '@river' });
    await act(async () => router.back());
    expectRoute(post, params);
  });
});
