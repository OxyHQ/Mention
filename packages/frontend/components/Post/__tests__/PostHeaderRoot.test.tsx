import { StyleSheet } from 'react-native';
jest.mock('@oxy.so/bloom/agent-avatar', () => ({
  ...jest.requireActual('@oxy.so/bloom/agent-avatar'),
  parseAvatarCharacter: jest.requireActual(
    require('node:path').join(
      require.resolve('@oxy.so/bloom/package.json'),
      '../src/agent-avatar/character.ts',
    ),
  ).parseAvatarCharacter,
  avatarCharacterInColor: jest.requireActual(
    require('node:path').join(
      require.resolve('@oxy.so/bloom/package.json'),
      '../src/agent-avatar/character.ts',
    ),
  ).avatarCharacterInColor,
  useAvatarRendererCapabilities: () => ({ sharedLiveRendering: true }),
}));
import TestRenderer, { act } from 'react-test-renderer';

import PostHeader from '../PostHeader';

/**
 * The header's root is ONE node, and it carries both jobs.
 *
 * It used to be two nested `View`s with a single child between them: an outer
 * one holding `paddingHorizontal` and an inner one holding the row layout.
 * Padding and `flex-row` do not interact, so the pair drew exactly what one node
 * draws — but a react-native primitive is not free here. Metro's NativeWind
 * resolver (`withNativewind` defaults `globalClassNamePolyfill: true`, and
 * metro.config.js does not override it) rewrites every `react-native` import to
 * `react-native-css/components`, so each primitive is an interop component: two
 * `useContext`, two `useState`, an effect and a rule evaluation, per post, per
 * mount, className or not.
 *
 * Both halves are needed. Alone, "one root node" is satisfied by a header that
 * dropped the caller's padding; alone, "the padding is applied" is satisfied by
 * the nested pair this test exists to forbid.
 */

jest.mock('@oxy.so/bloom/icons', () => ({
  ...jest.requireActual('@oxy.so/bloom/icons'),
  RiChat3Fill: 'RiChat3Fill',
  RiMoreFill: 'RiMoreFill',
}));
jest.mock('@/components/ui/LiveAvatar', () => ({ LiveAvatar: 'LiveAvatar' }));
jest.mock('@oxy.so/bloom/avatar-group', () => ({
  ...jest.requireActual('@oxy.so/bloom/avatar-group'),
  AvatarGroup: 'AvatarGroup',
}));
jest.mock('../../UserName', () => ({ __esModule: true, default: 'UserName' }));
jest.mock('@oxy.so/bloom/toast', () => ({
  ...jest.requireActual('@oxy.so/bloom/toast'),
  toast: () => undefined,
}));
jest.mock('@oxy.so/bloom/theme', () => ({
  ...jest.requireActual('@oxy.so/bloom/theme'),
  useTheme: () => ({ colors: { textSecondary: '#8899a6' } }),
}));
jest.mock('@/components/AccountBadge', () => ({ AccountBadge: () => null }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

// `@oxy.so/core` ships ESM and is not transformed in this suite; the header only
// reaches it for the handle, and this is its rule for a local account.
jest.mock('@oxy.so/core', () => ({
  getNormalizedUserHandle: (user: { username?: string }) => user?.username ?? null,
}));

it('renders one root node carrying both the padding and the row layout', () => {
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  act(() => {
    renderer = TestRenderer.create(
      <PostHeader
        user={{ displayName: 'Nate Isern', handle: 'nate' }}
        date="2026-08-01T10:00:00.000Z"
        paddingHorizontal={12}
      />,
    );
  });
  if (!renderer) throw new Error('render produced no tree');
  const root = renderer.toJSON();
  if (root === null || Array.isArray(root)) throw new Error('expected a single root');

  // The language writes a horizontal padding as its two logical edges, and the row as its style.
  expect(StyleSheet.flatten(root.props.style)).toMatchObject({
    paddingStart: 12,
    paddingEnd: 12,
    flexDirection: 'row',
  });

  // The avatar and the content column are the root's OWN children — there is
  // no single-child View between them and the padding.
  const childTypes = (root.children ?? []).map((c) =>
    typeof c === 'string' ? 'text' : (c as { type: string }).type,
  );
  expect(childTypes).toContain('LiveAvatar');

  act(() => renderer?.unmount());
});

it('stacks the focused handle below the name and omits the relative timestamp', () => {
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  act(() => {
    renderer = TestRenderer.create(
      <PostHeader
        detail
        user={{ displayName: 'Nate Isern', handle: 'nate' }}
        date="2026-08-01T10:00:00.000Z"
      />,
    );
  });
  if (!renderer) throw new Error('render produced no tree');
  const json = JSON.stringify(renderer.toJSON());
  expect(json).toContain('@nate');
  expect(json).not.toContain('·');
  const styleOf = (node: { props: { style?: unknown } }) =>
    StyleSheet.flatten(node.props.style as never) ?? {};
  // A view's layout as its className names it (JSX) or as its style holds it (the language).
  const column = renderer.root.findAll(
    (node) =>
      node.props.className === 'items-start' ||
      (typeof node.type === 'string' &&
        styleOf(node).alignItems === 'flex-start' &&
        styleOf(node).flexDirection !== 'row'),
  )[0];
  expect(column).toBeDefined();
  const nameRow = column.findAll(
    (node) =>
      node.props.className === 'flex-row items-center' ||
      (typeof node.type === 'string' &&
        styleOf(node).flexDirection === 'row' &&
        styleOf(node).alignItems === 'center'),
  )[0];
  expect(nameRow.findAll((node) => node.props.name === 'Nate Isern').length).toBeGreaterThan(0);
  expect(nameRow.findAll((node) => node.children.includes('@nate'))).toHaveLength(0);
  act(() => renderer?.unmount());
});
