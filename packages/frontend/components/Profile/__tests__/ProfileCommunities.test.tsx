import TestRenderer, { act } from 'react-test-renderer';
import { Button } from '@oxy.so/bloom/button';
import { ProfileCommunities } from '../ProfileCommunities';

const mockPush = jest.fn();
const mockError = jest.fn();
const mockGet = jest.fn();
let mockCached: { username: string } | undefined;
jest.mock('@/lib/navigation/router', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('@/hooks/useCachedUser', () => ({ useCachedUserSnapshot: () => mockCached }));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ oxyServices: { users: { get: mockGet } } }),
}));
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'Button' }));
jest.mock('@oxy.so/bloom/toast', () => ({
  toast: { error: (message: string) => mockError(message) },
}));
jest.mock('@oxy.so/core', () => ({
  getNormalizedUserHandle: (profile?: { username?: string }) => profile?.username ?? null,
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

let tree: TestRenderer.ReactTestRenderer;
beforeEach(() => {
  jest.clearAllMocks();
  mockCached = undefined;
  act(() => {
    tree = TestRenderer.create(
      <ProfileCommunities
        communities={[{ id: 'account-123', name: 'Astronomy' }, { name: 'No account supplied' }]}
      />,
    );
  });
});
afterEach(() => {
  act(() => tree.unmount());
});

it('resolves an ID only after a tap, and renders no dead link for a card without an ID', async () => {
  expect(mockGet).not.toHaveBeenCalled();
  expect(tree.root.findAllByType(Button)).toHaveLength(1);
  mockGet.mockResolvedValueOnce({ username: 'astronomy', kind: 'community' });
  await act(async () => {
    await tree.root.findByType(Button).props.onPress();
  });
  expect(mockGet).toHaveBeenCalledWith('account-123');
  expect(mockPush).toHaveBeenCalledWith('/@astronomy');
});

it('uses known handles immediately, including a federated profile', async () => {
  mockCached = { username: 'sky@example.test' };
  act(() =>
    tree.update(<ProfileCommunities communities={[{ id: 'account-123', name: 'Astronomy' }]} />),
  );
  await act(async () => {
    await tree.root.findByType(Button).props.onPress();
  });
  expect(mockGet).not.toHaveBeenCalled();
  expect(mockPush).toHaveBeenCalledWith('/@sky@example.test');
});

it('reports unresolved profiles without navigating to an account ID', async () => {
  mockGet.mockResolvedValueOnce({}).mockRejectedValueOnce(new Error('unavailable'));
  await act(async () => {
    await tree.root.findByType(Button).props.onPress();
  });
  expect(mockError).toHaveBeenLastCalledWith('profile.notFound.title');
  await act(async () => {
    await tree.root.findByType(Button).props.onPress();
  });
  expect(mockError).toHaveBeenLastCalledWith('profile.loadFailed');
  expect(mockPush).not.toHaveBeenCalled();
});
