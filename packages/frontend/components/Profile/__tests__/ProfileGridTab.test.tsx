import { Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import ProfileGridTab from '../ProfileGridTab';

const mockMedia = jest.fn((_props: object) => null);
const mockVideos = jest.fn((_props: object) => null);
jest.mock('../MediaGrid', () => (props: object) => mockMedia(props));
jest.mock('../VideosGrid', () => (props: object) => mockVideos(props));

it('keeps the same profile, privacy and scroll ownership when switching between the two grids', () => {
  const options = {
    userId: 'profile-id',
    isOwnProfile: true,
    isPrivate: true,
    ownsScroll: true,
    listHeaderComponent: <Text>Profile</Text>,
    listStickyHeaderComponent: <Text>Tabs</Text>,
    listContentHeaderComponent: <Text>Pinned</Text>,
    contentContainerStyle: { paddingTop: 12 },
  };
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<ProfileGridTab tab="media" {...options} />);
  });
  expect(mockMedia).toHaveBeenCalledWith(options);
  expect(mockVideos).not.toHaveBeenCalled();
  act(() => renderer.update(<ProfileGridTab tab="watch" {...options} />));
  expect(mockVideos).toHaveBeenCalledWith({ ...options, tab: 'watch' });
  act(() => renderer.update(<ProfileGridTab tab="clips" {...options} />));
  expect(mockVideos).toHaveBeenLastCalledWith({ ...options, tab: 'clips' });
  expect(mockMedia).toHaveBeenCalledTimes(1);
  act(() => renderer.unmount());
});
