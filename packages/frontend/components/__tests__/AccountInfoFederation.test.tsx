jest.mock('@/hooks/useSupervisionState', () => ({
  useSupervisionState: () => ({ ready: true, supervised: false, isError: false }),
}));
import type React from 'react';
import TestRenderer, { type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';

/**
 * The About screen's federation section: the SAME title and icon for every
 * non-Oxy account (no "Bluesky" / "Instagram" section), while its rows still
 * say where the account lives — the network by name, the handle, and the link
 * to the original profile.
 *
 * Bloom's settings list and the screen's chrome are host strings, so the
 * section's title and each row's icon/title/value are read off the render.
 */

const mockProfile: { current: Record<string, unknown> | null } = { current: null };

// Same stand-in as `utils/__tests__/federationInfo.test.ts` (core ships ESM only).
jest.mock('@oxy.so/core', () => ({
  getNormalizedUserHandle: ({ username, instance }: { username?: string; instance?: string }) =>
    username && !username.includes('@') && instance ? `${username}@${instance}` : username,
}));
jest.mock('@oxy.so/bloom/page-header', () => ({
  ...jest.requireActual('@oxy.so/bloom/page-header'),
  PageHeader: 'PageHeader',
}));
jest.mock('@/components/ZoomableAvatar', () => ({ ZoomableAvatar: 'ZoomableAvatar' }));
jest.mock('@oxy.so/bloom/screen', () => ({
  ...jest.requireActual('@oxy.so/bloom/screen'),
  Screen: ({ children }: { children: unknown }) => children,
  ScreenScrollView: ({ children }: { children: unknown }) => children,
}));
jest.mock('@oxy.so/bloom/grouped-section', () => ({
  ...jest.requireActual('@oxy.so/bloom/grouped-section'),
  GroupedSection: 'GroupedSection',
  GroupedSectionItem: 'GroupedSectionItem',
}));
jest.mock('@oxy.so/bloom/theme', () => ({
  ...jest.requireActual('@oxy.so/bloom/theme'),
  BloomColorScope: ({ children }: { children: React.ReactNode }) => children,
  useTheme: () => ({ colors: { textSecondary: '#666' } }),
}));
jest.mock('@oxy.so/bloom/loading', () => ({
  ...jest.requireActual('@oxy.so/bloom/loading'),
  Loading: 'Loading',
}));
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  Redirect: 'Redirect',
}));
jest.mock('@/hooks/useAccountCategoryLabel', () => ({
  useAccountCategoryLabel: () => (id: string) => id,
}));
jest.mock('@/components/UserName', () => ({ __esModule: true, default: 'UserName' }));
jest.mock('@/components/settings/RowIcon.bloom', () => {
  // `RowIcon`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ RowIcon: 'RowIcon' }))() as Record<string, unknown>;
  // Each mocked view is its own element type: the view a TS importer imports is what it finds
  // drawn (`findByType(X)`, `element.type === X`). Called by a view, it is that element; drawn
  // by React (the marker prop), it draws the mock, whose hooks run in that draw. A node the mock
  // gives (a mock that was a view already) is drawn as that node.
  const drawing = '__bloomMockDrawn';
  const asView = (c: unknown) => {
    if (
      !(
        typeof c === 'function' ||
        typeof c === 'string' ||
        (typeof c === 'object' && c !== null && '$$typeof' in c)
      )
    )
      return c;
    const component =
      typeof c !== 'function' ||
      Boolean((c as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent);
    const View = (props?: Record<string, unknown>): unknown => {
      // The language's core entry: the root's source pulls in every family (454 modules under
      // jest-expo, seconds on a cold cache); these three are the core's.
      const { Embed, isNode, toElement } = jest.requireActual<
        typeof import('@oxy.so/bloom-language/core')
      >('@oxy.so/bloom-language/core');
      const { createElement, isValidElement } = jest.requireActual<typeof import('react')>('react');
      const given: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(props ?? {})) {
        // A node handed in a prop (the view's children) is the element the TS component took.
        if (k !== drawing)
          given[k] = isNode(v)
            ? toElement(v)
            : Array.isArray(v)
              ? v.map((x, i) => (isNode(x) ? toElement(x, i) : x))
              : v;
      }
      if (props?.[drawing] !== true)
        return Embed(createElement(View as never, { ...given, [drawing]: true }));
      if (component) return createElement(c as never, given);
      const out = (c as (props: object) => unknown)(given);
      return isValidElement(out) || out == null || typeof out === 'string'
        ? out
        : toElement(out as never);
    };
    return Object.assign(View, {
      displayName:
        (c as { displayName?: string; name?: string }).displayName ?? (c as { name?: string }).name,
    });
  };
  return { ...mod, RowIcon: asView(mod.RowIcon) };
});
jest.mock('@/components/Fediverse/FediverseInfoDialog', () => ({ showFediverseInfo: jest.fn() }));
jest.mock('@/components/Trust/TrustInfoDialog', () => ({ showTrustInfo: jest.fn() }));
jest.mock('@/utils/openExternalLink', () => ({ openExternalLink: jest.fn() }));
jest.mock('@/hooks/useReputationCheck', () => ({
  useReputationCheck: () => ({ data: undefined, isError: false }),
}));
jest.mock('@/components/Profile/ProfileUnavailable', () => ({
  ProfileUnavailable: 'ProfileUnavailable',
}));
jest.mock('@/components/Profile/hooks/useRoutedProfileUsername', () => ({
  useRoutedProfileUsername: () => 'someone',
}));
jest.mock('@/components/Profile/hooks/useProfileAccount', () => ({
  useProfileAccount: () => ({
    profileData: mockProfile.current,
    loading: false,
    notFound: false,
    refresh: jest.fn(),
    colorName: undefined,
  }),
  useProfileCanonicalHref: () => null,
}));
jest.mock('react-i18next', () =>
  jest.requireActual('@/test-support/catalog').catalogTranslationMock(),
);

