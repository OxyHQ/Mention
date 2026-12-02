import { Profiler } from 'react';
import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import { TrendsWidget } from '../TrendsWidget';
import { useTrendsStore } from '@/stores/trendsStore';
import { api } from '@/utils/api';

const mockNavigateToTrend = jest.fn();
const mockPush = jest.fn();

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { removeItem: () => Promise.resolve() },
}));
jest.mock('@/utils/api', () => ({ api: { get: jest.fn() } }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@oxy.so/bloom/theme', () => ({
  ...jest.requireActual('@oxy.so/bloom/theme'),
  ...require('@/test-support/bloomTokenStyles'),
  useTheme: () => ({ colors: { textSecondary: '#777' } }),
}));
jest.mock('@oxy.so/bloom/skeleton', () => ({
  ...jest.requireActual('@oxy.so/bloom/skeleton'),
  Box: 'skeleton-box',
}));
jest.mock('@oxy.so/bloom/typography', () => ({
  ...jest.requireActual('@oxy.so/bloom/typography'),
  Text: 'text',
}));
jest.mock('@oxy.so/bloom/button', () => ({
  ...jest.requireActual('@oxy.so/bloom/button'),
  Button: 'button',
}));
jest.mock('@/lib/navigation/router', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('@/hooks/useTrendNavigation', () => ({
  useTrendNavigation: () => ({ navigateToTrend: mockNavigateToTrend }),
}));
jest.mock('@/hooks/useTrendItemMenu', () => ({ useTrendItemMenu: () => jest.fn() }));
jest.mock('../BaseWidget.bloom', () => {
  // `BaseWidget`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ BaseWidget: 'widget' }))() as Record<string, unknown>;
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
  return { ...mod, BaseWidget: asView(mod.BaseWidget) };
});
jest.mock('@/components/trending/TrendItemRow', () => ({
  TrendItemRow: 'trend-row',
  TrendItemRowSkeleton: 'trend-skeleton',
}));

const trendResponse = (summary: string) => ({
  data: { trending: [{ name: 'fixture', type: 'hashtag', score: 1, volume: 2 }], summary },
});
const emptyTrendResponse = () => ({ data: { trending: [], summary: '' } });
let renderer: ReactTestRenderer | undefined;
let commits: number;

beforeEach(() => {
  useTrendsStore.getState().resetViewerState();
  jest.mocked(api.get).mockReset();
  mockNavigateToTrend.mockReset();
  mockPush.mockReset();
  commits = 0;
});

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  useTrendsStore.getState().resetViewerState();
  jest.useRealTimers();
});

function screen() {
  if (!renderer) throw new Error('TrendsWidget is not mounted');
  return renderer;
}

function mount() {
  act(() => {
    renderer = TestRenderer.create(
      <Profiler id="trends" onRender={() => commits++}>
        <TrendsWidget />
      </Profiler>,
    );
  });
}

