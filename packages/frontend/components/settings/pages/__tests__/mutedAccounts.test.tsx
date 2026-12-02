import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { toElement } from '@oxy.so/bloom-language/core';
import { MutedAccountsScreen } from '../privacy/muted-accounts.bloom';

const mockGetMutedUsers = jest.fn();
const mockUnmuteUser = jest.fn();
const mockGetMany = jest.fn();
const mockToast = jest.fn();

jest.mock('@/services/muteService', () => ({
  muteService: {
    getMutedUsers: () => mockGetMutedUsers(),
    unmuteUser: (...args: unknown[]) => mockUnmuteUser(...args),
  },
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  OxySignInButton: () => null,
  useAuth: () => ({
    isAuthenticated: true,
    canUsePrivateApi: true,
    user: { id: 'viewer' },
    oxyServices: { users: { getMany: mockGetMany } },
  }),
}));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: (...args: unknown[]) => mockToast(...args) }));
jest.mock('@/components/common/EmptyState.bloom', () => ({
  EmptyState: ({ title }: { title: string }) => {
    const { Text } = require('react-native');
    return <Text>{title}</Text>;
  },
}));
jest.mock('@/components/loading/ContentSkeleton', () => ({ ListSkeleton: () => null }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

describe('muted accounts', () => {
  let tree: ReactTestRenderer;
  let client: QueryClient;

  const settle = async () => {
    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    }
  };
  const render = async () => {
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    act(() => {
      tree = create(
        <QueryClientProvider client={client}>
          {toElement(MutedAccountsScreen())}
        </QueryClientProvider>,
      );
    });
    await settle();
  };
  const output = () => JSON.stringify(tree.toJSON());
  // The row's button, by its label ("Unmute <name>"), as a person finds it.
  const unmuteButtons = () =>
    tree.root.findAll(
      (node) =>
        typeof node.props.onPress === 'function' &&
        typeof node.props.accessibilityLabel === 'string' &&
        node.props.accessibilityLabel.startsWith('settings.privacy.mutedAccounts.unmute '),
    );

  beforeEach(() => {
    jest.clearAllMocks();
    mockGetMutedUsers.mockResolvedValue([{ mutedId: 'a' }, { mutedId: 'gone' }]);
    mockGetMany.mockResolvedValue([{ id: 'a', username: 'ada', name: { displayName: 'Ada' } }]);
    mockUnmuteUser.mockResolvedValue(true);
  });
  afterEach(() => {
    act(() => tree.unmount());
    client.clear();
  });

  it('lists every mute, including an account Oxy no longer resolves', async () => {
    await render();
    expect(output()).toContain('Ada');
    expect(output()).toContain('settings.privacy.mutedAccounts.unknown');
  });

  it('unmutes the chosen account and reads the list again', async () => {
    await render();
    mockGetMutedUsers.mockResolvedValue([]);
    await act(async () => {
      unmuteButtons()[0].props.onPress();
    });
    await settle();
    expect(mockUnmuteUser).toHaveBeenCalledWith('a', 'viewer');
    expect(output()).toContain('settings.privacy.mutedAccounts.empty');
  });

  it('says so when unmuting fails', async () => {
    mockUnmuteUser.mockResolvedValue(false);
    await render();
    await act(async () => {
      unmuteButtons()[0].props.onPress();
    });
    await settle();
    expect(mockToast).toHaveBeenCalledWith('settings.privacy.mutedAccounts.unmuteFailed', {
      type: 'error',
    });
  });

  it('shows a failed read as a failure, not an empty list', async () => {
    mockGetMutedUsers.mockRejectedValue(new Error('offline'));
    await render();
    expect(output()).toContain('settings.privacy.mutedAccounts.loadFailed');
    expect(output()).not.toContain('settings.privacy.mutedAccounts.empty');
  });
});
