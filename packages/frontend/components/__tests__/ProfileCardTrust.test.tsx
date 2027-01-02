import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { BloomThemeProvider } from '@oxy.so/bloom/theme';
import { PressableScale } from '@oxy.so/bloom/pressable-scale';
import { ProfileCard } from '../ProfileCard';
import { ProfileHoverCard } from '../ProfileHoverCard';
import { SuggestedProfileCard } from '../SuggestedProfileCard';
import { AccountTrustBadge } from '../Trust/AccountTrustBadge';
import { showTrustInfo } from '../Trust/TrustInfoDialog';

jest.mock('@oxy.so/bloom/list', () => require('@/test-support/bloomPersonList'));
jest.mock('@oxy.so/bloom/pressable-scale', () => ({ PressableScale: 'Tile' }));
jest.mock('@/lib/navigation/router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@/components/Trust/TrustInfoDialog', () => ({ showTrustInfo: jest.fn() }));
jest.mock('@/hooks/useEthosCheck', () => ({
  useEthosCheck: () => ({ data: { enabled: true, gold: true } }),
}));
jest.mock('@/components/FollowButton', () => ({ FollowButton: () => null }));
jest.mock('@/components/ui/AccountAvatar', () => ({ AccountAvatar: () => null }));
jest.mock('@/stores/identityUpdates', () => ({
  mergeKnownIdentity: (person: unknown) => person,
  useKnownIdentitySet: () => new Map(),
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (label: string) => label }) }));
jest.mock('expo-clipboard', () => ({}));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: jest.fn() }));

function render(onPress: () => void, isFederated = false) {
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(
      <BloomThemeProvider fonts={false}>
        <ProfileCard
          profile={{
            id: 'reader',
            username: 'olivia',
            name: { displayName: 'Olivia' },
            trustScore: 100,
            isFederated,
            description: 'About Olivia',
          }}
          onPress={onPress}
          meta="Member"
        />
      </BloomThemeProvider>,
    );
  });
  return tree;
}

it('keeps one accessible row action and lets the trust badge take its own press', () => {
  const openProfile = jest.fn();
  const tree = render(openProfile);
  const seal = tree.root.findByType(AccountTrustBadge);
  for (let ancestor = seal.parent; ancestor; ancestor = ancestor.parent) {
    expect(ancestor.props.pointerEvents).not.toBe('none');
    expect(ancestor.props.accessibilityRole).not.toBe('button');
    expect(ancestor.props.role).not.toBe('button');
  }
  for (const label of ['Olivia', 'Member', 'About Olivia']) {
    const text = tree.root.find(
      (node) => node.props.children === label && node.props.pointerEvents === 'none',
    );
    expect(text).toBeDefined();
  }
  const button = seal.find(
    (node) => node.props.accessibilityRole === 'button' && typeof node.props.onPress === 'function',
  );
  const stopPropagation = jest.fn();
  act(() => button.props.onPress({ stopPropagation }));
  expect(stopPropagation).toHaveBeenCalledTimes(1);
  expect(showTrustInfo).toHaveBeenCalledWith({ score: 100 });
  expect(openProfile).not.toHaveBeenCalled();
  const row = tree.root.findByProps({ testID: 'profile-row-open' });
  expect(row.findAllByType(AccountTrustBadge)).toHaveLength(0);
  act(() => row.props.onPress({}));
  expect(openProfile).toHaveBeenCalledTimes(1);
  const anchors = tree.root.findAllByType(ProfileHoverCard);
  expect(anchors.map((node) => node.props.username)).toEqual(['olivia', 'olivia']);
  for (const anchor of anchors) act(() => anchor.props.onPress());
  expect(openProfile).toHaveBeenCalledTimes(3);
  act(() => tree.unmount());
});

it('anchors the suggested avatar and name inside the same clickable tile', () => {
  const onPress = jest.fn();
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(
      <BloomThemeProvider fonts={false}>
        <SuggestedProfileCard
          profile={{ id: 'reader', username: 'river', name: { displayName: 'River' } }}
          onPress={onPress}
        />
      </BloomThemeProvider>,
    );
  });
  const tile = tree.root.findByType(PressableScale);
  const anchors = tile.findAllByType(ProfileHoverCard);
  expect(anchors.map((anchor) => anchor.props.username)).toEqual(['river', 'river']);
  expect(anchors.every((anchor) => !anchor.props.onPress)).toBe(true);
  act(() => tile.props.onPress());
  expect(onPress).toHaveBeenCalledTimes(1);
  act(() => tree.unmount());
});

it('keeps a remote profile free of local trust controls', () => {
  const tree = render(jest.fn(), true);
  expect(tree.root.findAllByType(AccountTrustBadge)).toHaveLength(0);
  act(() => tree.unmount());
});
