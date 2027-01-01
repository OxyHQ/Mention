import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { showTrustInfo } from '@/components/Trust/TrustInfoDialog';
import { ProfileStats } from '../ProfileStats';
import { profileLayoutOf, profileShowsReplies, profileTabsForAccountKind } from '../types';
import { profileTabHref } from '../profileTabRoute';

jest.mock('@/components/Trust/TrustInfoDialog', () => ({ showTrustInfo: jest.fn() }));
jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));

const BASE_PROPS: React.ComponentProps<typeof ProfileStats> = {
  followingCount: 1,
  followerCount: 2,
  postsCount: 3,
  boostsCount: 4,
  repliesCount: 5,
  followingHref: null,
  followersHref: null,
  onPostsPress: jest.fn(),
  onRepostsPress: jest.fn(),
  onRepliesPress: jest.fn(),
};

async function renderedText(props: React.ComponentProps<typeof ProfileStats>): Promise<string[]> {
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(<ProfileStats {...props} />);
  });
  const text = renderer.root
    .findAll((node) => String(node.type) === 'Text', { deep: true })
    .flatMap((node) => node.children)
    .filter((child): child is string => typeof child === 'string');
  act(() => renderer.unmount());
  return text;
}

describe('ProfileStats ethos', () => {
  it.each([0, 42, undefined])(
    'opens the explainer with the trust score (%s), not the points',
    async (trustScore) => {
      let renderer!: TestRenderer.ReactTestRenderer;
      await act(async () => {
        renderer = TestRenderer.create(
          <ProfileStats {...BASE_PROPS} ethosTotal={254} trustScore={trustScore} />,
        );
      });
      const button = renderer.root.findAll(
        (node) =>
          node.props.accessibilityRole === 'button' &&
          typeof node.props.onPress === 'function' &&
          node.findAll((item) => item.props.children === 'profile.stats.ethos').length > 0,
      )[0];
      act(() => button.props.onPress());
      expect(showTrustInfo).toHaveBeenLastCalledWith({ score: trustScore });
      act(() => renderer.unmount());
    },
  );

  it('renders a compact Oxy ethos total for people', async () => {
    const text = await renderedText({ ...BASE_PROPS, ethosTotal: 1234 });

    expect(text).toContain('1.2K');
    expect(text).toContain('profile.stats.ethos');
  });

  it('keeps the stat visible while its balance is unavailable', async () => {
    const text = await renderedText({ ...BASE_PROPS, ethosTotal: null });

    expect(text).toContain('--');
    expect(text).toContain('profile.stats.ethos');
  });

  it('does not add an Ethos stat for channels', async () => {
    const text = await renderedText(BASE_PROPS);

    expect(text).not.toContain('profile.stats.ethos');
  });
});

describe('ProfileStats follow-graph totals', () => {
  it('renders a real zero', async () => {
    const text = await renderedText({ ...BASE_PROPS, followerCount: 0 });

    expect(text).toContain('0');
    expect(text).toContain('profile.followers');
  });

  it('hides a total that is unknown instead of rendering 0', async () => {
    const text = await renderedText({
      ...BASE_PROPS,
      followerCount: undefined,
      followingCount: undefined,
    });

    expect(text).not.toContain('profile.followers');
    expect(text).not.toContain('profile.following');
    expect(text).toContain('profile.stats.posts');
  });
});

describe('reply counts on channel-shaped profiles', () => {
  const remote = {
    kind: 'channel',
    isFederated: true,
    design: { displayName: 'News', profileLayout: 'publication' },
  } as const;
  it('shows the counter and opens the standard Replies tab on a federated profile', async () => {
    const layout = profileLayoutOf(remote);
    expect(layout).toBe('standard');
    const tab = profileTabsForAccountKind(remote.kind, layout).find((key) => key === 'replies');
    if (!tab) throw new Error('Remote profile has no Replies tab');
    const navigate = jest.fn();
    const onRepliesPress = () =>
      navigate(profileTabHref('news@social.example', { key: tab, tab, label: 'Replies' }));
    let renderer!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      renderer = TestRenderer.create(
        <ProfileStats
          {...BASE_PROPS}
          accountKind={remote.kind}
          showReplies={profileShowsReplies(remote)}
          onRepliesPress={onRepliesPress}
        />,
      );
    });
    const button = renderer.root
      .findAll(
        (node) =>
          node.props.onPress === onRepliesPress &&
          node.findAll((child) => child.props.children === 'profile.stats.replies').length > 0,
      )
      .at(-1);
    if (!button) throw new Error('Replies counter is missing');
    expect(button.findAll((node) => node.props.children === '5').length).toBeGreaterThan(0);
    act(() => button.props.onPress());
    expect(navigate).toHaveBeenCalledWith('/@news@social.example/replies');
    act(() => renderer.unmount());
  });
  it('does not promise replies on a local channel or a publication', () => {
    expect(
      profileShowsReplies({
        ...remote,
        isFederated: false,
        design: { displayName: 'News', profileLayout: 'standard' },
      }),
    ).toBe(false);
    expect(profileShowsReplies({ ...remote, isFederated: false, kind: 'organization' })).toBe(
      false,
    );
  });
});
