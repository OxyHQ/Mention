import TestRenderer, { act } from 'react-test-renderer';
import { Text } from 'react-native';
import { PostPodcastAttachment } from '../PostPodcastAttachment.bloom';
import { syraPodcastCards } from '@/lib/references/syraPodcastCards';
import { toElement } from '@oxy.so/bloom-language/core';

const mockLoad = jest.fn();
let mockVisible = true;
jest.mock('@/lib/references/syraPodcastCards', () => {
  const { VisibleReferenceStore } = jest.requireActual('@/lib/references/VisibleReferenceStore');
  return {
    syraPodcastCards: new VisibleReferenceStore(
      (ids: readonly string[], options: { signal: AbortSignal }) => mockLoad(ids, options),
    ),
  };
});
jest.mock('@oxy.so/bloom/video-playback', () => ({
  useViewableVisible: () => mockVisible,
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options: { defaultValue: string }) => options.defaultValue,
  }),
}));
jest.mock('../PodcastCard.bloom', () => {
  // `PodcastCard`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    // The save button is drawn as a child, so the test sees the node the card was given.
    PodcastCard: ({ saveButton, ...props }: { saveButton?: unknown }) =>
      require('react').createElement('PodcastCard', props, saveButton),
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
jest.mock('../PodcastSaveButton.bloom', () => {
  // `PodcastSaveButton`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    PodcastSaveButton: () => require('react').createElement('PodcastSaveButtonMock'),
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
  return { ...mod, PodcastSaveButton: asView(mod.PodcastSaveButton) };
});
const legacy = {
  syraPodcastId: 'show',
  title: 'Old copied title',
  artworkUrl: 'https://secret.invalid/old',
  showUrl: 'https://evil.invalid',
  episode: { title: 'Old episode', videoUrl: 'https://secret.invalid/video' },
};
const current = { id: 'show', title: 'Current title', showUrl: 'https://syra.fm/podcasts/show' };
let renderer: TestRenderer.ReactTestRenderer;
const screen = () => JSON.stringify(renderer.toJSON());
const box = () => renderer.root.findByProps({ testID: 'syra-podcast-card' }).props.style;
beforeEach(() => {
  jest.useFakeTimers();
  mockLoad.mockReset();
  mockVisible = true;
});
afterEach(() => {
  act(() => renderer?.unmount());
  jest.useRealTimers();
});
it('keeps feed usable during outage without ever rendering cached metadata, preserving dimensions', async () => {
  mockLoad.mockReturnValue(new Promise(() => {}));
  act(() => {
    renderer = TestRenderer.create(
      <>
        <Text>Feed ready</Text>
        {toElement(PostPodcastAttachment({ podcast: legacy, width: '100%' }))}
      </>,
    );
  });
  expect(screen()).toContain('Feed ready');
  expect(screen()).not.toContain('Old copied');
  expect(screen()).not.toContain('secret.invalid');
  expect(box()).toEqual({ width: '100%', height: 200 });
  await act(async () => {
    await jest.advanceTimersByTimeAsync(8016);
  });
  expect(screen()).toContain('unavailable');
  expect(screen()).not.toContain('Old copied');
  expect(box()).toEqual({ width: '100%', height: 200 });
});
it('renders current facts, then forgets them immediately on withdrawal and never falls back', async () => {
  mockLoad
    .mockResolvedValueOnce({ items: [current], unavailableIds: [] })
    .mockResolvedValueOnce({ items: [], unavailableIds: ['show'] });
  act(() => {
    renderer = TestRenderer.create(
      toElement(PostPodcastAttachment({ podcast: legacy, width: 340 })),
    );
  });
  await act(async () => {
    await jest.advanceTimersByTimeAsync(16);
  });
  expect(screen()).toContain('Current title');
  expect(screen()).toContain('PodcastSaveButtonMock');
  expect(screen()).not.toContain('Old copied');
  act(() => syraPodcastCards.refresh());
  expect(screen()).not.toContain('Current title');
  await act(async () => {
    await jest.advanceTimersByTimeAsync(16);
  });
  expect(screen()).toContain('unavailable');
  expect(screen()).not.toContain('Old copied');
});
it('deduplicates visible cards and defers hidden cards', async () => {
  mockVisible = false;
  mockLoad.mockResolvedValue({ items: [current], unavailableIds: [] });
  const cards = (
    <>
      {toElement(PostPodcastAttachment({ podcast: legacy, width: 340 }))}
      {toElement(PostPodcastAttachment({ podcast: legacy, width: 340 }))}
    </>
  );
  act(() => {
    renderer = TestRenderer.create(cards);
  });
  await act(async () => {
    await jest.advanceTimersByTimeAsync(16);
  });
  expect(mockLoad).not.toHaveBeenCalled();
  mockVisible = true;
  act(() => {
    renderer.update(
      <>
        {toElement(PostPodcastAttachment({ podcast: legacy, width: 341 }))}
        {toElement(PostPodcastAttachment({ podcast: legacy, width: 341 }))}
      </>,
    );
  });
  await act(async () => {
    await jest.advanceTimersByTimeAsync(16);
  });
  expect(mockLoad).toHaveBeenCalledTimes(1);
  expect(mockLoad.mock.calls[0][0]).toEqual(['show']);
});
