import type React from 'react';
import TestRenderer, { type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';

/**
 * The marker beside a channel's name opens the explainer ON THE CHANNEL PAGE.
 *
 * `AccountBadge.test.tsx` proves the badge honours the channel opt-in and that a
 * source scan keeps every other surface off it. (It also owns the only mentions
 * of the prop's NAME outside production code — that scan is an allow-list, so a
 * second test writing it down would read as a new surface arming the marker.)
 * Neither is the thing a reader experiences: between the opt-in and the badge
 * sit `ChannelHeader` and
 * `UserName`, and a prop dropped in either forwards nothing while both of those
 * suites stay green. So this one renders the REAL chain — the header the channel
 * route mounts, the real `UserName`, the real `AccountBadge` — and presses the
 * marker.
 *
 * The control is the same chain with `kind="channel"` and no opt-in, which is
 * exactly the call every other surface makes (a post header, a who-to-follow
 * row, a search result). Without it, "armed on the channel page" and "armed
 * wherever a channel is named" are the same passing run.
 *
 * Mocks below are leaves only — the avatar, the icon font, the theme, the
 * clipboard — kept out because they drag untransformed ESM or native modules
 * into the graph, not because they carry any part of the answer.
 */

const mockShowChannelInfo = jest.fn();

jest.mock('@oxy.so/bloom/styles', () => ({
  ...jest.requireActual('@oxy.so/bloom/styles'),
  useSurfaceFill: () => 'rgb(20, 55, 84)',
  tokens: {
    ...jest.requireActual('@oxy.so/bloom/styles').tokens,
    hitSlop: { sm: 6, md: 8, lg: 12 },
  },
}));
jest.mock('@/components/Channels/ChannelInfoDialog.bloom', () => ({
  showChannelInfo: () => mockShowChannelInfo(),
}));

jest.mock('@/components/ZoomableAvatar', () => ({ ZoomableAvatar: () => null }));
jest.mock('@/components/Profile/PrivateBadge.bloom', () => {
  // `PrivateBadge`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ PrivateBadge: () => null }))() as Record<string, unknown>;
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
  return { ...mod, PrivateBadge: asView(mod.PrivateBadge) };
});
jest.mock('@/hooks/useAccountCategoryLabel', () => ({
  useAccountCategoryLabel: () => (id: string) => id,
}));
jest.mock('@oxy.so/bloom/theme', () => ({
  ...jest.requireActual('@oxy.so/bloom/theme'),
  useTheme: () => ({ colors: { text: '#000000', primary: '#0000ff' } }),
}));
jest.mock('@oxy.so/bloom/toast', () => ({
  ...jest.requireActual('@oxy.so/bloom/toast'),
  toast: jest.fn(),
}));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));

// Host-string stand-ins so "which marker" is read off the render rather than
// re-derived from the props the test passed in.

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string) => {
      const catalog: Record<string, unknown> = require('@/locales/en.json');
      const resolved = key
        .split('.')
        .reduce<unknown>(
          (node, part) =>
            node && typeof node === 'object' ? (node as Record<string, unknown>)[part] : undefined,
          catalog,
        );
      return typeof resolved === 'string' ? resolved : `MISSING_I18N_KEY:${key}`;
    },
  }),
}));

import { ChannelHeader } from '@/components/Profile/ChannelHeader.bloom';
import UserName from '@/components/UserName';
import enStrings from '@/locales/en.json';
import { toElement } from '@oxy.so/bloom-language';

const CHANNEL_LABEL = enStrings.channels.badge.a11yLabel;

function render(element: React.ReactElement): ReactTestRenderer {
  let renderer!: ReactTestRenderer;
  TestRenderer.act(() => {
    renderer = TestRenderer.create(element);
  });
  return renderer;
}

/** The channel marker, wherever it ended up in the tree. */
function marker(renderer: ReactTestRenderer): ReactTestInstance[] {
  return renderer.root.findAll(
    (node) => typeof node.type === 'string' && node.props?.accessibilityLabel === CHANNEL_LABEL,
    { deep: true },
  );
}

function pressHandlers(renderer: ReactTestRenderer): ((event?: unknown) => void)[] {
  const unique = new Set<(event?: unknown) => void>();
  renderer.root
    .findAll((node) => typeof node.props?.onPress === 'function', { deep: true })
    .forEach((node) => unique.add(node.props.onPress));
  return [...unique];
}

beforeEach(() => {
  mockShowChannelInfo.mockClear();
});

describe('the channel page arms the marker beside the name', () => {
  it('renders it as a button and opens the explainer when it is pressed', () => {
    const renderer = render(
      toElement(
        ChannelHeader({
          displayName: 'The Daily',
          username: 'thedaily',
          isPrivate: false,
          UserNameComponent: UserName,
        }),
      ),
    );

    const found = marker(renderer);
    expect(found).toHaveLength(1);
    expect(found[0].props.accessibilityRole).toBe('button');

    expect(mockShowChannelInfo).not.toHaveBeenCalled();
    TestRenderer.act(() => {
      pressHandlers(renderer).forEach((press) => press());
    });
    expect(mockShowChannelInfo).toHaveBeenCalledTimes(1);
  });
});

describe('every other surface that names a channel leaves the marker alone', () => {
  it('renders the SAME marker as a plain image with no handler', () => {
    // The `UserName` call a post header, a who-to-follow row and a search result
    // all make: the account's kind, no opt-in.
    const renderer = render(<UserName name="The Daily" handle="thedaily" kind="channel" />);

    const found = marker(renderer);
    // Positive control — inert is not "absent", and the whole point of this file
    // is that the two are told apart.
    expect(found).toHaveLength(1);
    expect(found[0].props.accessibilityRole).toBe('image');

    TestRenderer.act(() => {
      pressHandlers(renderer).forEach((press) => press());
    });
    expect(mockShowChannelInfo).not.toHaveBeenCalled();
  });
});
