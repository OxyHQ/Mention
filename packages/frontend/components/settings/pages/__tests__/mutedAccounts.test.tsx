import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import MutedAccountsScreen from '../privacy/muted-accounts';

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
jest.mock('@oxy.so/bloom/admonition', () => ({ Admonition: () => null }));
jest.mock('@oxy.so/bloom/settings-modal', () => ({
  SettingsSection: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@oxy.so/bloom/grouped-section', () => ({
  GroupedSection: ({ children }: { children: React.ReactNode }) => children,
  GroupedSectionItem: ({
    title,
    rightElement,
  }: {
    title: string;
    rightElement: React.ReactNode;
  }) => {
    const { View, Text } = require('react-native');
    return (
      <View>
        <Text>{title}</Text>
        {rightElement}
      </View>
    );
  },
}));
jest.mock('@oxy.so/bloom/button', () => ({
  Button: ({
    onPress,
    accessibilityLabel,
  }: {
    onPress: () => void;
    accessibilityLabel: string;
  }) => {
    const { Pressable } = require('react-native');
    return <Pressable testID="unmute" accessibilityLabel={accessibilityLabel} onPress={onPress} />;
  },
}));
jest.mock('@/components/common/EmptyState.bloom', () => ({
  EmptyState: ({ title }: { title: string }) => {
    const { Text } = require('react-native');
    return <Text>{title}</Text>;
  },
}));
jest.mock('@/components/loading/ContentSkeleton.bloom', () => {
  // `ListSkeleton`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ ListSkeleton: () => null }))() as Record<string, unknown>;
  // Each mocked view is its own element type: the view a TS importer imports is what it finds
  // drawn (`findByType(X)`, `element.type === X`). Called by a view, it is that element; drawn
  // by React (the marker prop), it draws the mock, whose hooks run in that draw. A node the mock
  // gives (a mock that was a view already) is drawn as that node.
  const drawing = '__bloomMockDrawn';
  const asView = (c: unknown) => {
    if (
      !(
        typeof c === 'function' ||
        typeof c === 'string' ||
        (typeof c === 'object' && c !== null && '$$typeof' in c)
      )
    )
      return c;
    const component =
      typeof c !== 'function' ||
      Boolean((c as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent);
    const View = (props?: Record<string, unknown>): unknown => {
      // The language's core entry: the root's source pulls in every family (454 modules under
      // jest-expo, seconds on a cold cache); these three are the core's.
      const { Embed, isNode, toElement } = jest.requireActual<
        typeof import('@oxy.so/bloom-language/core')
      >('@oxy.so/bloom-language/core');
      const { createElement, isValidElement } = jest.requireActual<typeof import('react')>('react');
      const given: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(props ?? {})) {
        // A node handed in a prop (the view's children) is the element the TS component took.
        if (k !== drawing)
          given[k] = isNode(v)
            ? toElement(v)
            : Array.isArray(v)
              ? v.map((x, i) => (isNode(x) ? toElement(x, i) : x))
              : v;
      }
      if (props?.[drawing] !== true)
        return Embed(createElement(View as never, { ...given, [drawing]: true }));
      if (component) return createElement(c as never, given);
      const out = (c as (props: object) => unknown)(given);
      return isValidElement(out) || out == null || typeof out === 'string'
        ? out
        : toElement(out as never);
    };
    return Object.assign(View, {
      displayName:
        (c as { displayName?: string; name?: string }).displayName ?? (c as { name?: string }).name,
    });
  };
  return { ...mod, ListSkeleton: asView(mod.ListSkeleton) };
});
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
          <MutedAccountsScreen />
        </QueryClientProvider>,
      );
    });
    await settle();
  };
  const output = () => JSON.stringify(tree.toJSON());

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
      tree.root.findAll((node) => node.props.testID === 'unmute')[0].props.onPress();
    });
    await settle();
    expect(mockUnmuteUser).toHaveBeenCalledWith('a', 'viewer');
    expect(output()).toContain('settings.privacy.mutedAccounts.empty');
  });

  it('says so when unmuting fails', async () => {
    mockUnmuteUser.mockResolvedValue(false);
    await render();
    await act(async () => {
      tree.root.findAll((node) => node.props.testID === 'unmute')[0].props.onPress();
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
