import '@/test-support/nativeBloomMotion';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { QueryClientProvider, QueryClient } from '@tanstack/react-query';
import { BloomThemeProvider } from '@oxy.so/bloom/theme';
import { toast } from '@oxy.so/bloom/toast';
import { WelcomePeople } from '../WelcomeStarterPacks';
import { useWelcomePeople, type WelcomePeopleState } from '../useWelcomePeople';

const mockList = jest.fn();
const mockUse = jest.fn();
const mockFollow = jest.fn();
const mockStatus = jest.fn();
const mockRanking = jest.fn();
const mockRetry = jest.fn();
let mockError = false;
const mockRecommendations = ['reader', 'first', 'second', 'second', 'third'].map((id) => ({
  id,
  name: { displayName: id },
}));
const pack = {
  id: 'pack',
  name: 'Shared list',
  memberOxyUserIds: ['reader', 'first', 'second', 'second'],
};
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string, args?: { name: string }) => args?.name ?? key }),
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ user: { id: 'reader' }, oxyServices: { follows: { followMany: mockFollow } } }),
  useFollow: () => ({ setFollowStatusForUser: mockStatus, followData: {} }),
}));
jest.mock('@/services/starterPacksService', () => ({
  starterPacksService: {
    list: (...args: unknown[]) => mockList(...args),
    use: (...args: unknown[]) => mockUse(...args),
  },
}));
jest.mock('@/stores/feedRankingInvalidation', () => ({
  notifyFeedRankingChanged: (id: string) => mockRanking(id),
}));
jest.mock('@/hooks/useRecommendations', () => ({
  useRecommendations: () => ({
    recommendations: mockRecommendations,
    isLoading: false,
    isError: mockError,
    refetch: mockRetry,
  }),
}));
jest.mock('@/components/ui/AccountAvatarGroup', () => ({ AccountAvatarGroup: () => null }));
jest.mock('@/components/ProfileCard', () => ({
  ProfileCard: ({ accessory }: { accessory: React.ReactNode }) => accessory,
  ProfileCardSkeletonList: () => null,
}));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: { error: jest.fn() } }));
jest.mock('expo-font', () => ({ useFonts: () => [true, null], isLoaded: () => true }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-linear-gradient', () => ({ LinearGradient: 'LinearGradient' }));

let client: QueryClient;
let tree: ReactTestRenderer;
const selection = (): WelcomePeopleState => tree.root.findByType(WelcomePeople).props.people;

function Probe({ active, preview }: { active: boolean; preview: boolean }) {
  const state = useWelcomePeople(active, preview);
  return active ? <WelcomePeople people={state} disabled={false} /> : null;
}
const view = (active = true, preview = false) => (
  <BloomThemeProvider fonts={false}>
    <QueryClientProvider client={client}>
      <Probe active={active} preview={preview} />
    </QueryClientProvider>
  </BloomThemeProvider>
);
async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 15));
  });
}
async function render(active = true, preview = false) {
  await act(async () => {
    tree = create(view(active, preview));
  });
  await settle();
}

function press(label: string) {
  const button = tree.root.findAll(
    (node) =>
      typeof node.props.onPress === 'function' &&
      (node.props.accessibilityLabel?.includes(label) || node.props.children === label),
  )[0];
  if (!button) throw new Error(`Missing button ${label}`);
  act(() => {
    button.props.onPress();
  });
}

const allAccepted = (ids: string[]) => ({
  results: ids.map((userId) => ({ userId, success: true })),
});
const contents = () => JSON.stringify(tree.toJSON());
beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mockError = false;
  mockList.mockResolvedValue({ items: [{ name: 'Empty', id: 'empty' }, pack] });
  mockUse.mockResolvedValue({});
  mockFollow.mockImplementation(async (ids: string[]) => allAccepted(ids));
});
afterEach(() => {
  act(() => tree?.unmount());
  client.clear();
  jest.clearAllMocks();
});

