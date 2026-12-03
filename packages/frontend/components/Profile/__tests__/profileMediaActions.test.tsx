import TestRenderer, { act } from 'react-test-renderer';
import { ProfileMedia } from '../ProfileMedia';
import { PinnedMediaSection } from '../EditProfile/PinnedMediaSection.bloom';
import { toElement } from '@oxy.so/bloom-language';

const mockOpen = jest.fn();
let mockMedia: unknown = null;
jest.mock('../openProfileMediaPicker', () => ({
  openProfileMediaPicker: (...args: unknown[]) => mockOpen(...args),
}));
jest.mock('@/stores/appearanceStore', () => ({
  useAppearanceStore: (select: (state: unknown) => unknown) =>
    select({ mySettings: { profileMedia: mockMedia } }),
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@oxy.so/bloom/theme', () => ({
  ...jest.requireActual('@oxy.so/bloom/theme'),
  useTheme: () => ({ colors: { primary: '#000' } }),
}));
jest.mock('@oxy.so/bloom/icons/RiAddLine', () => ({
  ...jest.requireActual('@oxy.so/bloom/icons/RiAddLine'),
  RiAddLine: () => null,
}));
jest.mock('../ProfileSong.bloom', () => {
  // `ProfileSong`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    ProfileSong: ({ onEdit }: { onEdit: () => void }) => {
      const React = jest.requireActual<typeof import('react')>('react');
      const { Pressable: Button } =
        jest.requireActual<typeof import('react-native')>('react-native');
      return React.createElement(Button, { onPress: onEdit, testID: 'edit-song' });
    },
  }))() as Record<string, unknown>;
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
  return { ...mod, ProfileSong: asView(mod.ProfileSong) };
});
jest.mock('@/components/Podcast/PodcastCard.bloom', () => {
  // `PodcastCard`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    PodcastCard: ({ onEdit }: { onEdit: () => void }) => {
      const React = jest.requireActual<typeof import('react')>('react');
      const { Pressable: Button } =
        jest.requireActual<typeof import('react-native')>('react-native');
      return React.createElement(Button, { onPress: onEdit, testID: 'edit-podcast' });
    },
  }))() as Record<string, unknown>;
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
  return { ...mod, PodcastCard: asView(mod.PodcastCard) };
});

const song = {
  type: 'song' as const,
  syraTrackId: 'track',
  title: 'Song',
  artist: 'Artist',
  previewUrl: 'https://example.test/preview',
  startSec: 0,
};
const podcast = {
  type: 'podcast' as const,
  syraPodcastId: 'podcast',
  title: 'Podcast',
  showUrl: 'https://example.test/show',
};

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mockOpen.mockClear();
  mockMedia = null;
});

it.each([song, podcast])('opens the existing $type from the profile', (media) => {
  const rendered: { current: TestRenderer.ReactTestRenderer | null } = { current: null };
  act(() => {
    rendered.current = TestRenderer.create(<ProfileMedia media={media} isOwnProfile />);
  });
  const renderer = rendered.current;
  if (!renderer) throw new Error('Profile media did not render');
  act(() => renderer.root.findByProps({ testID: `edit-${media.type}` }).props.onPress());
  expect(mockOpen).toHaveBeenCalledWith(media);
  act(() => renderer.unmount());
});

it('opens an empty picker to add pinned media in profile settings', () => {
  const rendered: { current: TestRenderer.ReactTestRenderer | null } = { current: null };
  act(() => {
    rendered.current = TestRenderer.create(toElement(PinnedMediaSection()));
  });
  const renderer = rendered.current;
  if (!renderer) throw new Error('Pinned media section did not render');
  act(() => renderer.root.findByProps({ accessibilityLabel: 'profile.media.add' }).props.onPress());
  // The picker opens with no current media. The `.bloom` section hands the migrated picker
  // Bloom's one absent value, `none` (`undefined`), where the TS passed `null`.
  expect(mockOpen).toHaveBeenCalledTimes(1);
  expect(mockOpen.mock.calls[0][0] ?? null).toBeNull();
  act(() => renderer.unmount());
});

it('opens the existing selection from profile settings', () => {
  mockMedia = podcast;
  const rendered: { current: TestRenderer.ReactTestRenderer | null } = { current: null };
  act(() => {
    rendered.current = TestRenderer.create(toElement(PinnedMediaSection()));
  });
  const renderer = rendered.current;
  if (!renderer) throw new Error('Pinned media section did not render');
  act(() => renderer.root.findByProps({ testID: 'edit-podcast' }).props.onPress());
  expect(mockOpen).toHaveBeenCalledWith(podcast);
  act(() => renderer.unmount());
});
