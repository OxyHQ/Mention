import TestRenderer, { act } from 'react-test-renderer';
import { toElement } from '@oxy.so/bloom-language';
import { ProfileWebCommunityPanel, ProfileWebTab, profileWebTabs } from '../ProfileWebTabs.bloom';

// The tabs the web draws itself inside MentionProfile's screen, each behind its supervision gate.
const mockGate = jest.fn();
let mockPreview = false;
const mockPanel = jest.fn();
jest.mock('@/hooks/useCommunitiesPreview', () => ({ useCommunitiesPreview: () => mockPreview }));
jest.mock('@/components/Community/CommunityPanel.bloom', () => ({
  CommunityPanel: (props: unknown) => {
    mockPanel(props);
    return null;
  },
}));
jest.mock('@oxy.so/services/ui/client', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));
jest.mock('@/components/SupervisedFeatureGate', () => ({
  SupervisedFeatureGate: ({ children, ...props }: { children: unknown }) => {
    mockGate(props);
    return children;
  },
}));
jest.mock('../ProfileTabs', () => ({
  ProfileJobs: (p: { employerOxyUserId: string }) => {
    const { Text: T } = jest.requireActual<typeof import('react-native')>('react-native');
    return <T testID="jobs">{p.employerOxyUserId}</T>;
  },
}));
jest.mock('@/components/sharedRouteScreens', () => ({ LazyProfileShop: 'LazyProfileShop' }));
jest.mock('../ProfileExperience', () => ({
  ProfileExperience: (p: { profileId: string }) => {
    const { Text: T } = jest.requireActual<typeof import('react-native')>('react-native');
    return <T testID="experience">{p.profileId}</T>;
  },
}));
jest.mock('../hooks/useChannelWriters', () => ({
  useChannelWriters: () => ({
    writers: [],
    loading: false,
    hasMore: false,
    loadingMore: false,
    loadMore: () => {},
  }),
}));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mockGate.mockClear();
});

async function draw(tab: string, isOwnProfile = false) {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      toElement(ProfileWebTab({ tab, profileId: 'u1', isOwnProfile } as never)),
    );
  });
  return tree;
}

it('names the tabs it draws', () => {
  expect(profileWebTabs).toEqual(['jobs', 'experience', 'writers', 'shop']);
});

it("draws a seller's shop, its own list", async () => {
  const tree = await draw('shop');
  expect(tree.root.findByType('LazyProfileShop' as never).props.accountId).toBe('u1');
});

it("draws an organization's jobs behind the gate", async () => {
  const tree = await draw('jobs');
  expect(tree.root.findByProps({ testID: 'jobs' }).props.children).toBe('u1');
  expect(mockGate).toHaveBeenCalledWith({});
});

it('lets a supervised reader see their own experience', async () => {
  const tree = await draw('experience', true);
  expect(tree.root.findByProps({ testID: 'experience' }).props.children).toBe('u1');
  expect(mockGate).toHaveBeenCalledWith({ allowSupervised: true });
});

it("draws a community's panel only while communities are in preview, hosted when it isn't federated", async () => {
  const draw = async (isFederated: boolean) => {
    await act(async () => {
      TestRenderer.create(
        toElement(
          ProfileWebCommunityPanel({ communityId: 'c1', username: 'club', isFederated } as never),
        ),
      );
    });
  };
  mockPreview = false;
  await draw(false);
  expect(mockPanel).not.toHaveBeenCalled();
  mockPreview = true;
  await draw(false);
  expect(mockPanel).toHaveBeenLastCalledWith(
    expect.objectContaining({ communityId: 'c1', username: 'club', hosted: true }),
  );
  await draw(true);
  expect(mockPanel).toHaveBeenLastCalledWith(expect.objectContaining({ hosted: false }));
});
