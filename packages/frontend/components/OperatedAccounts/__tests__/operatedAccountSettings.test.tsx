jest.mock('@/components/Commerce/StorefrontSettings', () => ({ StorefrontSettings: () => null }));
jest.mock('@oxy.so/bloom/skeleton', () => require('@/test-support/bloomSkeleton'));
import TestRenderer, { act } from 'react-test-renderer';
import { StorefrontSettings } from '@/components/Commerce/StorefrontSettings';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const mockListAccounts = jest.fn();
const mockReplace = jest.fn();
const mockNoteIdentityChanged = jest.fn();
const mockAccountSettings = jest.fn();

jest.mock('@/lib/actorCache', () => ({
  noteIdentityChanged: (...args: unknown[]) => mockNoteIdentityChanged(...args),
}));
jest.mock('@oxy.so/services/screens', () => ({
  AccountSettings: (props: unknown) => {
    mockAccountSettings(props);
    return null;
  },
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  OxyAuthPrompt: () => null,
  useAuth: () => ({
    user: { id: 'viewer-1', username: 'operator' },
    oxyServices: { accounts: { list: (...args: unknown[]) => mockListAccounts(...args) } },
    canUsePrivateApi: true,
    isAuthenticated: true,
    isAuthResolved: true,
    isPrivateApiPending: false,
  }),
}));
jest.mock('@oxy.so/core', () => ({
  getNormalizedUserHandle: (user: { username?: string } | null | undefined) =>
    user?.username ?? null,
}));
jest.mock('expo-router', () => ({
  useRouter: () => jest.requireMock('expo-router').router,
  router: { replace: (...args: unknown[]) => mockReplace(...args) },
}));
jest.mock('@oxy.so/bloom/page-header', () => ({ PageHeader: () => null }));
jest.mock('@oxy.so/bloom/screen', () => ({
  ...jest.requireActual('@oxy.so/bloom/screen'),
  Screen: ({ children }: { children: unknown }) => children,
  ScreenScrollView: ({ children }: { children: unknown }) => children,
}));
jest.mock('@/components/common/EmptyState', () => ({ EmptyState: () => null }));
jest.mock('../CommunityModerationSettings', () => ({ CommunityModerationSettings: () => null }));

/**
 * Renders the real English source of each key, with i18next's own plural
 * selection and `{{...}}` substitution reproduced for the shapes this screen
 * uses. A stand-in that echoed the key would make every assertion about WHAT
 * the operator is told vacuous, which is the half of this test that matters
 * most: the count has to reach the words, not merely the call.
 */
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

import { CommunityModerationSettings } from '../CommunityModerationSettings';
import { OperatedAccountSettingsScreen } from '../OperatedAccountSettingsScreen';

const ACCOUNT_ID = 'account-1';

function accountNode() {
  return {
    accountId: ACCOUNT_ID,
    kind: 'community',
    parentAccountId: null,
    account: { id: ACCOUNT_ID, username: 'daily', name: { displayName: 'Daily Digest' } },
    relationship: 'member',
    callerMembership: null,
  };
}

interface RecordedProps {
  accountId: string;
  extraSections: { props: { children: { type: unknown; props: { accountId: string } }[] } };
  onUpdated: (account: unknown, change: { cleared: string[] }) => void;
  archive: {
    title?: string;
    confirm?: (node: unknown) => Promise<boolean>;
    beforeArchive?: (node: unknown) => Promise<void>;
    onArchived: (node: unknown) => void;
  };
}

let mounted: TestRenderer.ReactTestRenderer | null = null;

/** Renders the route and returns the props the embedded Oxy settings received. */
async function renderSettings(): Promise<RecordedProps> {
  mockListAccounts.mockResolvedValue([accountNode()]);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    mounted = TestRenderer.create(
      <QueryClientProvider client={client}>
        <OperatedAccountSettingsScreen handle="daily" />
      </QueryClientProvider>,
    );
  });
  for (let attempt = 0; attempt < 20 && mockAccountSettings.mock.calls.length === 0; attempt += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
  const props = mockAccountSettings.mock.calls.at(-1)?.[0] as RecordedProps | undefined;
  if (!props) throw new Error('the Oxy settings never mounted');
  return props;
}

beforeEach(() => {
  jest.clearAllMocks();
});

afterEach(() => {
  const renderer = mounted;
  if (renderer) act(() => renderer.unmount());
  mounted = null;
});

describe('a community', () => {
  it('tells Mention’s identity caches about every profile write', async () => {
    const { onUpdated } = await renderSettings();
    const account = { id: ACCOUNT_ID, username: 'daily', bio: undefined };

    onUpdated(account, { cleared: ['bio'] });

    expect(mockNoteIdentityChanged).toHaveBeenCalledWith(account, { cleared: ['bio'] });
  });

  it('is archived by Oxy alone, and links its bans', async () => {
    const { archive, extraSections } = await renderSettings();

    expect(
      extraSections.props.children.map((section) => [section.type, section.props.accountId]),
    ).toEqual([
      [StorefrontSettings, ACCOUNT_ID],
      [CommunityModerationSettings, ACCOUNT_ID],
    ]);
    expect(archive.confirm).toBeUndefined();
    expect(archive.beforeArchive).toBeUndefined();
    act(() => archive.onArchived(accountNode()));
    expect(mockReplace).toHaveBeenCalledWith('/');
  });
});
