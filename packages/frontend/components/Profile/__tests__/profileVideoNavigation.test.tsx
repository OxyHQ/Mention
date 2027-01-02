import type { ReactElement } from 'react';
import { Text, TouchableOpacity } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { ResumeBar } from '@/components/videos/ResumeBar';
import VideosGrid from '../VideosGrid';
import MediaGrid from '../MediaGrid';

const mockPush = jest.fn();
const mockFeed = jest.fn();
const mockUser = { id: 'me' };
let mockPrivate = false;
const mockPlay = jest.fn();
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ user: mockUser, canUsePrivateApi: mockPrivate }),
}));
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'Button' }));
jest.mock('@oxy.so/bloom/theme', () => ({ useTheme: () => ({ colors: {} }) }));
jest.mock('@/lib/navigation/router', () => ({
  Link: 'Link',
  useRouter: () => ({ push: mockPush }),
}));
jest.mock('@/components/common/EmptyState', () => ({ EmptyState: 'EmptyState' }));
jest.mock('@/components/common/VideoPosterCell', () => 'VideoPosterCell');
jest.mock('../LiveVideoPosterCell', () => 'VideoPosterCell');
jest.mock('@/components/loading/ContentSkeleton', () => ({ MediaGridSkeleton: 'Skeleton' }));
jest.mock('@/components/videos/videoMetadata', () => ({
  videoPublicationDate: () => ({ relative: 'now' }),
  videoViewCount: () => '3 views',
}));
jest.mock('@/utils/mediaUrls', () => ({ videoPosterUrl: (id: string) => id }));
jest.mock('@/hooks/useImageTransition', () => ({ useImageTransition: () => 0 }));
jest.mock('@/stores/postsStore', () => ({ useViewCountSelector: () => undefined }));
jest.mock('expo-image', () => ({ Image: 'Image' }));
jest.mock('../useProfileMediaFeed', () => ({
  useProfileMediaFeed: (params: object) => mockFeed(params),
}));
jest.mock('../ProfileGridList', () => ({
  ProfileGridList: ({
    data,
    renderCell,
    leadingComponent,
    emptyComponent,
  }: {
    data: unknown[];
    renderCell: (item: unknown, width: number) => ReactElement;
    leadingComponent: ReactElement;
    emptyComponent: ReactElement;
  }) => {
    const React = require('react');
    return React.createElement(
      'Grid',
      {},
      leadingComponent,
      data.length
        ? data.map((entry, index) =>
            React.createElement(React.Fragment, { key: index }, renderCell(entry, 170)),
          )
        : emptyComponent,
    );
  },
}));
const wide = {
  id: 'wide',
  type: 'video',
  width: 900,
  height: 600,
  posterUrl: 'wide.jpg',
  durationSec: 60,
};
const tall = { ...wide, id: 'clip', height: 1500 };
const image = { id: 'photo', type: 'image', url: 'cover.jpg' };
const post = {
  id: 'original',
  metadata: { createdAt: '2026-02-20' },
  engagement: { views: 3 },
  content: {
    media: [
      image,
      tall,
      wide,
      { ...wide, id: 'gif', gifLike: true },
      { ...wide, id: 'square', height: 900 },
    ],
  },
  viewerState: { resumeMediaIndex: 2, resumePosition: 4 },
};
let renderer: TestRenderer.ReactTestRenderer;
const links = () =>
  renderer.root.findAll(({ type }) => String(type) === 'Link').map(({ props }) => props.href);
const buttons = () => renderer.root.findAll(({ type }) => String(type) === 'Button');

beforeEach(() => {
  jest.clearAllMocks();
  mockFeed.mockReturnValue({
    items: [post],
    primaryFeed: {},
    restorationKey: 'author',
    loadMore: mockPlay,
  });
});
afterEach(() => {
  mockPrivate = false;
  act(() => renderer?.unmount());
});

