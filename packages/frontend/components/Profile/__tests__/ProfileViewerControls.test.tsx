import TestRenderer, { act } from 'react-test-renderer';
import { toElement } from '@oxy.so/bloom-language';
import { ProfileViewerControls, ProfileWebMoreMenu } from '../ProfileViewerControls.bloom';

// The web's reader controls in MentionProfile's header slot: the same rows ProfileHeader draws.
let mockPrivateApi = true;
const mockTogglePoke = jest.fn();
const mockToggleBell = jest.fn();
const mockOpenInAllo = jest.fn();
const mockFollow = jest.fn();

jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ canUsePrivateApi: mockPrivateApi, user: { id: 'me' } }),
  useFollow: () => ({ isFollowing: false }),
}));
jest.mock('../hooks/usePoke', () => ({
  usePoke: () => ({ poked: false, loading: false, toggle: mockTogglePoke }),
}));
jest.mock('../hooks/useSubscription', () => ({
  useSubscription: () => ({ subscribed: true, loading: false, toggle: mockToggleBell }),
}));
jest.mock('../hooks/useOperatesAccount', () => ({ useOperatesAccount: () => false }));
jest.mock('../hooks/useFederatedFollowSync', () => ({ useFederatedFollowSync: () => undefined }));
jest.mock('@/hooks/useOpenInAllo', () => ({ useOpenInAllo: () => mockOpenInAllo }));
jest.mock('@oxy.so/allo-sdk/links', () => ({ alloDirectMessageLinks: (id: string) => ({ id }) }));
jest.mock('@/components/FollowButton', () => ({
  FollowButton: (props: Record<string, unknown>) => {
    mockFollow(props);
    return null;
  },
}));
jest.mock('@/components/suggestions/LazySuggestedUsers', () => ({ SuggestedUsers: () => null }));

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mockPrivateApi = true;
  jest.clearAllMocks();
});

async function draw(props: Record<string, unknown>) {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      toElement(ProfileViewerControls({ userId: 'u1', username: 'ana', ...props } as never)),
    );
  });
  return tree;
}

const labels = (tree: TestRenderer.ReactTestRenderer) =>
  tree.root
    .findAll((n) => typeof n.props.accessibilityLabel === 'string' && n.props.onPress)
    .map((n) => n.props.accessibilityLabel as string)
    .filter((l, i, all) => all.indexOf(l) === i);

it('draws the poke, the bell and the message, then the follow, for a local account', async () => {
  const tree = await draw({ initiallyFollowing: true });
  expect(labels(tree)).toEqual([
    'Poke',
    'Stop notifying me about new posts from @ana',
    'Message @ana in Allo',
  ]);
  expect(mockFollow).toHaveBeenLastCalledWith(
    expect.objectContaining({
      userId: 'u1',
      username: 'ana',
      initiallyFollowing: true,
      verb: 'follow',
    }),
  );
});

it('leaves the poke and the message out for a federated account, and joins a community', async () => {
  const tree = await draw({ isFederated: true, kind: 'community' });
  expect(labels(tree)).toEqual(['Stop notifying me about new posts from @ana']);
  expect(mockFollow).toHaveBeenLastCalledWith(expect.objectContaining({ verb: 'join' }));
});

it('keeps only the poke without a session that may use the private API', async () => {
  mockPrivateApi = false;
  const tree = await draw({});
  expect(labels(tree)).toEqual(['Poke']);
  const federated = await draw({ isFederated: true });
  expect(federated.root.findAllByProps({ testID: 'profile-interaction-actions' })).toHaveLength(0);
});

it('draws the more menu with a private-API session only', async () => {
  const draws = async () => {
    let tree!: TestRenderer.ReactTestRenderer;
    await act(async () => {
      tree = TestRenderer.create(
        toElement(ProfileWebMoreMenu({ userId: 'u1', username: 'ana' } as never)),
      );
    });
    return tree.root.findAll((n) => n.props.accessibilityLabel === 'More options for @ana').length;
  };
  expect(await draws()).toBeGreaterThan(0);
  mockPrivateApi = false;
  expect(await draws()).toBe(0);
});
