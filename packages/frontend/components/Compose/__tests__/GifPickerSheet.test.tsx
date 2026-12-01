import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { FlatList, Text, TextInput } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import GifPickerSheet from '../GifPickerSheet';

const mockGet = jest.fn();
jest.mock('@/utils/api', () => ({
  authenticatedClient: { get: (...args: unknown[]) => mockGet(...args) },
  api: { get: (...args: unknown[]) => mockGet(...args), post: jest.fn() },
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ user: { id: 'viewer' }, canUsePrivateApi: true }),
}));
const mockTranslate = (key: string) => key;
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: mockTranslate }) }));
jest.mock('@oxy.so/bloom/theme', () => ({
  // The rest of the module stays: the language reads its paint (`readThemePaint`) from it.
  ...jest.requireActual('@oxy.so/bloom/theme'),
  useTheme: () => ({ colors: {} }),
}));
jest.mock('@oxy.so/bloom/search', () => ({
  Search: (props: object) => {
    const { TextInput } = require('react-native');
    return <TextInput {...props} />;
  },
}));
jest.mock('@oxy.so/bloom/button', () => ({
  Button: (props: object) => {
    const { Text } = require('react-native');
    return <Text {...props} />;
  },
}));
jest.mock('@oxy.so/bloom/page-header', () => ({ PageHeader: () => null }));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: jest.fn() }));
jest.mock('@oxy.so/bloom/loading', () => ({ Loading: () => null }));
jest.mock('@/components/loading/ContentSkeleton.bloom', () => {
  // `MediaGridSkeleton`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ MediaGridSkeleton: () => null }))() as Record<string, unknown>;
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
  return { ...mod, MediaGridSkeleton: asView(mod.MediaGridSkeleton) };
});
jest.mock('@/components/common/VideoPlayer', () => () => null);

const result = (id: string) => ({ data: { gifs: [{ id, slug: id, previewUrl: '' }] } });
let tree: TestRenderer.ReactTestRenderer;
let client: QueryClient;
async function settle() {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(1);
  });
}
async function search(query: string) {
  act(() => tree.root.findByType(TextInput).props.onChangeText(query));
  await act(async () => {
    await jest.advanceTimersByTimeAsync(500);
  });
  await settle();
}
function ids() {
  return tree.root.findByType(FlatList).props.data.map((item: { id: string }) => item.id);
}
beforeEach(async () => {
  jest.useFakeTimers();
  mockGet.mockReset().mockResolvedValue(result('trending'));
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    tree = TestRenderer.create(
      <QueryClientProvider client={client}>
        <GifPickerSheet onClose={() => {}} onSelectGif={async () => {}} />
      </QueryClientProvider>,
    );
  });
  await settle();
});
afterEach(() => {
  act(() => tree.unmount());
  client.clear();
  jest.useRealTimers();
});

it('requests trending once on mount and reuses it when clearing a search', async () => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(600);
  });
  expect(mockGet).toHaveBeenCalledTimes(1);
  mockGet.mockResolvedValue(result('frog'));
  await search('frog');
  expect(ids()).toEqual(['frog']);
  await search('');
  expect(ids()).toEqual(['trending']);
  expect(mockGet).toHaveBeenCalledTimes(2);
});
it('shows loading immediately and never replaces a newer search with a late response', async () => {
  let resolveFrog: (value: ReturnType<typeof result>) => void = () => {
    throw new Error('not requested');
  };
  mockGet.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        resolveFrog = resolve;
      }),
  );
  await search('frog');
  expect(tree.root.findAllByType(FlatList)).toHaveLength(0);
  expect(
    tree.root.findAllByType(Text).some((node) => node.props.children === 'compose.gif.loading'),
  ).toBe(true);
  mockGet.mockResolvedValue(result('rocket'));
  await search('rocket');
  expect(ids()).toEqual(['rocket']);
  await act(async () => {
    resolveFrog(result('frog'));
  });
  await settle();
  expect(ids()).toEqual(['rocket']);
});
it('shows a failed search with a retry action instead of stale trending results', async () => {
  mockGet.mockRejectedValueOnce(new Error('offline'));
  await search('frog');
  expect(tree.root.findAllByType(FlatList)).toHaveLength(0);
  expect(
    tree.root.findAllByType(Text).some((node) => node.props.children === 'compose.gif.loadFailed'),
  ).toBe(true);
  mockGet.mockResolvedValue(result('frog'));
  const retry = tree.root.find((node) => node.props.action?.label === 'common.retry');
  await act(async () => {
    retry.props.action.onPress();
  });
  await settle();
  expect(ids()).toEqual(['frog']);
});
