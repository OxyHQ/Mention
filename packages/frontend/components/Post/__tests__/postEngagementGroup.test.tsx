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
