/**
 * The #2351 smoke screen resolves `@/components/NotificationsList` to the native fork (Jest
 * resolves platforms as Metro does, `ios` then `native`), draws its rows, and counts a refresh
 * and an end-reached. The list itself is a stand-in here: it draws the first rows it is given
 * and keeps the props, so the test can call the list's own refresh and end-reached handlers.
 * The device draws the real FlashList.
 */
import TestRenderer, { act } from 'react-test-renderer';

const mockListProps: Record<string, unknown>[] = [];

jest.mock('@oxy.so/bloom/list', () => {
  const react = jest.requireActual('react');
  const { View } = jest.requireActual('react-native');
  return {
    VirtualList: (props: {
      data: { key: string }[];
      renderItem: (info: { item: unknown }) => unknown;
    }) => {
      mockListProps.push(props as unknown as Record<string, unknown>);
      return react.createElement(
        View,
        null,
        props.data
          .slice(0, 12)
          .map((item) => react.createElement(View, { key: item.key }, props.renderItem({ item }))),
      );
    },
  };
});

function textOf(node: unknown): string[] {
  if (node == null || typeof node === 'boolean') return [];
  if (typeof node === 'string' || typeof node === 'number') return [String(node)];
  if (Array.isArray(node)) return node.flatMap(textOf);
  return textOf((node as { children?: unknown[] | null }).children ?? []);
}

it('resolves the native fork, draws rows, and counts a refresh and an end-reached', async () => {
  const { N2351SmokeEntry } = require('../N2351SmokeEntry') as typeof import('../N2351SmokeEntry');
  const { SafeAreaProvider } = require('react-native-safe-area-context');
  const { BloomThemeProvider } = require('@oxy.so/bloom/theme');
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(
      <SafeAreaProvider
        initialMetrics={{
          frame: { x: 0, y: 0, width: 400, height: 900 },
          insets: { top: 0, left: 0, right: 0, bottom: 0 },
        }}
      >
        <BloomThemeProvider>
          <N2351SmokeEntry />
        </BloomThemeProvider>
      </SafeAreaProvider>,
    );
  });
  const texts = () => textOf(renderer.toJSON()).join('\n');
  expect(texts()).toMatch(/smoke:NotificationsList native/);
  expect(texts()).not.toMatch(/smoke:FAIL/);
  expect(texts()).toMatch(/n2351 section 0/);
  expect(texts()).toMatch(/n2351 row 1 \(follow\)/);
  expect(texts()).toMatch(/n2351 rows drawn: 12 /);

  const props = mockListProps.at(-1) as { onRefresh: () => void; onEndReached: () => void };
  await act(async () => {
    props.onRefresh();
    (mockListProps.at(-1) as { onEndReached: () => void }).onEndReached();
  });
  expect(texts()).toMatch(/refreshes: 1/);
  expect(texts()).toMatch(/end reached: 1/);
  expect(texts()).toMatch(/smoke:done 1\/1/);
  await act(async () => renderer.unmount());
});