it('updates the reader’s bar on a mounted profile without reloading or mixing the author’s history', async () => {
  mockPrivate = true;
  const client = new QueryClient();
  const reader = viewerQueryKeys.watchPosition('me', post.id);
  const author = viewerQueryKeys.watchPosition('other', post.id);
  client.setQueryData(author, { mediaIndex: 4, position: 56 });
  const positions = () => renderer.root.findAllByType(ResumeBar).map(({ props }) => props.position);
  const view = () => (
    <QueryClientProvider client={client}>
      <VideosGrid tab="watch" userId="other" />
    </QueryClientProvider>
  );
  act(() => {
    renderer = TestRenderer.create(view());
  });
  expect(positions()).toEqual([4, undefined]);
  const update = async (value: { mediaIndex: number; position: number } | null) => {
    await act(async () => {
      client.setQueryData(reader, value);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  await update({ mediaIndex: 4, position: 24 });
  expect(positions()).toEqual([undefined, 24]);
  await update(null);
  expect(positions()).toEqual([undefined, undefined]);
  expect(client.getQueryData(author)).toEqual({ mediaIndex: 4, position: 56 });
  mockPrivate = false;
  act(() => renderer.update(view()));
  expect(positions()).toEqual([]);
  client.clear();
});

it('splits video links without renumbering after the photo, clips or GIFs and keeps upload on the owner’s tab', () => {
  act(() => {
    renderer = TestRenderer.create(<VideosGrid tab="watch" userId="other" />);
  });
  expect(mockFeed).toHaveBeenCalledWith(
    expect.objectContaining({ userId: 'other', filter: 'videos' }),
  );
  expect(links()).toEqual([
    { pathname: '/watch/[id]/[mediaIndex]', params: { id: 'original', mediaIndex: '2' } },
    { pathname: '/watch/[id]/[mediaIndex]', params: { id: 'original', mediaIndex: '4' } },
  ]);
  expect(buttons()).toHaveLength(0);
  act(() => renderer.update(<VideosGrid tab="clips" userId="me" isOwnProfile />));
  expect(links()).toEqual([
    { pathname: '/clips', params: { postId: 'original', mediaIndex: '1' } },
  ]);
  expect(buttons()).toHaveLength(1);
  act(() => buttons()[0].props.onPress());
  expect(mockPush).toHaveBeenCalledWith('/video-upload');
});

it('uses the original post and its attachment index when tapping videos of a repost in Media', () => {
  mockFeed.mockReturnValue({
    items: [{ id: 'outer', quotedPost: post, content: {} }],
    primaryFeed: {},
    restorationKey: 'media',
  });
  act(() => {
    renderer = TestRenderer.create(<MediaGrid userId="profile" />);
  });
  const cells = renderer.root.findAllByType(TouchableOpacity);
  act(() => {
    for (const cell of cells) cell.props.onPress();
  });
  expect(mockPush.mock.calls.map(([href]) => href)).toEqual([
    '/p/outer',
    { pathname: '/clips', params: { postId: 'original', mediaIndex: '1' } },
    { pathname: '/watch/[id]/[mediaIndex]', params: { id: 'original', mediaIndex: '2' } },
    '/p/outer',
    { pathname: '/watch/[id]/[mediaIndex]', params: { id: 'original', mediaIndex: '4' } },
  ]);
});

it('still offers the next page when every result in the current one was a clip', () => {
  mockFeed.mockReturnValue({
    items: [{ ...post, content: { media: [tall] } }],
    primaryFeed: { hasMore: true, nextCursor: 'more' },
    loadMore: mockPlay,
  });
  act(() => {
    renderer = TestRenderer.create(<VideosGrid tab="watch" userId="other" />);
  });
  expect(links()).toHaveLength(0);
  act(() => buttons()[0].props.onPress());
  expect(mockPlay).toHaveBeenCalledTimes(1);
});

describe('the amount of a boosted post', () => {
  const funded = (amount: number) => ({
    paidPromotion: { adId: 'boost', isDonation: false },
    promotionBalance: { currency: 'EUR', amount },
  });
  const amounts = () =>
    renderer.root
      .findAll(({ type, props }) => String(type) === 'View' && props.testID === 'boost-amount')
      .map((chip) => chip.findByType(Text).props.children);
  const media = (...items: object[]) => {
    mockFeed.mockReturnValue({ items, primaryFeed: {}, restorationKey: 'media' });
    act(() => {
      renderer = TestRenderer.create(<MediaGrid userId="profile" />);
    });
  };

  it('is on each of its media cells, photo and video, and on no other', () => {
    const one = { ...post, content: { media: [image, wide] } };
    // A balance alone only offers the button: nobody has paid for that post.
    media({ ...one, ...funded(12.5) }, { ...one, promotionBalance: funded(3).promotionBalance });
    expect(amounts()).toEqual(['€12.50', '€12.50']);
  });

  it('follows the boosted post: the one on the profile, else the original it shows', () => {
    const original = { ...post, content: { media: [image] }, ...funded(4) };
    media(
      { id: 'outer', quotedPost: original, content: {} },
      { id: 'boosted', quotedPost: original, content: {}, ...funded(9) },
    );
    expect(amounts()).toEqual(['€4.00', '€9.00']);
  });

  it('is on the Videos tab, and in what the card reads aloud', () => {
    mockFeed.mockReturnValue({
      items: [{ ...post, content: { title: 'Film', media: [wide] }, ...funded(0.004) }],
      primaryFeed: {},
      restorationKey: 'videos',
    });
    act(() => {
      renderer = TestRenderer.create(<VideosGrid tab="watch" userId="other" />);
    });
    expect(amounts()).toEqual(['€0.01']);
    expect(
      renderer.root.findByProps({ testID: 'profile-video-card' }).props.accessibilityLabel,
    ).toBe('Film, promotion.received');
  });
});