import { AccountInfoScreen } from '../AccountInfoScreen.bloom';
import { RiFediverseLine } from '@oxy.so/bloom/icons/RiFediverseLine';
import { catalogText } from '@/test-support/catalog';
import { toElement } from '@oxy.so/bloom-language';

function render(profile: Record<string, unknown>): ReactTestRenderer {
  mockProfile.current = {
    id: 'p1',
    username: profile.username,
    design: { displayName: 'Someone' },
    isFederated: true,
    ...profile,
  };
  let renderer!: ReactTestRenderer;
  TestRenderer.act(() => {
    renderer = TestRenderer.create(toElement(AccountInfoScreen({ routedFamily: 'person' })));
  });
  return renderer;
}

function federationSection(renderer: ReactTestRenderer): ReactTestInstance {
  const [section] = renderer.root.findAll(
    (node) =>
      node.type === ('GroupedSection' as unknown) &&
      node.props.footer !== undefined &&
      node.findAll((child) => child.props?.title === catalogText('fediverse.about.network'))
        .length > 0,
  );
  return section;
}

function row(section: ReactTestInstance, title: string): ReactTestInstance {
  return section.find(
    (node) => node.type === ('GroupedSectionItem' as unknown) && node.props.title === title,
  );
}

describe('AccountInfoScreen — one Fediverse section for every non-Oxy account', () => {
  it.each([
    [
      'ActivityPub',
      {
        username: 'alice',
        instance: 'mastodon.social',
        actorUri: 'https://mastodon.social/users/alice',
      },
      'networkActivityPub',
      'https://mastodon.social/users/alice',
    ],
    [
      'Bluesky',
      { username: 'alice.bsky.social', instance: 'bsky.social', actorUri: 'did:plc:abc123' },
      'networkBluesky',
      'https://bsky.app/profile/did:plc:abc123',
    ],
    [
      'Instagram (Graph API)',
      { username: 'zuck', instance: 'instagram.com', actorUri: 'instagram-graph:1784140' },
      'networkInstagram',
      'https://www.instagram.com/zuck/',
    ],
  ] as const)(
    '%s: generic title and icon; the rows still name the network and link out',
    (_case, profile, networkKey, original) => {
      const section = federationSection(render({ ...profile }));

      expect(section.props.title).toBe(catalogText('fediverse.about.title'));
      const network = row(section, catalogText('fediverse.about.network'));
      expect(network.props.icon.type).toBe(RiFediverseLine);
      expect(network.props.value).toBe(catalogText(`fediverse.about.${networkKey}`));

      // Kept: the link to the ORIGINAL profile.
      const view = row(section, catalogText('fediverse.about.viewOriginal'));
      const { openExternalLink } = jest.requireMock('@/utils/openExternalLink') as {
        openExternalLink: jest.Mock;
      };
      openExternalLink.mockClear();
      TestRenderer.act(() => view.props.onPress());
      expect(openExternalLink).toHaveBeenCalledWith(original);
    },
  );

  it('draws no federation section for an Oxy account', () => {
    const renderer = render({ username: 'oxyuser', isFederated: false });
    expect(federationSection(renderer)).toBeUndefined();
  });
});

describe('avatar gallery share link', () => {
  it.each([
    [{ username: 'alice', isFederated: false }, 'https://mention.earth/@alice'],
    [{ username: 'news', kind: 'channel', isFederated: false }, 'https://mention.earth/c/news'],
    [
      { username: 'news@remote.example', kind: 'channel', isFederated: true },
      'https://mention.earth/@news%40remote.example',
    ],
    [{ username: undefined }, null],
  ])('passes the resolved profile permalink or disables sharing', (profile, expected) => {
    const renderer = render(profile);
    // The `.bloom` screen hands `none` (undefined), which ZoomableAvatar defaults to `null` as the TS did.
    expect(renderer.root.findByType('ZoomableAvatar' as never).props.shareUrl ?? null).toBe(
      expected,
    );
    TestRenderer.act(() => renderer.unmount());
  });
});
