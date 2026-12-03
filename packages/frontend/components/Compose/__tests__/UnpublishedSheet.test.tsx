import type React from 'react';
import { Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { toElement } from '@oxy.so/bloom-language/core';
import { UnpublishedSheet as UnpublishedSheetView } from '../UnpublishedSheet.bloom';

/** The sheet as ComposeScreen draws it: the view, as a React component. */
const UnpublishedSheet = (props: Parameters<typeof UnpublishedSheetView>[0]) =>
  toElement(UnpublishedSheetView(props));

/**
 * The reported bug was discoverability, not plumbing: the scheduled-posts
 * endpoint had been live and routed for a long time with no way to reach it, and
 * users went looking in the drafts sheet. So the thing worth guarding is that
 * BOTH tabs exist on that one sheet and that picking one swaps the panel — a
 * regression here would restore the original complaint even with the hook and
 * the list still perfectly correct.
 */

const mockRouterPush = jest.fn();
const mockToast = jest.fn();

const mockScheduled: {
  scheduledPosts: { id: string }[];
  isLoading: boolean;
  isError: boolean;
  refetch: jest.Mock;
  cancelScheduledPost: jest.Mock;
} = {
  scheduledPosts: [],
  isLoading: false,
  isError: false,
  refetch: jest.fn(),
  cancelScheduledPost: jest.fn(),
};

const mockServerDrafts: {
  serverDrafts: { id: string }[];
  isLoading: boolean;
  isError: boolean;
  refetch: jest.Mock;
  publishServerDraft: jest.Mock;
  deleteServerDraft: jest.Mock;
} = {
  serverDrafts: [],
  isLoading: false,
  isError: false,
  refetch: jest.fn(),
  publishServerDraft: jest.fn(),
  deleteServerDraft: jest.fn(),
};

jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useRouter: () => ({ push: mockRouterPush }),
}));

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
    i18n: { language: 'en-US' },
  }),
}));

