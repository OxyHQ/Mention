import TestRenderer, { act } from 'react-test-renderer';
import { toElement } from '@oxy.so/bloom-language';
import { ProfileHeaderActions, ProfileViewerControls } from '../ProfileViewerControls.bloom';

// The web's reader controls in MentionProfile's slots, as #2325 draws them: the follow in the
// header (the poke moved into the "…" menu), the bell and the message in the top bar.
let mockPrivateApi = true;
const mockToggleBell = jest.fn();
const mockOpenInAllo = jest.fn();
const mockFollow = jest.fn();

jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ canUsePrivateApi: mockPrivateApi, user: { id: 'me' } }),
  useFollow: () => ({ isFollowing: false }),
}));
jest.mock('../hooks/useSubscription', () => ({
  useSubscription: () => ({ subscribed: true, loading: false, toggle: mockToggleBell }),
}));
jest.mock('../hooks/useFederatedFollowSync', () => ({ useFederatedFollowSync: () => undefined }));
jest.mock('@/hooks/useOpenInAllo', () => ({ useOpenInAllo: () => mockOpenInAllo }));
jest.mock('@oxy.so/allo-sdk/links', () => ({ alloDirectMessageLinks: (id: string) => ({ id }) }));
jest.mock('@/components/FollowButton', () => ({
  FollowButton: (props: Record<string, unknown>) => {
    mockFollow(props);
    return null;
  },
}));
// A `.bloom` view: called with its props, it hands back a node (an empty one here).
jest.mock('@/components/suggestions/SuggestedUsers.bloom', () => {
  const { Embed } = jest.requireActual<typeof import('@oxy.so/bloom-language/core')>(
    '@oxy.so/bloom-language/core',
  );
  return { SuggestedUsers: () => Embed(null) };
});

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mockPrivateApi = true;
  jest.clearAllMocks();
});

async function draw(
  props: Record<string, unknown>,
  view: typeof ProfileViewerControls = ProfileViewerControls,
) {
  let tree!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = TestRenderer.create(
      toElement(view({ userId: 'u1', username: 'ana', ...props } as never)),
    );
  });
  return tree;
}

const actions = (props: Record<string, unknown>) =>
  draw(props, ProfileHeaderActions as unknown as typeof ProfileViewerControls);

const labels = (tree: TestRenderer.ReactTestRenderer) =>
  tree.root
    .findAll((n) => typeof n.props.accessibilityLabel === 'string' && n.props.onPress)
    .map((n) => n.props.accessibilityLabel as string)
    .filter((l, i, all) => all.indexOf(l) === i);

it('draws only the follow in the header, with no poke', async () => {
  const tree = await draw({ initiallyFollowing: true });
  expect(labels(tree)).toEqual([]);
  expect(mockFollow).toHaveBeenLastCalledWith(
    expect.objectContaining({
      userId: 'u1',
      username: 'ana',
      initiallyFollowing: true,
      verb: 'follow',
    }),
  );
});

it('joins a community', async () => {
  await draw({ isFederated: true, kind: 'community' });
  expect(mockFollow).toHaveBeenLastCalledWith(expect.objectContaining({ verb: 'join' }));
});

it('draws the bell and the message in the top bar for a local account', async () => {
  const tree = await actions({});
  expect(labels(tree)).toEqual([
    'Stop notifying me about new posts from @ana',
    'Message @ana in Allo',
  ]);
});

it('leaves the message out for a federated account', async () => {
  const tree = await actions({ isFederated: true });
  expect(labels(tree)).toEqual(['Stop notifying me about new posts from @ana']);
});

it('draws no top-bar actions without a session that may use the private API', async () => {
  mockPrivateApi = false;
  const tree = await actions({});
  expect(tree.root.findAllByProps({ testID: 'profile-interaction-actions' })).toHaveLength(0);
});
