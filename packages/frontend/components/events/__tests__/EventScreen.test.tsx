import type { ReactNode } from 'react';
import type { EventState } from '@oxy.so/mention-contracts';
import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { connectQueryClient } from '@oxy.so/bloom-data';
import { Switch } from 'react-native';
import { waitUntil } from '@/test-support/waitUntil';
import EventScreen from '../../../app/(app)/events/[id]';

let mockUser = 'attendee';
let mockEvent: EventState;
const mockRegister = jest.fn(async (_id: string, publicAttendance: boolean) => {
  mockEvent = { ...mockEvent, viewerAttendance: { public: publicAttendance } };
  return mockEvent;
});
const mockAttendees = jest.fn(
  async (_id: string, _full: boolean, _viewer: boolean, _cursor?: string) => ({
    items: [],
    nextCursor: null as string | null,
  }),
);
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ user: { id: mockUser }, signIn: jest.fn() }),
}));
// The route's `id` is its own prop, which the language reads from the URL (expo-router's params).
jest.mock('expo-router', () => ({
  ...jest.requireActual('expo-router'),
  useLocalSearchParams: () => ({ id: 'event-one' }),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options: { defaultValue: string }) => options.defaultValue,
  }),
}));
jest.mock('@oxy.so/bloom/button', () => {
  const React = require('react');
  return {
    Button: (props: { children: ReactNode; onPress(): void; disabled?: boolean }) =>
      React.createElement('button', props, props.children),
  };
});
jest.mock('@oxy.so/bloom/page-header', () => ({ PageHeader: () => null }));
jest.mock('@/components/Compose/EventEditor.bloom', () => {
  // `EventEditor`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ EventEditor: () => null }))() as Record<string, unknown>;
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
  return { ...mod, EventEditor: asView(mod.EventEditor) };
});
jest.mock('@/services/eventsService', () => ({
  eventsService: {
    get: async () => mockEvent,
    register: (...args: [string, boolean]) => mockRegister(...args),
    attendees: (...args: [string, boolean, boolean, string?]) => mockAttendees(...args),
  },
}));

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}
let disconnect: (() => void) | undefined;
afterEach(() => disconnect?.());
async function mount() {
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // The screen refetches through Bloom's query cache, which reads the app's client
  // (`lib/queryClient.ts` connects it); here that client is this test's.
  disconnect = connectQueryClient(cache);
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      <QueryClientProvider client={cache}>
        <EventScreen id="event-one" />
      </QueryClientProvider>,
    );
  });
  await settle();
  return { tree, cache };
}
function button(tree: TestRenderer.ReactTestRenderer, label: string) {
  return tree.root.findAll(
    (node) => (node.type as unknown) === 'button' && node.props.children === label,
  )[0];
}
beforeEach(() => {
  mockUser = 'attendee';
  mockRegister.mockClear();
  mockAttendees.mockReset();
  mockAttendees.mockResolvedValue({ items: [], nextCursor: null });
  mockEvent = {
    postId: 'event-one',
    name: 'Community meeting',
    date: new Date(Date.now() + 60000).toISOString(),
    capacity: 1,
    cancelled: false,
    revision: 0,
    attendingCount: 0,
    viewerAttendance: null,
    canManage: false,
  };
});
it('registers privately by default and refuses a full event in the UI', async () => {
  const { tree, cache } = await mount();
  expect(tree.root.findByType(Switch).props.value).toBe(false);
  await act(async () => {
    button(tree, 'Register').props.onPress();
  });
  await settle();
  expect(mockRegister).toHaveBeenCalledWith('event-one', false);
  act(() => tree.unmount());
  cache.clear();
  mockEvent = { ...mockEvent, viewerAttendance: null, attendingCount: 1 };
  const full = await mount();
  expect(button(full.tree, 'Register').props.disabled).toBe(true);
  act(() => full.tree.unmount());
  full.cache.clear();
});
it.each(['started', 'cancelled'])(
  'lets an attendee hide public attendance after the event is %s',
  async (state) => {
    mockEvent = {
      ...mockEvent,
      viewerAttendance: { public: true },
      date: new Date(Date.now() + (state === 'started' ? -60000 : 60000)).toISOString(),
      cancelled: state === 'cancelled',
    };
    const { tree, cache } = await mount();
    expect(button(tree, 'Register')).toBeUndefined();
    expect(button(tree, 'Save visibility choice').props.disabled).toBe(true);
    act(() => tree.root.findByType(Switch).props.onValueChange(false));
    expect(button(tree, 'Save visibility choice').props.disabled).toBe(false);
    await act(async () => button(tree, 'Save visibility choice').props.onPress());
    await settle();
    expect(mockRegister).toHaveBeenCalledWith('event-one', false);
    expect(tree.root.findAllByType(Switch)).toHaveLength(0);
    act(() => tree.unmount());
    cache.clear();
  },
);

it('clears unsaved public visibility when the signed-in account changes', async () => {
  const { tree, cache } = await mount();
  act(() => tree.root.findByType(Switch).props.onValueChange(true));
  expect(tree.root.findByType(Switch).props.value).toBe(true);
  mockUser = 'another-attendee';
  await act(async () => {
    tree.update(
      <QueryClientProvider client={cache}>
        <EventScreen id="event-one" />
      </QueryClientProvider>,
    );
  });
  await settle();
  expect(tree.root.findByType(Switch).props.value).toBe(false);
  await act(async () => button(tree, 'Register').props.onPress());
  await settle();
  expect(mockRegister).toHaveBeenCalledWith('event-one', false);
  act(() => tree.unmount());
  cache.clear();
});

it('stops loading the attendee roster when a cursor cycles', async () => {
  mockAttendees.mockImplementation(async (_id, _full, _viewer, cursor) => ({
    items: [],
    nextCursor: cursor === undefined ? 'first' : cursor === 'first' ? 'second' : 'first',
  }));
  const { tree, cache } = await mount();
  await act(async () => button(tree, 'View public attendees').props.onPress());
  await waitUntil(() => Boolean(button(tree, 'Load more')), 'first roster page');
  await act(async () => button(tree, 'Load more').props.onPress());
  await waitUntil(
    () =>
      mockAttendees.mock.calls.length === 2 &&
      Boolean(button(tree, 'Load more')) &&
      !button(tree, 'Load more').props.disabled,
    'second roster page',
  );
  await act(async () => button(tree, 'Load more').props.onPress());
  await waitUntil(
    () => mockAttendees.mock.calls.length === 3 && !button(tree, 'Load more'),
    'cyclic roster cursor ends pagination',
  );
  expect(mockAttendees.mock.calls.map((args) => args[3])).toEqual([undefined, 'first', 'second']);
  act(() => tree.unmount());
  cache.clear();
});

it('shows an error when the attendee roster cannot be loaded', async () => {
  mockAttendees.mockRejectedValue(new Error('Roster unavailable'));
  const { tree, cache } = await mount();
  await act(async () => button(tree, 'View public attendees').props.onPress());
  await waitUntil(
    () => JSON.stringify(tree.toJSON()).includes('Could not load attendees.'),
    'roster error',
  );
  expect(button(tree, 'Load more')).toBeUndefined();
  act(() => tree.unmount());
  cache.clear();
});
