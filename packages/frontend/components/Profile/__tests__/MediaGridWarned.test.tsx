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
  ...jest.requireActual('@oxy.so/bloom/theme'),
  useTheme: () => ({ colors: { textSecondary: '#666' } }),
}));
jest.mock('@oxy.so/bloom/icons', () => ({
  ...jest.requireActual('@oxy.so/bloom/icons'),
  RiStackLine: () => null,
  RiEyeOffLine: () => null,
  RiPlayFill: () => null,
  RiFilmLine: () => null,
}));
jest.mock('expo-blur', () => ({
  ...jest.requireActual('expo-blur'), BlurView: () => null }));
jest.mock('@oxy.so/bloom/styles', () => ({
  ...jest.requireActual('@oxy.so/bloom/styles'), tokens: { ...jest.requireActual('@oxy.so/bloom/styles').tokens, hitSlop: { md: 8 } } }));
jest.mock('@/hooks/useImageTransition', () => ({ useImageTransition: () => 0 }));
jest.mock('@/stores/postsStore', () => ({ useViewCountSelector: () => undefined }));
jest.mock('@/components/common/EmptyState', () => ({ EmptyState: () => null }));
jest.mock('@/components/loading/ContentSkeleton', () => ({ MediaGridSkeleton: () => null }));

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
