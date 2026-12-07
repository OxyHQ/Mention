import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import ComposeThreadItem, { type ComposeThreadItemStyles } from '../ComposeThreadItem';
import { RiTimeFill } from '@oxy.so/bloom/icons/RiTimeFill';
import { RiTimeLine } from '@oxy.so/bloom/icons/RiTimeLine';
import { RiNodeTree } from '@oxy.so/bloom/icons/RiNodeTree';
import type { ThreadItem } from '@/hooks/useThreadManager';

/**
 * A CONTINUATION box's attachment row carries the same controls the first box's
 * does, minus exactly the ones the wire will not take for that entry.
 *
 * The report behind this file was that the first box "has many more things than
 * the others". It did — and the fix was not to make the rows identical, but to
 * ask of each control whether `POST /posts/thread` carries its property PER
 * ENTRY. Measured against the real controller:
 *
 *  - **Podcast** — read off `content.podcast` of EVERY entry, in both modes. So
 *    every box gets it.
 *  - **Lane** — read off `laneId` of every entry, but honored on a BEAST entry
 *    and on a thread's ROOT only: a continuation is created as a reply, and the
 *    controller refuses a lane on one with a 400 that fails the WHOLE batch
 *    before anything is written. So a continuation gets it in beast mode and
 *    not in thread mode.
 *  - **Schedule** and **adding a language** — batch-wide, and so on neither
 *    box's row. Pinned in `ComposeToolbar.test.tsx`.
 *  - **Collaborators** — refused on any batch, so the composer stops passing a
 *    handler once a second box exists. Pinned in `ComposeToolbar.test.tsx`.
 *
 * The real `ComposeToolbar` renders here rather than a stand-in: the question is
 * which controls a continuation ENDS UP with, and a mocked row would answer it
 * with whatever the mock was written to say.
 */

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
    i18n: { language: 'en-US' },
  }),
}));

jest.mock('@oxy.so/bloom/theme', () => ({
  ...jest.requireActual('@oxy.so/bloom/theme'),
  useTheme: () => ({
    colors: {
      border: '#333',
      card: '#fff',
      primary: '#7c3aed',
      text: '#000',
      textSecondary: '#666',
      textTertiary: '#999',
    },
  }),
}));

jest.mock('@oxy.so/bloom/loading', () => ({ Loading: () => null }));
jest.mock('@oxy.so/bloom/hooks', () => ({ useHaptics: () => jest.fn() }));
// Bloom's button entry is untranspiled source. The stand-in keeps Button's
// contract as Bloom's own tests pin it: a button with the given name, disabled
// and busy both announced and both refusing a press, and the glyph painted in
// `color` or, by default, the theme's secondary text colour.
jest.mock('@oxy.so/bloom/button', () => {
  const { TouchableOpacity } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Button: ({
      children,
      accessibilityLabel,
      disabled = false,
      loading: busy = false,
      onPress,
      color,
    }: {
      children: (foreground: string) => React.ReactNode;
      accessibilityLabel: string;
      disabled?: boolean;
      loading?: boolean;
      onPress?: () => void;
      color?: string;
    }) => (
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        accessibilityState={{ disabled, busy }}
        disabled={disabled || busy}
        onPress={onPress}
      >
        {children(color ?? '#666')}
      </TouchableOpacity>
    ),
  };
});
// Bloom's icon barrel is untranspiled ESM. Each glyph becomes a component named
// after its export, so the cases below can still assert on WHICH picture drew.
jest.mock('@oxy.so/bloom/icons', () => {
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  const glyph = (name: string) =>
    Object.assign((props: object) => <View {...props} />, { displayName: name });
  // Every `Ri*` name, one component per name, so a case can assert on the glyph
  // it imports by subpath (the barrel and the subpaths are one mocked module).
  const glyphs = new Map<string, ReturnType<typeof glyph>>();
  return new Proxy(
    { __esModule: true },
    {
      get(target, name) {
        if (name in target) return target[name as keyof typeof target];
        if (
          typeof name !== 'string' ||
          (!name.startsWith('Ri') && !['MediaAttachmentIcon', 'GifAttachmentIcon'].includes(name))
        )
          return undefined;
        if (!glyphs.has(name)) glyphs.set(name, glyph(name));
        return glyphs.get(name);
      },
    },
  );
});