it('only reads the catalogue on the people step and stages distinct picks across packs and suggestions', async () => {
  await render(false);
  expect(mockList).not.toHaveBeenCalled();
  act(() => tree.update(view()));
  await settle();
  expect(mockList).toHaveBeenCalledWith({ excludeUsed: true });
  expect(contents()).not.toContain('Empty');
  press('Shared list');
  expect(selection().draft).toEqual(['first', 'second']);
  press('second');
  expect(selection().draft).toEqual(['first']);
  press('welcome.people.suggestionsTitle');
  expect(selection().draft).toEqual(['first', 'second', 'third']);
  expect(mockFollow).not.toHaveBeenCalled();
  await act(async () => selection().apply(() => true));
  expect(mockFollow.mock.calls).toEqual([[['first', 'second', 'third']]]);
  expect(mockStatus).toHaveBeenCalledTimes(3);
  expect(mockUse.mock.calls).toEqual([['pack']]);
  expect(mockRanking).toHaveBeenCalledWith('reader');
  expect(selection().followed.size).toBe(3);
  await act(async () => selection().apply(() => true));
  expect(mockFollow).toHaveBeenCalledTimes(1);
});

it('keeps all preview changes local', async () => {
  await render(true, true);
  press('Shared list');
  expect(selection().selected.size).toBe(2);
  await act(async () => selection().apply(() => true));
  expect(mockUse).not.toHaveBeenCalled();
  expect(mockFollow).not.toHaveBeenCalled();
});

it('does not follow an immediate profile chip twice or count a partially rejected pack', async () => {
  await render();
  act(() => selection().chooseProfile('first', true));
  press('Shared list');
  mockFollow.mockResolvedValueOnce({ results: [{ userId: 'second', success: false }] });
  await act(async () => selection().apply(() => true));
  expect(mockFollow.mock.calls).toEqual([[['second']]]);
  expect(mockUse).not.toHaveBeenCalled();
  expect(mockRanking).not.toHaveBeenCalled();
  expect(selection().followed.size).toBe(1);
  expect(toast.error).toHaveBeenCalledWith('search.external.followFailed');
  await act(async () => selection().apply(() => true));
  expect(mockUse.mock.calls).toEqual([['pack']]);
  expect(selection().followed.size).toBe(2);
});

it('respects the SDK cap across large packs and retains the accepted batch on failure', async () => {
  const ids = Array.from({ length: 255 }, (_, i) => `p${i}`);
  mockList.mockResolvedValueOnce({
    items: [
      { ...pack, memberOxyUserIds: ids.slice(0, 150) },
      { id: 'rest', name: 'Rest', memberOxyUserIds: ids.slice(125) },
    ],
  });
  await render();
  press('Shared list');
  press('Rest');
  mockFollow
    .mockResolvedValueOnce(allAccepted(ids.slice(0, 200)))
    .mockRejectedValueOnce(new Error('offline'));
  await act(async () => selection().apply(() => true));
  expect(mockFollow.mock.calls).toEqual([[ids.slice(0, 200)], [ids.slice(200)]]);
  expect(mockUse.mock.calls).toEqual([['pack']]);
  expect(selection().followed.size).toBe(200);
  expect(selection().draft).toEqual(ids.slice(200));
});

it('stops after an account change without recording usage or updating the new account', async () => {
  await render();
  press('Shared list');
  let current = true;
  mockFollow.mockImplementationOnce(async (ids: string[]) => {
    current = false;
    return allAccepted(ids);
  });
  await act(async () => selection().apply(() => current));
  expect(mockStatus).not.toHaveBeenCalled();
  expect(mockUse).not.toHaveBeenCalled();
  expect(mockRanking).not.toHaveBeenCalled();
});

it('allows independent retries and omits empty packs', async () => {
  mockList.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ items: [] });
  mockError = true;
  await render();
  expect(contents()).toContain('welcome.people.loadError');
  expect(contents()).toContain('welcome.people.peopleError');
  press('common.retry');
  await settle();
  expect(mockList).toHaveBeenCalledTimes(2);
  expect(mockRetry).not.toHaveBeenCalled();
  expect(contents()).not.toContain('welcome.people.packsTitle');
  press('common.retry');
  expect(mockRetry).toHaveBeenCalledTimes(1);
});

it('never offers a bulk follow for stale suggestions hidden behind an error', async () => {
  mockList.mockResolvedValueOnce({ items: [] });
  mockError = true;
  await render();
  expect(contents()).toContain('welcome.people.peopleError');
  expect(contents()).not.toContain('welcome.people.followAll');
  mockError = false;
  act(() => tree.update(view()));
  press('welcome.people.suggestionsTitle');
  expect(selection().draft).toEqual(['first', 'second', 'third']);
});
