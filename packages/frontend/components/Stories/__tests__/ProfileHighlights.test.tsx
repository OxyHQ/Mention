import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { toast } from '@oxy.so/bloom/toast';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { authenticatedClient } from '@/utils/api';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { PostingAccessContext } from '@/hooks/useCanPost';
import { openHighlightSheet } from '../openHighlightSheet';
import StoryDialog from '../StoryDialog';
import ProfileHighlights from '../ProfileHighlights';

const mockSupervision = { ready: true, supervised: false };
jest.mock('@/hooks/useSupervisionState', () => ({ useSupervisionState: () => mockSupervision }));
jest.mock('@/utils/api', () => ({ authenticatedClient: { get: jest.fn(), post: jest.fn() } }));
jest.mock('@oxy.so/bloom/layout', () => ({
  ScrollArea: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@oxy.so/bloom/chat-indicators', () => ({
  StoryCollection: ({ children }: React.PropsWithChildren) => children,
}));

jest.mock('@oxy.so/bloom/skeleton', () => ({ Region: () => null, Circle: () => null }));
jest.mock('@oxy.so/bloom/theme', () => ({ useTheme: () => ({ colors: { text: '#112233' } }) }));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: jest.fn() }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('../HighlightCover', () => ({ HighlightCover: () => null }));
jest.mock('../openHighlightSheet', () => ({ openHighlightSheet: jest.fn() }));
jest.mock('../StoryDialog', () => ({ __esModule: true, default: () => null }));

const get = jest.mocked(authenticatedClient.get);
const entries = ['one', 'two', 'three', 'four', 'five'].map((id) => ({
  id,
  title: id,
  itemCount: 2,
}));
function detail(entry: (typeof entries)[number], owner = 'profile') {
  return {
    highlight: entry,
    user: { id: owner, name: { displayName: owner } },
    isOwn: owner === 'reader',
    items: [{ id: 'shared' }, { id: `${entry.id}-last` }],
  };
}
let client: QueryClient;
let root: TestRenderer.ReactTestRenderer;
const newButton = () =>
  root.root.findAllByProps({ accessibilityLabel: 'stories.highlightNewLabel' })[0];
const dialog = () => root.root.findByType(StoryDialog).props;
async function mount(author = 'profile', hasStories = false, canPost = true) {
  await act(async () => {
    root = TestRenderer.create(
      <QueryClientProvider client={client}>
        <PostingAccessContext.Provider value={{ canPost, appealUrl: null }}>
          <ProfileHighlights viewer="reader" author={author} expected={2} hasStories={hasStories} />
        </PostingAccessContext.Provider>
      </QueryClientProvider>,
    );
  });
  await settle();
}
async function settle() {
  for (let i = 0; i < 4; i++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
    });
}
beforeEach(() => {
  client = new QueryClient();
  jest.resetAllMocks();
  mockSupervision.ready = true;
  mockSupervision.supervised = false;
  signInAs('reader');
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  signOutForTests();
});

it.each(['guest', 'supervised', 'pending'])(
  'does not request profile highlights for a %s reader',
  async (state) => {
    if (state === 'guest') signInAs(null);
    if (state === 'supervised') mockSupervision.supervised = true;
    if (state === 'pending') mockSupervision.ready = false;
    await mount();
    expect(get).not.toHaveBeenCalled();
    expect(root.toJSON()).toBeNull();
  },
);

it.each(['privateHint', 'tray'])(
  'offers a new highlight when the owner has stories from %s',
  async (source) => {
    get.mockResolvedValueOnce({ data: { highlights: [] } });
    if (source === 'tray') {
      client.setQueryData(viewerQueryKeys.storyTray('reader'), [
        { isOwn: true, user: { id: 'reader' }, items: [{ id: 'today' }] },
      ]);
    }
    await mount('reader', source === 'privateHint');
    expect(get).toHaveBeenCalledTimes(1);
    act(() => newButton().props.onPress());
    expect(openHighlightSheet).toHaveBeenCalledWith('reader', { items: [] });
  },
);

it.each([
  ['reader', false, true],
  ['reader', true, false],
  ['other', true, true],
] as const)(
  'hides New for %s with story flag %s and posting permission %s',
  async (author, hint, canPost) => {
    get.mockResolvedValueOnce({ data: { highlights: [] } });
    await mount(author, hint, canPost);
    expect(newButton()).toBeUndefined();
    expect(root.toJSON()).toBeNull();
  },
);

it('hydrates only the pressed highlight and its neighbours, and crosses a repeated story in both directions', async () => {
  get.mockResolvedValueOnce({ data: { highlights: entries } });
  await mount();
  expect(get).toHaveBeenCalledTimes(1);
  get
    .mockResolvedValueOnce({ data: detail(entries[2]) })
    .mockResolvedValueOnce({ data: detail(entries[3]) })
    .mockResolvedValueOnce({ data: detail(entries[1]) });
  await act(async () => root.root.findByProps({ testID: 'highlight-three' }).props.onPress());
  await settle();
  expect(get.mock.calls.map(([path]) => path)).toEqual([
    '/stories/highlights/users/profile',
    '/stories/highlights/three',
    '/stories/highlights/four',
    '/stories/highlights/two',
  ]);
  expect(dialog().position.group.isOwn).toBe(false);
  expect(dialog().position.group.user.name.displayName).toBe('three');
  expect(dialog().position.item.id).toBe('shared');
  expect(dialog().onSeen).toBeUndefined();
  await act(async () => dialog().select(dialog().position.next));
  expect(dialog().position.item.id).toBe('three-last');
  get.mockResolvedValueOnce({ data: detail(entries[4]) });
  await act(async () => dialog().select(dialog().position.next));
  expect(dialog().position.group.user.name.displayName).toBe('four');
  expect(dialog().position.item.id).toBe('shared');
  get.mockResolvedValueOnce({ data: detail(entries[1]) });
  await act(async () => dialog().select(dialog().position.previous));
  expect(dialog().position.item.id).toBe('three-last');
  await act(async () => {
    signInAs('other');
  });
  expect(root.toJSON()).toBeNull();
  expect(openHighlightSheet).not.toHaveBeenCalled();
});

it('closes on revoked access without displaying a prior cover as story media', async () => {
  get
    .mockResolvedValueOnce({ data: { highlights: [entries[0]] } })
    .mockRejectedValueOnce(new Error('denied'));
  await mount();
  await act(async () => root.root.findByProps({ testID: 'highlight-one' }).props.onPress());
  await settle();
  expect(root.root.findAllByType(StoryDialog)).toHaveLength(0);
  expect(toast).toHaveBeenCalledWith('stories.actionFailed', { type: 'error' });
});

it('lets an owner repair an empty highlight', async () => {
  const empty = { ...entries[0], itemCount: 0 };
  get.mockResolvedValueOnce({ data: { highlights: [empty] } });
  await mount('reader');
  act(() => root.root.findByProps({ testID: 'highlight-one' }).props.onPress());
  expect(openHighlightSheet).toHaveBeenCalledWith('reader', { highlight: empty, items: [] });
  expect(get).toHaveBeenCalledTimes(1);
});