// Cut at the component boundary, like the header and the text input below.
// `ComposeMentionSummary` reaches `useProfileLinkMentions` -> `utils/api` ->
// `lib/oxyServices`, which is ESM and blows the suite up before a single case
// runs — and this file is about which CONTROLS a box draws, so the summary is
// noise either way. The chain appeared under it without this file changing.
jest.mock('@/components/Compose/ComposeMentionSummary.bloom', () => {
  // `ComposeMentionSummary`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    __esModule: true,
    ComposeMentionSummary: () => null,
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
  return { ...mod, ComposeMentionSummary: asView(mod.ComposeMentionSummary) };
});

jest.mock('@/components/Compose/ComposeIdentityHeader.bloom', () => {
  // `ComposeIdentityHeader`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => {
    const { View: RNView } = jest.requireActual<typeof import('react-native')>('react-native');
    return { ComposeIdentityHeader: RNView };
  })() as Record<string, unknown>;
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
  return { ...mod, ComposeIdentityHeader: asView(mod.ComposeIdentityHeader) };
});

jest.mock('@/components/MentionTextInput', () => {
  const { View: RNView } = jest.requireActual<typeof import('react-native')>('react-native');
  return { __esModule: true, default: RNView };
});

// Mocked by PATH, one module each, because `ComposeThreadItem` imports them that
// way — the barrel it used to name re-exports eight sheets it never wanted, so a
// barrel mock here would only work by accident of the import style. Stubbing
// `VideoPreview` is load-bearing rather than tidy: reaching the real module pulls
// in `expo-video`, which this suite does not stand up.
jest.mock('@/components/Compose/VideoPreview.bloom', () => {
  // `VideoPreview`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => {
    const { View: RNView } = jest.requireActual<typeof import('react-native')>('react-native');
    return { VideoPreview: RNView };
  })() as Record<string, unknown>;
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
  return { ...mod, VideoPreview: asView(mod.VideoPreview) };
});
jest.mock('@/components/Compose/PollCreator.bloom', () => {
  // `PollCreator`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => {
    const { View: RNView } = jest.requireActual<typeof import('react-native')>('react-native');
    return { PollCreator: RNView };
  })() as Record<string, unknown>;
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
  return { ...mod, PollCreator: asView(mod.PollCreator) };
});
jest.mock('@/components/Compose/LocationDisplay.bloom', () => {
  // `LocationDisplay`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => {
    const { View: RNView } = jest.requireActual<typeof import('react-native')>('react-native');
    return { LocationDisplay: RNView };
  })() as Record<string, unknown>;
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
  return { ...mod, LocationDisplay: asView(mod.LocationDisplay) };
});
jest.mock('@/components/Compose/ComposeAltButton.bloom', () => {
  // `ComposeAltButton`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => {
    const { View: RNView } = jest.requireActual<typeof import('react-native')>('react-native');
    return { ComposeAltButton: RNView };
  })() as Record<string, unknown>;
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
  return { ...mod, ComposeAltButton: asView(mod.ComposeAltButton) };
});

jest.mock('@/components/Compose/InteractionSettingsPills.bloom', () => {
  // `InteractionSettingsPills`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => {
    const { View: RNView } = jest.requireActual<typeof import('react-native')>('react-native');
    return { __esModule: true, InteractionSettingsPills: RNView };
  })() as Record<string, unknown>;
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
  return { ...mod, InteractionSettingsPills: asView(mod.InteractionSettingsPills) };
});

jest.mock('@/components/Podcast/PostPodcastAttachment.bloom', () => {
  // `PostPodcastAttachment`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => {
    const { View: RNView } = jest.requireActual<typeof import('react-native')>('react-native');
    return { PostPodcastAttachment: RNView };
  })() as Record<string, unknown>;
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
  return { ...mod, PostPodcastAttachment: asView(mod.PostPodcastAttachment) };
});

jest.mock('@/components/Post/PostArticlePreview.bloom', () => {
  // `PostArticlePreview`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => {
    const { View: RNView } = jest.requireActual<typeof import('react-native')>('react-native');
    return { __esModule: true, PostArticlePreview: RNView };
  })() as Record<string, unknown>;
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
  return { ...mod, PostArticlePreview: asView(mod.PostArticlePreview) };
});