it('retains loading, changes and hidden trends while skipping an unchanged refresh', async () => {
  let resolveInitial!: (value: ReturnType<typeof trendResponse>) => void;
  jest.mocked(api.get).mockReturnValueOnce(
    new Promise((resolve) => {
      resolveInitial = resolve;
    }),
  );
  const start = useTrendsStore.getState().startPolling;
  const stop = useTrendsStore.getState().stopPolling;
  mount();
  expect(screen().root.findAll((node) => String(node.type) === 'trend-skeleton').length).toBe(5);
  await act(async () => {
    resolveInitial(trendResponse('Initial summary'));
    await Promise.resolve();
  });
  expect(JSON.stringify(screen().toJSON())).toContain('Initial summary');
  expect(
    screen()
      .root.findAll((node) => String(node.type) === 'trend-row')
      .map((row) => row.props.trend.text),
  ).toEqual(['fixture']);
  const row = screen().root.find((node) => String(node.type) === 'trend-row');
  expect(row.props.showAvatars).toBe(false);
  act(() => row.props.onPress(row.props.trend));
  expect(mockNavigateToTrend).toHaveBeenCalledWith(row.props.trend, 'widget', 1);
  act(() => screen().root.findByType('button').props.onPress());
  expect(mockPush).toHaveBeenCalledWith('/explore/trending');

  let resolveRefresh!: (value: ReturnType<typeof trendResponse>) => void;
  jest.mocked(api.get).mockReturnValueOnce(
    new Promise((resolve) => {
      resolveRefresh = resolve;
    }),
  );
  const before = commits;
  let refresh!: Promise<void>;
  act(() => {
    refresh = useTrendsStore.getState().fetchTrends();
  });
  expect(useTrendsStore.getState().isLoading).toBe(true);
  expect(commits).toBe(before);
  await act(async () => {
    resolveRefresh(trendResponse('Initial summary'));
    await refresh;
  });
  expect(commits).toBe(before);
  expect(useTrendsStore.getState().startPolling).toBe(start);
  expect(useTrendsStore.getState().stopPolling).toBe(stop);

  jest.mocked(api.get).mockResolvedValueOnce(trendResponse('Updated summary'));
  await act(async () => {
    await useTrendsStore.getState().fetchTrends();
  });
  expect(JSON.stringify(screen().toJSON())).toContain('Updated summary');
  expect(api.get).toHaveBeenCalledTimes(3);
  act(() => useTrendsStore.getState().hideTrend('hashtag:fixture'));
  expect(screen().toJSON()).toBeNull();
});

it.each(['search', 'widget'] as const)(
  'shows actor avatars in the inline list on %s',
  async (surface) => {
    jest.mocked(api.get).mockResolvedValueOnce(trendResponse('Inline trends'));
    await act(async () => {
      renderer = TestRenderer.create(<TrendsWidget variant="inline" surface={surface} />);
    });
    const row = screen().root.find((node) => String(node.type) === 'trend-row');
    expect(row.props.showAvatars).toBe(true);
    expect(row.props.ordinal).toBe(1);
    act(() => row.props.onPress(row.props.trend));
    expect(mockNavigateToTrend).toHaveBeenCalledWith(row.props.trend, surface, 1);
  },
);

it('renders nothing after a successful fetch with no visible trends', async () => {
  jest.mocked(api.get).mockResolvedValueOnce(emptyTrendResponse());
  mount();
  await act(async () => {
    await Promise.resolve();
  });
  expect(screen().toJSON()).toBeNull();
});

it('settles an initial error and retains visible trends on a later error', async () => {
  jest.mocked(api.get).mockRejectedValueOnce(new Error('offline'));
  mount();
  await act(async () => {
    await Promise.resolve();
  });
  expect(useTrendsStore.getState().error).toBe('offline');
  expect(screen().toJSON()).toBeNull();
  jest.mocked(api.get).mockResolvedValueOnce(trendResponse('Recovered'));
  await act(async () => {
    await useTrendsStore.getState().fetchTrends();
  });
  expect(JSON.stringify(screen().toJSON())).toContain('Recovered');
  jest.mocked(api.get).mockRejectedValueOnce(new Error('offline again'));
  await act(async () => {
    await useTrendsStore.getState().fetchTrends();
  });
  expect(JSON.stringify(screen().toJSON())).toContain('Recovered');
});

it('keeps the shared poll alive for a second surface when the widget unmounts', async () => {
  jest.useFakeTimers();
  jest.mocked(api.get).mockResolvedValue(trendResponse('Polling'));
  mount();
  await act(async () => {
    await Promise.resolve();
  });
  expect(api.get).toHaveBeenCalledTimes(1);
  const pageSubscription = useTrendsStore.getState().startPolling();
  expect(api.get).toHaveBeenCalledTimes(1);
  act(() => {
    screen().unmount();
    renderer = undefined;
  });
  await act(async () => {
    jest.advanceTimersByTime(300_000);
    await Promise.resolve();
  });
  expect(api.get).toHaveBeenCalledTimes(2);
  useTrendsStore.getState().stopPolling(pageSubscription);
  await act(async () => {
    jest.advanceTimersByTime(300_000);
    await Promise.resolve();
  });
  expect(api.get).toHaveBeenCalledTimes(2);
});
