import TestRenderer, { act, type ReactTestRenderer } from 'react-test-renderer';
import type { FeedItem } from '@/db';
import MediaGrid from '../MediaGrid';

/**
 * The profile Media grid draws other people's photos and video frames as bare
 * tiles, so a warned post's media must not be requested at all: not its own, and
 * not the original it borrows through a boost or a quote.
 */
let mockItems: unknown[] = [];

jest.mock('../useProfileMediaFeed', () => ({
  useProfileMediaFeed: () => ({
    primaryFeed: { isLoading: false },
    postsFeed: undefined,
    items: mockItems,
    loadMore: jest.fn(),
    restorationKey: 'media',
  }),
}));
jest.mock('../ProfileGridList', () => {
  const { Fragment } = jest.requireActual<typeof import('react')>('react');
  return {
    ProfileGridList: ({
      data,
      renderCell,
    }: {
      data: { postId: string; mediaIndex: number }[];
      renderCell: (item: unknown, size: number) => React.ReactElement;
    }) =>
      data.map((item) => (
        <Fragment key={`${item.postId}:${item.mediaIndex}`}>{renderCell(item, 120)}</Fragment>
      )),
  };
});
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('@/lib/navigation/router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));
jest.mock('@oxy.so/bloom/theme', () => ({
  useTheme: () => ({ colors: { textSecondary: '#666' } }),
}));
jest.mock('@oxy.so/bloom/icons', () => ({
  RiStackLine: () => null,
  RiEyeOffLine: () => null,
  RiPlayFill: () => null,
  RiFilmLine: () => null,
}));
jest.mock('expo-blur', () => ({ BlurView: () => null }));
jest.mock('@oxy.so/bloom/styles', () => ({ tokens: { hitSlop: { md: 8 } } }));
jest.mock('@/hooks/useImageTransition', () => ({ useImageTransition: () => 0 }));
jest.mock('@/stores/postsStore', () => ({
  useViewCountSelector: () => undefined,
  useLiveViewCount: (_postId: string | undefined, fallback: number | null | undefined) => fallback,
}));
jest.mock('@/components/common/EmptyState.bloom', () => ({ EmptyState: () => null }));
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

const photo = (name: string) => ({
  id: name,
  type: 'image',
  url: `https://cdn/${name}.jpg`,
  thumbUrl: `https://cdn/${name}-thumb.jpg`,
});
const clip = (name: string) => ({
  id: name,
  type: 'video',
  url: `https://cdn/${name}.mp4`,
  thumbUrl: `https://cdn/${name}-poster.jpg`,
});
const post = (id: string, metadata: object, media: object[], extra: object = {}) =>
  ({
    id,
    metadata,
    content: { media },
    engagement: { views: 1 },
    ...extra,
  }) as unknown as FeedItem;

let tree: ReactTestRenderer;
function render(items: FeedItem[]) {
  mockItems = items;
  act(() => {
    tree = TestRenderer.create(<MediaGrid userId="author" />);
  });
  const requested = tree.root
    .findAll((node) => typeof node.type !== 'string' && Boolean(node.props.source?.uri))
    .map((node) => node.props.source.uri as string);
  const covered = tree.root.findAll(
    (node) => typeof node.type === 'string' && node.props.testID === 'sensitive-thumbnail',
  ).length;
  return { requested: [...new Set(requested)], covered };
}

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => act(() => tree.unmount()));

it('draws an ordinary post’s photo and video poster', () => {
  const { requested, covered } = render([post('p', {}, [photo('a'), clip('b')])]);
  expect(requested).toEqual(['https://cdn/a-thumb.jpg', 'https://cdn/b-poster.jpg']);
  expect(covered).toBe(0);
});

it.each([
  ['flagged sensitive', { isSensitive: true }],
  ['carrying only a content warning', { isSensitive: false, spoilerText: 'injury' }],
])('requests nothing of a post %s', (_label, metadata) => {
  const { requested, covered } = render([post('p', metadata, [photo('a'), clip('b')])]);
  expect(requested).toEqual([]);
  expect(covered).toBe(2);
});

const warnedOriginal = post('original', { isSensitive: true }, [photo('o'), clip('v')]);

it.each([
  ['a repost', { repost: { originalPost: warnedOriginal } }],
  ['a quote', { quotedPost: warnedOriginal }],
  ['the legacy original', { originalPost: warnedOriginal }],
])('requests nothing borrowed from a sensitive original through %s', (_label, extra) => {
  const { requested, covered } = render([post('outer', {}, [], extra)]);
  expect(requested).toEqual([]);
  expect(covered).toBe(2);
});

it('covers borrowed media when only the profile’s own post carries the warning', () => {
  const { requested, covered } = render([
    post('outer', { spoilerText: 'injury' }, [], {
      quotedPost: post('original', {}, [photo('o')]),
    }),
  ]);
  expect(requested).toEqual([]);
  expect(covered).toBe(1);
});