jest.mock('@/components/Post/Attachments/PostAttachmentEvent.bloom', () => {
  // `PostAttachmentEvent`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => {
    const { View: RNView } = jest.requireActual<typeof import('react-native')>('react-native');
    return { __esModule: true, PostAttachmentEvent: RNView };
  })() as Record<string, unknown>;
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
  return { ...mod, PostAttachmentEvent: asView(mod.PostAttachmentEvent) };
});

jest.mock('@/components/RoomCard.bloom', () => {
  // `RoomCard`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => {
    const { View: RNView } = jest.requireActual<typeof import('react-native')>('react-native');
    return { __esModule: true, RoomCard: RNView };
  })() as Record<string, unknown>;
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
  return { ...mod, RoomCard: asView(mod.RoomCard) };
});

const baseItem: ThreadItem = {
  id: 'thread-1',
  text: 'A continuation',
  mediaIds: [],
  pollOptions: [],
  pollTitle: '',
  showPollCreator: false,
  location: null,
  mentions: [],
  sources: [],
  article: null,
  event: null,
  room: null,
  podcast: null,
  laneId: null,
  attachmentOrder: [],
  replyPermission: ['anyone'],
  reviewReplies: false,
  quotesDisabled: false,
  isSensitive: false,
  publishAs: null,
};

const styles = new Proxy({} as Record<string, object>, {
  get(target, key: string) {
    if (!(key in target)) target[key] = {};
    return target[key];
  },
}) as unknown as ComposeThreadItemStyles;

const noop = () => {};

function renderItem(
  postingMode: 'thread' | 'beast',
  overrides: Partial<React.ComponentProps<typeof ComposeThreadItem>> = {},
) {
  let tree: TestRenderer.ReactTestRenderer | undefined;
  act(() => {
    tree = TestRenderer.create(
      <ComposeThreadItem
        item={baseItem}
        // Required since the mention summary reads every rendition of a body,
        // not just the primary one. Defaulted here rather than made optional on
        // the component: a caller that forgets it would silently stop counting
        // the language variants toward the post's mentions.
        variantTexts={[]}
        isFocused
        isPosting={false}
        postingMode={postingMode}
        publishAs={null}
        onMentionValueChange={noop}
        onFocus={noop}
        onRemove={noop}
        onMediaPress={noop}
        onPollPress={noop}
        onLocationPress={noop}
        onGifPress={noop}
        onEmojiPress={noop}
        onSourcesPress={noop}
        onArticlePress={noop}
        onEventPress={noop}
        onRoomPress={noop}
        onPollTitleChange={noop}
        onPollDurationChange={noop}
        onPollOptionChange={noop}
        onPollOptionAdd={noop}
        onPollOptionRemove={noop}
        onPollRemove={noop}
        onLocationRemove={noop}
        onMediaRemove={noop}
        onMediaMove={noop}
        onMediaAltPress={noop}
        onArticleRemove={noop}
        onEventRemove={noop}
        onRoomRemove={noop}
        onReplyPermissionChange={noop}
        onQuotesDisabledChange={noop}
        onSensitiveToggle={noop}
        onPodcastPress={noop}
        onPodcastRemove={noop}
        getFileDownloadUrl={(id: string) => id}
        textInputRef={noop}
        styles={styles}
        {...overrides}
      />,
    );
  });
  if (!tree) throw new Error('ComposeThreadItem failed to render');
  return tree;
}

/**
 * What the row's attachment toolbar actually DREW, rather than what the row
 * passed it. The toolbar is memoized, so it has no instance to read props off —
 * and rendered output is the better subject anyway: a prop plumbed to a control
 * the toolbar decided not to render is not an affordance the author has.
 */
function iconNames(tree: TestRenderer.ReactTestRenderer): string[] {
  return tree.root
    .findAll((node) => iconName(node) !== undefined)
    .map((node) => String(iconName(node)));
}

function iconColor(tree: TestRenderer.ReactTestRenderer, name: string): unknown {
  const icon = tree.root.findAll((node) => iconName(node) === name)[0];
  return icon?.props.fill;
}

/** Bloom icons by export name; `undefined` for anything else. */
function iconName(node: TestRenderer.ReactTestInstance): string | undefined {
  const name = typeof node.type === 'function' ? (node.type as React.FC).displayName : undefined;
  return name && /^Ri[A-Z]/.test(name) ? name : undefined;
}