// The confirm-and-act helpers localize through the app's i18n at call time; here it is the same stub.
jest.mock('@/lib/i18n', () => ({
  __esModule: true,
  default: {
    t: (...args: unknown[]) =>
      (
        jest.requireMock('react-i18next') as {
          useTranslation: () => { t: (...a: unknown[]) => string };
        }
      )
        .useTranslation()
        .t(...args),
  },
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

jest.mock('@oxy.so/bloom/page-header', () => {
  const react = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return {
    ...jest.requireActual('@oxy.so/bloom/page-header'),
    PageHeader: () => react.createElement(View),
  };
});

jest.mock('@oxy.so/bloom/button', () => {
  const { TouchableOpacity } = jest.requireActual('react-native');
  return {
    ...jest.requireActual('@oxy.so/bloom/button'),
    Button: TouchableOpacity,
  };
});
jest.mock('@oxy.so/bloom/toast', () => ({
  ...jest.requireActual('@oxy.so/bloom/toast'),
  toast: (...args: unknown[]) => mockToast(...args),
}));

jest.mock('@oxy.so/bloom/icons', () => ({
  ...jest.requireActual('@oxy.so/bloom/icons'),
  RiCloseLine: () => null,
}));

jest.mock('@/hooks/useScheduledPosts', () => ({
  useScheduledPosts: () => mockScheduled,
}));

jest.mock('@/hooks/useServerDrafts', () => ({
  useServerDrafts: () => mockServerDrafts,
}));

jest.mock('../DraftsList.bloom', () => {
  // `DraftsList`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => {
    const react = jest.requireActual('react');
    const { Text: RNText, TouchableOpacity, View } = jest.requireActual('react-native');
    return {
      __esModule: true,
      // The real list reads its rows from `useDraftsList`; here it only has to
      // hand the sheet a device draft and an account draft to act on.
      DraftsList: (props: {
        onPreviewDraft: (draft: { id: string }) => void;
        onLoadDraft: (draft: { id: string }) => void;
        onPreviewServerDraft: (post: { id: string }) => void;
        onEditServerDraft: (post: { id: string }) => void;
      }) =>
        react.createElement(
          View,
          null,
          react.createElement(RNText, null, 'DRAFTS PANEL'),
          react.createElement(TouchableOpacity, {
            key: 'load',
            accessibilityRole: 'button',
            accessibilityLabel: 'draft-load',
            onPress: () => props.onLoadDraft({ id: 'draft-1' }),
          }),
          react.createElement(TouchableOpacity, {
            key: 'server-preview',
            accessibilityRole: 'button',
            accessibilityLabel: 'server-draft-row',
            onPress: () => props.onPreviewServerDraft({ id: 'server-draft-1' }),
          }),
          react.createElement(TouchableOpacity, {
            key: 'server-edit',
            accessibilityRole: 'button',
            accessibilityLabel: 'server-draft-edit',
            onPress: () => props.onEditServerDraft({ id: 'server-draft-1' }),
          }),
          react.createElement(TouchableOpacity, {
            key: 'preview',
            accessibilityRole: 'button',
            accessibilityLabel: 'draft-row',
            onPress: () => props.onPreviewDraft({ id: 'draft-1' }),
          }),
        ),
    };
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
  return { ...mod, DraftsList: asView(mod.DraftsList) };
});

jest.mock('../ScheduledPostsList.bloom', () => {
  // `ScheduledPostsList`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => {
    const react = jest.requireActual('react');
    const { Text: RNText, TouchableOpacity, View } = jest.requireActual('react-native');
    return {
      __esModule: true,
      ScheduledPostsList: (props: {
        posts: { id: string }[];
        onPreview: (post: unknown) => void;
        onEdit: (post: unknown) => void;
      }) =>
        react.createElement(
          View,
          null,
          react.createElement(
            TouchableOpacity,
            {
              key: 'row',
              accessibilityRole: 'button',
              accessibilityLabel: 'row',
              onPress: () => props.onPreview(props.posts[0]),
            },
            react.createElement(RNText, null, 'SCHEDULED PANEL'),
          ),
          react.createElement(TouchableOpacity, {
            key: 'edit',
            accessibilityRole: 'button',
            accessibilityLabel: 'edit-row',
            onPress: () => props.onEdit(props.posts[0]),
          }),
        ),
    };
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
  return { ...mod, ScheduledPostsList: asView(mod.ScheduledPostsList) };
});

jest.mock('../ServerDraftPreview.bloom', () => {
  // `ServerDraftPreview`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => {
    const react = jest.requireActual('react');
    const { Text: RNText, TouchableOpacity, View } = jest.requireActual('react-native');
    return {
      __esModule: true,
      ServerDraftPreview: (props: {
        post: { id: string };
        onBack: () => void;
        onEdit: () => void;
      }) =>
        react.createElement(
          View,
          null,
          react.createElement(
            TouchableOpacity,
            {
              key: 'back',
              accessibilityRole: 'button',
              accessibilityLabel: 'server-draft-back',
              onPress: props.onBack,
            },
            react.createElement(RNText, null, `SERVER DRAFT PREVIEW ${props.post.id}`),
          ),
          react.createElement(TouchableOpacity, {
            key: 'edit',
            accessibilityRole: 'button',
            accessibilityLabel: 'server-draft-preview-edit',
            onPress: props.onEdit,
          }),
        ),
    };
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
  return { ...mod, ServerDraftPreview: asView(mod.ServerDraftPreview) };
});

jest.mock('../DraftPreview.bloom', () => {
  // `DraftPreview`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => {
    const react = jest.requireActual('react');
    const { Text: RNText, TouchableOpacity, View } = jest.requireActual('react-native');
    return {
      __esModule: true,
      DraftPreview: (props: { draft: { id: string }; onBack: () => void; onEdit: () => void }) =>
        react.createElement(
          View,
          null,
          react.createElement(
            TouchableOpacity,
            {
              key: 'back',
              accessibilityRole: 'button',
              accessibilityLabel: 'draft-back',
              onPress: props.onBack,
            },
            react.createElement(RNText, null, `DRAFT PREVIEW ${props.draft.id}`),
          ),
          react.createElement(TouchableOpacity, {
            key: 'edit',
            accessibilityRole: 'button',
            accessibilityLabel: 'draft-edit',
            onPress: props.onEdit,
          }),
        ),
    };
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
      // `/core`, which the importer has already loaded: the root also loads every chrome family,
      // synchronously, inside whichever test first draws this mock (seconds on a cold CI runner).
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
  return { ...mod, DraftPreview: asView(mod.DraftPreview) };
});

jest.mock('../ScheduledPostPreview.bloom', () => {
  // `ScheduledPostPreview`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => {
    const react = jest.requireActual('react');
    const { Text: RNText, TouchableOpacity, View } = jest.requireActual('react-native');
    return {
      __esModule: true,
      ScheduledPostPreview: (props: {
        post: { id: string };
        onBack: () => void;
        onEdit: () => void;
      }) =>
        react.createElement(
          View,
          null,
          react.createElement(
            TouchableOpacity,
            {
              key: 'back',
              accessibilityRole: 'button',
              accessibilityLabel: 'back',
              onPress: props.onBack,
            },
            react.createElement(RNText, null, `PREVIEW ${props.post.id}`),
          ),
          react.createElement(TouchableOpacity, {
            key: 'edit',
            accessibilityRole: 'button',
            accessibilityLabel: 'edit-preview',
            onPress: props.onEdit,
          }),
        ),
    };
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
  return { ...mod, ScheduledPostPreview: asView(mod.ScheduledPostPreview) };
});

function renderSheet(overrides: Partial<React.ComponentProps<typeof UnpublishedSheet>> = {}) {
  let tree: TestRenderer.ReactTestRenderer | undefined;
  act(() => {
    tree = TestRenderer.create(
      <UnpublishedSheet
        onClose={() => {}}
        onLoadDraft={() => {}}
        currentDraftId={null}
        {...overrides}
      />,
    );
  });
  if (!tree) throw new Error('UnpublishedSheet failed to render');
  return tree;
}

function textContent(tree: TestRenderer.ReactTestRenderer): string {
  return (
    tree.root
      .findAllByType(Text)
      .flatMap((node) => node.props.children)
      // The tab badge renders its count as a NUMBER child, so a string-only
      // filter here would silently drop the very thing one case asserts.
      .filter(
        (child): child is string | number => typeof child === 'string' || typeof child === 'number',
      )
      .map(String)
      .join(' | ')
  );
}

function press(tree: TestRenderer.ReactTestRenderer, label: string) {
  const button = tree.root.find(
    (node) => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === label,
  );
  act(() => {
    button.props.onPress();
  });
}

function pressTab(tree: TestRenderer.ReactTestRenderer, label: string) {
  const tab = tree.root
    .findAll((node) => node.props.accessibilityRole === 'tab')
    .find((node) => node.findAllByType(Text).some((child) => child.props.children === label));
  if (!tab) throw new Error(`No tab labelled "${label}"`);
  act(() => {
    tab.props.onPress();
  });
}

describe('UnpublishedSheet', () => {
  beforeAll(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockScheduled.scheduledPosts = [];
    mockServerDrafts.serverDrafts = [];
  });

  it('announces saving, ignores repeated selection, and restores interaction after cancellation', async () => {
    let finish!: () => void;
    const promise = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const onLoadDraft = jest.fn(() => promise);
    const tree = renderSheet({ onLoadDraft });
    press(tree, 'draft-load');
    press(tree, 'draft-load');
    expect(onLoadDraft).toHaveBeenCalledTimes(1);
    expect(textContent(tree)).toContain('common.saving');
    expect(
      tree.root.findAll((node) => node.props.accessibilityRole === 'alert').length,
    ).toBeGreaterThan(0);
    await act(async () => {
      finish();
      await promise;
    });
    expect(textContent(tree)).not.toContain('common.saving');
    press(tree, 'draft-load');
    expect(onLoadDraft).toHaveBeenCalledTimes(2);
    await act(async () => {
      await promise;
    });
    act(() => tree.unmount());
  });

  it('can be closed and reopened while an earlier selection is pending', async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const first = jest.fn(() => pending);
    const oldTree = renderSheet({ onLoadDraft: first });
    press(oldTree, 'draft-load');
    act(() => oldTree.unmount());
    const second = jest.fn();
    const newTree = renderSheet({ onLoadDraft: second });
    press(newTree, 'draft-load');
    expect(second).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish();
      await pending;
    });
    act(() => newTree.unmount());
  });

  it('reports an unexpected selection failure and restores interaction', async () => {
    const onLoadDraft = jest.fn(async () => {
      throw new Error('unexpected');
    });
    const tree = renderSheet({ onLoadDraft });
    press(tree, 'draft-load');
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockToast).toHaveBeenCalledWith("We couldn't load the drafts saved on this device", {
      type: 'error',
    });
    expect(textContent(tree)).not.toContain('common.saving');
    act(() => tree.unmount());
  });

  it('offers a Scheduled tab beside Drafts, opening on Drafts', () => {
    const tree = renderSheet();
    const rendered = textContent(tree);

    expect(rendered).toContain('compose.drafts');
    expect(rendered).toContain('Scheduled');
    expect(rendered).toContain('DRAFTS PANEL');
    expect(rendered).not.toContain('SCHEDULED PANEL');

    act(() => tree.unmount());
  });

  it('swaps to the scheduled queue when that tab is picked', () => {
    const tree = renderSheet();

    pressTab(tree, 'Scheduled');

    const rendered = textContent(tree);
    expect(rendered).toContain('SCHEDULED PANEL');
    expect(rendered).not.toContain('DRAFTS PANEL');

    act(() => tree.unmount());
  });

  it('opens the preview for the tapped post, and comes back to the list', () => {
    mockScheduled.scheduledPosts = [{ id: 'post-soon' }];
    const tree = renderSheet();

    pressTab(tree, 'Scheduled');
    press(tree, 'row');
    expect(textContent(tree)).toContain('PREVIEW post-soon');
    // The list is REPLACED, not stacked behind a second sheet.
    expect(textContent(tree)).not.toContain('SCHEDULED PANEL');

    press(tree, 'back');
    expect(textContent(tree)).toContain('SCHEDULED PANEL');

    act(() => tree.unmount());
  });

  it('takes the preview down when the previewed post leaves the queue', () => {
    mockScheduled.scheduledPosts = [{ id: 'post-soon' }];
    const tree = renderSheet();

    pressTab(tree, 'Scheduled');
    press(tree, 'row');
    expect(textContent(tree)).toContain('PREVIEW post-soon');

    // A cancel (or a refetch that no longer has it) drops the post. Holding the
    // preview by VALUE would keep rendering a post the server no longer has.
    mockScheduled.scheduledPosts = [];
    act(() => {
      tree.update(
        <UnpublishedSheet onClose={() => {}} onLoadDraft={() => {}} currentDraftId={null} />,
      );
    });

    expect(textContent(tree)).not.toContain('PREVIEW post-soon');
    expect(textContent(tree)).toContain('SCHEDULED PANEL');

    act(() => tree.unmount());
  });

  it("opens the composer on the post's OWN edit route, and closes the sheet", () => {
    mockScheduled.scheduledPosts = [{ id: 'post-soon' }];
    const onClose = jest.fn();
    const tree = renderSheet({ onClose });

    pressTab(tree, 'Scheduled');
    press(tree, 'edit-row');

    // `/compose?editPostId=` — the composer's SERVER-post edit route, which
    // loads through `edit-source` and saves through `PUT /posts/:id`. Routing it
    // at the local-draft loader instead would create a second post and strand
    // the scheduled one.
    expect(mockRouterPush).toHaveBeenCalledWith('/compose?editPostId=post-soon');
    expect(onClose).toHaveBeenCalledTimes(1);

    act(() => tree.unmount());
  });

  it('edits from inside the preview too, on the same route', () => {
    mockScheduled.scheduledPosts = [{ id: 'post-soon' }];
    const tree = renderSheet();

    pressTab(tree, 'Scheduled');
    press(tree, 'row');
    press(tree, 'edit-preview');

    expect(mockRouterPush).toHaveBeenCalledWith('/compose?editPostId=post-soon');

    act(() => tree.unmount());
  });

  it('badges the tab with how many posts are waiting', () => {
    mockScheduled.scheduledPosts = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    const tree = renderSheet();

    expect(textContent(tree)).toContain('3');

    act(() => tree.unmount());
  });

  it('previews a DRAFT from the drafts tab, and comes back to the list', () => {
    const tree = renderSheet();

    press(tree, 'draft-row');
    expect(textContent(tree)).toContain('DRAFT PREVIEW draft-1');
    // Replaced, not stacked — the same shape the scheduled preview uses.
    expect(textContent(tree)).not.toContain('DRAFTS PANEL');

    press(tree, 'draft-back');
    expect(textContent(tree)).toContain('DRAFTS PANEL');

    act(() => tree.unmount());
  });

  it('loads the previewed draft into the composer, leaving the preview first', () => {
    const onLoadDraft = jest.fn();
    const tree = renderSheet({ onLoadDraft });

    press(tree, 'draft-row');
    press(tree, 'draft-edit');

    expect(onLoadDraft).toHaveBeenCalledTimes(1);
    expect(onLoadDraft.mock.calls[0][0].id).toBe('draft-1');
    // Leaving the preview matters: the composer is behind this sheet, so staying
    // would leave the user looking at a preview of what they are now editing.
    expect(textContent(tree)).not.toContain('DRAFT PREVIEW');

    act(() => tree.unmount());
  });

  it('previews a server draft in place of the list, and comes back to it', () => {
    mockServerDrafts.serverDrafts = [{ id: 'server-draft-1' }];
    const tree = renderSheet();

    press(tree, 'server-draft-row');
    expect(textContent(tree)).toContain('SERVER DRAFT PREVIEW server-draft-1');
    expect(textContent(tree)).not.toContain('DRAFTS PANEL');

    press(tree, 'server-draft-back');
    expect(textContent(tree)).toContain('DRAFTS PANEL');

    act(() => tree.unmount());
  });

  it('takes the preview down when the draft leaves the account (published or deleted)', () => {
    mockServerDrafts.serverDrafts = [{ id: 'server-draft-1' }];
    const tree = renderSheet();

    press(tree, 'server-draft-row');
    mockServerDrafts.serverDrafts = [];
    act(() => {
      tree.update(
        <UnpublishedSheet onClose={() => {}} onLoadDraft={() => {}} currentDraftId={null} />,
      );
    });

    expect(textContent(tree)).not.toContain('SERVER DRAFT PREVIEW');
    expect(textContent(tree)).toContain('DRAFTS PANEL');

    act(() => tree.unmount());
  });

  it("edits a server draft on the composer's server-post edit route, from the row and the preview", () => {
    mockServerDrafts.serverDrafts = [{ id: 'server-draft-1' }];
    const onClose = jest.fn();
    const tree = renderSheet({ onClose });

    // A server draft is a server post: loading it into the LOCAL draft loader
    // would publish a second post and leave the draft behind.
    press(tree, 'server-draft-edit');
    expect(mockRouterPush).toHaveBeenLastCalledWith('/compose?editPostId=server-draft-1');
    expect(onClose).toHaveBeenCalledTimes(1);

    press(tree, 'server-draft-row');
    press(tree, 'server-draft-preview-edit');
    expect(mockRouterPush).toHaveBeenCalledTimes(2);
    expect(mockRouterPush).toHaveBeenLastCalledWith('/compose?editPostId=server-draft-1');

    act(() => tree.unmount());
  });
});
