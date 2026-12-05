import React from 'react';
import { Text, TextInput, TouchableOpacity } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import type { MentionTextInputHandle } from '@/components/MentionTextInput';
import { VariantEditor } from '../VariantEditor.bloom';
import { toElement, Embed } from '@oxy.so/bloom-language/core';

// Keep the renderer boundary isolated; the account policy has its own contract tests.
jest.mock('@oxy.so/bloom/agent-avatar', () => ({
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
  useAvatarRendererCapabilities: () => ({ sharedLiveRendering: false }),
}));

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options?: { defaultValue?: string; language?: string }) =>
      options?.defaultValue?.replace('{{language}}', options.language ?? '') ?? _key,
  }),
}));

// The rest of the module is real: a `.bloom` view paints from `readThemePaint`.
jest.mock('@oxy.so/bloom/theme', () => ({
  ...jest.requireActual('@oxy.so/bloom/theme'),
  useTheme: () => ({ colors: { border: '#333', primary: '#70f', textSecondary: '#777' } }),
}));

jest.mock('@oxy.so/bloom/avatar', () => ({
  Avatar: jest.requireActual<typeof import('react-native')>('react-native').View,
}));
jest.mock('@oxy.so/bloom/loading', () => ({
  Loading: jest.requireActual<typeof import('react-native')>('react-native').View,
}));
jest.mock('@/components/Compose/VideoPreview.bloom', () => {
  // `VideoPreview`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    VideoPreview: jest.requireActual<typeof import('react-native')>('react-native').View,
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
  return { ...mod, VideoPreview: asView(mod.VideoPreview) };
});
jest.mock('@/components/Compose/ComposeAltButton.bloom', () => {
  // `ComposeAltButton`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    ComposeAltButton: jest.requireActual<typeof import('react-native')>('react-native').View,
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
  return { ...mod, ComposeAltButton: asView(mod.ComposeAltButton) };
});
jest.mock('@/components/Post/PostArticlePreview.bloom', () => {
  // `PostArticlePreview`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    __esModule: true,
    PostArticlePreview: jest.requireActual<typeof import('react-native')>('react-native').View,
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
  return { ...mod, PostArticlePreview: asView(mod.PostArticlePreview) };
});

jest.mock('@/components/MentionTextInput', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { TextInput: RNTextInput } =
    jest.requireActual<typeof import('react-native')>('react-native');
  const MockMentionTextInput = React.forwardRef((props: Record<string, unknown>, ref) => {
    React.useImperativeHandle(ref, () => ({
      focus: jest.fn(),
      insertTextAtCursor: jest.fn(),
    }));
    return React.createElement(RNTextInput, props);
  });
  MockMentionTextInput.displayName = 'MockMentionTextInput';
  return {
    __esModule: true,
    default: MockMentionTextInput,
  };
});

const emptyItem = {
  text: '',
  media: { mode: 'inherit' as const, alt: {} },
  article: null,
};

it('keeps the toolbar mounted and wires the active rendition input', () => {
  const onMentionValueChange = jest.fn();
  const onFocus = jest.fn();
  const onTranslate = jest.fn();
  const onPickOwnMedia = jest.fn();
  const onArticlePress = jest.fn();
  const ref = React.createRef<MentionTextInputHandle>();
  let renderer: TestRenderer.ReactTestRenderer | undefined;

  act(() => {
    renderer = TestRenderer.create(
      toElement(
        VariantEditor({
          itemId: 'main',
          tag: 'es',
          item: emptyItem,
          primaryText: 'Hello',
          sharedMedia: [{ id: 'shared-image', type: 'image' }],
          hasArticle: true,
          userAvatar: undefined,
          isFocused: true,
          isPosting: false,
          isTranslating: false,
          getFileDownloadUrl: (id) => id,
          mentions: [],
          onMentionValueChange,
          onFocus,
          onTranslate,
          onSharedAltPress: jest.fn(),
          onOwnAltPress: jest.fn(),
          onPickOwnMedia,
          onRemoveOwnMedia: jest.fn(),
          onUseSharedMedia: jest.fn(),
          onArticlePress,
          onArticleReset: jest.fn(),
          textInputRef: ref,
          toolbar: Embed(<Text>Persistent toolbar</Text>),
        }),
      ),
    );
  });

  if (!renderer) throw new Error('variant editor did not render');
  expect(renderer.root.findByProps({ children: 'Persistent toolbar' })).toBeTruthy();
  expect(ref.current).not.toBeNull();

  const input = renderer.root.findByType(TextInput);
  act(() => input.props.onValueChange({ text: 'Hola', mentions: [] }));
  act(() => input.props.onFocus());
  act(() => {
    renderer?.root.findAllByType(TouchableOpacity)[0]?.props.onPress();
  });
  act(() => {
    renderer?.root.findAllByType(TouchableOpacity)[1]?.props.onPress();
    renderer?.root.findAllByType(TouchableOpacity)[2]?.props.onPress();
  });

  expect(onMentionValueChange).toHaveBeenCalledWith('main', { text: 'Hola', mentions: [] });
  expect(onFocus).toHaveBeenCalledWith('main');
  expect(onTranslate).toHaveBeenCalledWith('main');
  expect(onPickOwnMedia).toHaveBeenCalledWith('main');
  expect(onArticlePress).toHaveBeenCalledWith('main');
});
