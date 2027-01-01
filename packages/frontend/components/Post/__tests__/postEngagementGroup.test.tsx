import { View } from 'react-native';
import { postEngagementGroup } from '../postEngagementGroup';

jest.mock('@/components/loading/ContentSkeleton', () => ({ ListSkeleton: 'ListSkeleton' }));
jest.mock('../PostEngagementProvider', () => ({
  PostEngagementProvider: 'PostEngagementProvider',
}));

it('keeps a fading footer on the scrolling panel when grouping a feed with its replies', () => {
  const promo = <View />;
  const group = postEngagementGroup(
    {
      id: 'main',
      role: 'main',
      content: <View />,
      bottomBar: promo,
      bottomBarPlacement: 'overlay',
    },
    undefined,
    jest.fn(),
    jest.fn(),
    jest.fn(),
    'Replies',
    jest.fn(),
  );

  const [feed, inspector] = group.group?.panels ?? [];
  expect(inspector).toBeDefined();
  expect(feed.bottomBar).toBe(promo);
  expect(feed.bottomBarPlacement).toBe('overlay');
  for (const panel of [group, inspector]) {
    expect(panel.bottomBar).toBeUndefined();
    expect(panel.bottomBarPlacement).toBeUndefined();
  }
});

it.each([
  ['/clips', 'replies', true, 0.7],
  ['/clips', 'likes', true, undefined],
  ['/clips', 'insights', true, undefined],
  ['/', 'replies', false, undefined],
  ['/clips', 'replies', false, undefined],
] as const)('sets the sheet height for %s %s (video route %s)', (route, kind, video, ratio) => {
  const group = postEngagementGroup(
    { id: 'main', role: 'main', content: <View /> },
    { destination: { postId: 'one', route, kind, navigate: jest.fn() }, isOpen: true },
    jest.fn(),
    jest.fn(),
    jest.fn(),
    'Engagement',
    jest.fn(),
    false,
    video,
  );
  const inspector = group.group?.panels[1];
  expect(inspector?.floating?.maxHeightRatio).toBe(ratio);
  if (video) {
    expect(inspector?.floating?.below).toBe(990);
    expect(inspector?.span).toBe(350);
  }
});
