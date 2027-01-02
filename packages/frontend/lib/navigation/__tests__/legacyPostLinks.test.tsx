import 'expo-router/build/testing-library/mocks';
import { ExpoRoot, ExperimentalStack, Slot, router, useLocalSearchParams } from 'expo-router';
import { navigationRef } from 'expo-router/build/global-state/navigationRef';
import { getRouteInfoFromState } from 'expo-router/build/global-state/getRouteInfoFromState';
import { getMockContext } from 'expo-router/build/testing-library/mock-config';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { Platform, Text } from 'react-native';
import Videos from '@/app/(app)/videos';
import Reply from '@/app/(app)/compose/reply/[postId]';
import Quote from '@/app/(app)/compose/quote/[postId]';
import Edit from '@/app/(app)/compose/edit/[postId]';
import Boost from '@/app/(app)/p/[id]/boost';
import { parseComposeIntent } from '@/utils/composeIntent';

function Page() {
  return <Text testID="destination">{JSON.stringify(useLocalSearchParams())}</Text>;
}

let tree: ReactTestRenderer;
afterEach(() => {
  act(() => tree?.unmount());
  jest.restoreAllMocks();
});

async function start(platform: 'android' | 'web', location: string) {
  jest.replaceProperty(Platform, 'OS', platform);
  const context = getMockContext({
    _layout: () => <Slot />,
    '(app)/_layout': () =>
      platform === 'android' ? (
        <ExperimentalStack screenOptions={{ headerShown: false }} />
      ) : (
        <Slot />
      ),
    '(app)/(tabs)/_layout': () => <Slot />,
    '(app)/(tabs)/index': Page,
    '(app)/(tabs)/clips': Page,
    '(app)/[username]': Page,
    '(app)/videos': Videos,
    '(app)/compose': Page,
    '(app)/compose/reply/[postId]': Reply,
    '(app)/compose/edit/[postId]': Edit,
    '(app)/compose/quote/[postId]': Quote,
    '(app)/p/[id]': Page,
    '(app)/p/[id]/boost': Boost,
    '(app)/p/[id]/reposts': Page,
  });
  await act(async () => {
    tree = create(<ExpoRoot context={context} location={location} />);
  });
}

function destination() {
  const page = tree.root
    .findAllByType(Text)
    .findLast((node) => node.props.testID === 'destination');
  return {
    href: getRouteInfoFromState(navigationRef.getRootState()).pathnameWithParams,
    params: JSON.parse(page?.props.children),
  };
}

describe.each(['android', 'web'] as const)('shared post links on %s', (platform) => {
  it('keeps the selected clip, including attachment zero, without forwarding unrelated params', async () => {
    await start(platform, '/videos?postId=clip_1&mediaIndex=0&text=ignore#fragment');
    expect(destination()).toEqual({
      href: '/clips?postId=clip_1&mediaIndex=0',
      params: { postId: 'clip_1', mediaIndex: '0' },
    });
  });

  it('passes only the action and post in the path to the normal composer and replaces the link', async () => {
    await start(platform, '/compose/edit/post-a?replyToPostId=bad&text=bad&replyDraftToken=bad');
    expect(destination()).toEqual({
      href: '/compose?editPostId=post-a',
      params: { editPostId: 'post-a' },
    });
    const source = '/p/post-b?notificationId=from-activity#reply';
    await act(async () => router.push(source));
    for (const [action, field] of [
      ['reply', 'replyToPostId'],
      ['quote', 'quotePostId'],
    ]) {
      await act(async () => router.push(`/compose/${action}/post-b?editPostId=bad&mediaUrl=bad`));
      const { href, params } = destination();
      expect(href).toBe(`/compose?${field}=post-b`);
      expect(parseComposeIntent(params)).toMatchObject({ [field]: 'post-b' });
      expect(params).toEqual({ [field]: 'post-b' });
      await act(async () => router.back());
      expect(destination().href).toBe(source);
    }
  });

  it('rejects duplicate query IDs and preserves the post named by a compose path', async () => {
    await start(platform, '/videos?postId=one&postId=two');
    expect(destination()).toEqual({ href: '/clips', params: {} });
    // Expo reports the collision in development and retains the path value.
    const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
    await act(async () => router.push('/compose/quote/one?postId=two'));
    expect(warning).toHaveBeenCalledWith(expect.stringContaining("param 'postId'"));
    expect(destination()).toEqual({
      href: '/compose?quotePostId=one',
      params: { quotePostId: 'one' },
    });
  });

  it('keeps the previous repost address and discards foreign query data', async () => {
    await start(platform, '/p/post-one/boost?text=ignored');
    expect(destination()).toEqual({ href: '/p/post-one/reposts', params: { id: 'post-one' } });
  });

  it('does not target a different post when an ID contains a path separator', async () => {
    await start(platform, '/compose/edit/bad%2Fid?editPostId=other');
    expect(destination()).toEqual({ href: '/', params: {} });
  });
});
