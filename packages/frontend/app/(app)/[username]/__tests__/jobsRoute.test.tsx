import TestRenderer, { act } from 'react-test-renderer';

const mockUseRoutedProfileUsername = jest.fn();
jest.mock('@/components/Profile/hooks/useRoutedProfileUsername', () => ({
  useRoutedProfileUsername: () => mockUseRoutedProfileUsername(),
}));

const mockProfileScreen = jest.fn();
// The route draws MentionProfile's profile through its web host, a Bloom view: the mock gives a node.
jest.mock('@/components/Profile/ProfileWebScreen.bloom', () => ({
  __esModule: true,
  ProfileWebScreen: (props: unknown) => {
    mockProfileScreen(props);
    const { Embed } = jest.requireActual('@oxy.so/bloom-language/core');
    return Embed(null);
  },
}));

import ProfileJobsRoute from '../jobs';

describe('ProfileJobsRoute', () => {
  it('renders the profile with the routed username and the jobs tab selected', () => {
    mockUseRoutedProfileUsername.mockReturnValue('acme');

    act(() => {
      TestRenderer.create(<ProfileJobsRoute />);
    });

    expect(mockProfileScreen).toHaveBeenCalledWith({ username: 'acme', tab: 'jobs' });
  });
});