/** The pressable carrying an accessibility label, or `undefined` if absent. */
function control(tree: TestRenderer.ReactTestRenderer, label: string) {
  return tree.root.findAll(
    (node) => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === label,
  )[0];
}

beforeAll(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

describe('ComposeThreadItem — the per-entry controls a continuation carries', () => {
  it('offers a podcast of its own, in both modes', () => {
    for (const mode of ['thread', 'beast'] as const) {
      const onPodcastPress = jest.fn();
      const tree = renderItem(mode, { onPodcastPress });

      act(() => control(tree, 'Add a podcast').props.onPress());
      // Bound to THIS box's id — a handler that forgot to would attach the show
      // to whichever box the composer happened to have focused.
      expect(onPodcastPress).toHaveBeenCalledWith('thread-1');

      act(() => tree.unmount());
    }
  });

  it("tints the podcast control for the box's OWN show, not a shared one", () => {
    const withShow = renderItem('beast', {
      item: { ...baseItem, podcast: { syraPodcastId: 'show-2' } },
    });
    expect(iconColor(withShow, 'RiMic2Line')).toBe('#7c3aed');
    act(() => withShow.unmount());

    const without = renderItem('beast');
    expect(iconColor(without, 'RiMic2Line')).toBe('#666');
    act(() => without.unmount());
  });

  it('takes a lane in BEAST mode, where the entry is an independent post', () => {
    const onLanePress = jest.fn();
    const tree = renderItem('beast', { onLanePress });

    act(() => control(tree, 'Choose a lane').props.onPress());
    expect(onLanePress).toHaveBeenCalledWith('thread-1');

    act(() => tree.unmount());
  });

  it('draws NO lane control in THREAD mode, where the server would refuse one', () => {
    // A continuation is created as a reply, and the controller 400s a lane on
    // one — failing the whole batch, not just this post. So the control has to
    // be absent rather than disabled: there is nothing the author could do here
    // to make it land.
    const tree = renderItem('thread');

    expect(tree.root.findAllByType(RiNodeTree)).toHaveLength(0);
    expect(control(tree, 'Choose a lane')).toBeUndefined();

    act(() => tree.unmount());
  });

  /**
   * `RiNodeTree` has ONE cut, so the box's own assignment shows in the tint alone.
   * Both ends are asserted: a control that never changed would pass either half.
   */
  it("tints the lane glyph for the box's own assignment", () => {
    const assigned = renderItem('beast', {
      item: { ...baseItem, laneId: 'lane-1' },
      onLanePress: noop,
    });
    expect(assigned.root.findByType(RiNodeTree).props.fill).toBe('#7c3aed');
    act(() => assigned.unmount());

    const unassigned = renderItem('beast', { onLanePress: noop });
    expect(unassigned.root.findByType(RiNodeTree).props.fill).toBe('#666');
    act(() => unassigned.unmount());
  });

  /** The batch-level controls stay off this row, in either mode. */
  it('draws no schedule and no language control in either mode', () => {
    for (const mode of ['thread', 'beast'] as const) {
      const tree = renderItem(mode, { onLanePress: noop });

      expect(tree.root.findAllByType(RiTimeLine)).toHaveLength(0);
      expect(tree.root.findAllByType(RiTimeFill)).toHaveLength(0);
      expect(
        iconNames(tree).filter((name) => /^(language(-outline)?|RiGlobalLine)$/.test(name)),
      ).toEqual([]);

      // Not vacuous: the per-entry controls next to them ARE drawn. The lane one
      // appears in BOTH modes here because this case hands the item its handler
      // — the item draws what it is given, and it is the COMPOSER that withholds
      // the handler in thread mode, which the case above pins.
      expect(iconNames(tree)).toEqual(expect.arrayContaining(['RiMic2Line']));
      expect(tree.root.findAllByType(RiNodeTree)).toHaveLength(1);

      act(() => tree.unmount());
    }
  });

  it('draws no collaborators control — a batch refuses them outright', () => {
    const tree = renderItem('beast');

    expect(iconNames(tree).filter((name) => /^RiGroup(Line|Fill)$/.test(name))).toEqual([]);

    act(() => tree.unmount());
  });
});
