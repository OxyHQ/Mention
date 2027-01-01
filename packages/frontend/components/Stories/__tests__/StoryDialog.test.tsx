import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type {
  HydratedStory,
  StoryHighlightResponse,
  StoryTrayUser,
} from '@mention/shared-types/story';
import { StoryViewer } from '@oxy.so/bloom/chat-people';
import { PostingAccessContext } from '@/hooks/useCanPost';
import { openExternalLink } from '@/utils/openExternalLink';
import { ownStoryActions } from '../highlightActions';
import { StoryLayers } from '../StoryMedia';
import StoryDialog from '../StoryDialog';

const mockAuth = { user: { id: 'self' }, canUsePrivateApi: true };
const mockPush = jest.fn();
jest.mock('@oxy.so/services/ui/client', () => ({ useAuth: () => mockAuth }));
jest.mock('@/lib/navigation/router', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('@/utils/openExternalLink', () => ({ openExternalLink: jest.fn() }));
jest.mock('../highlightActions', () => ({ ownStoryActions: jest.fn() }));
jest.mock('../StoryMedia', () => ({ StoryMedia: () => null, StoryLayers: () => null }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@oxy.so/bloom/dialog', () => ({
  Dialog: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@oxy.so/bloom/layout', () => ({
  HeaderDockProvider: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@oxy.so/bloom/button', () => ({ Button: () => null }));
jest.mock('@oxy.so/bloom/hooks', () => ({ useAppForeground: () => true }));
jest.mock('@oxy.so/bloom/locale', () => ({
  useBloomLocale: () => 'en',
  formatRelativeTime: () => 'Yesterday',
}));
jest.mock('@oxy.so/bloom/chat-people', () => ({ StoryViewer: () => null }));

const select = jest.fn();
const viewer = () => root.root.findByType(StoryViewer).props;
const media = () => viewer().stories[0].media.props;
const actions = jest.mocked(ownStoryActions);
let root: TestRenderer.ReactTestRenderer;
let client: QueryClient;

function mount({
  author = 'self',
  canPost = true,
  own = true,
  highlight = false,
  revealed = true,
} = {}) {
  const item = {
    id: 'entry',
    kind: 'text',
    text: 'Story',
    createdAt: '2026-01-02',
    revealed,
  } as HydratedStory;
  const group = {
    isOwn: own,
    user: { id: highlight ? 'featured' : author },
    items: [item],
  } as StoryTrayUser;
  const detail = highlight
    ? ({ isOwn: own, user: { id: author }, items: [item] } as StoryHighlightResponse)
    : undefined;
  act(() => {
    root = TestRenderer.create(
      <QueryClientProvider client={client}>
        <PostingAccessContext.Provider value={{ canPost, appealUrl: null }}>
          <StoryDialog
            position={{ group, index: 0, item, previous: null, next: null }}
            select={select}
            highlight={detail}
          />
        </PostingAccessContext.Provider>
      </QueryClientProvider>,
    );
  });
}
beforeEach(() => {
  jest.resetAllMocks();
  client = new QueryClient();
  mockAuth.canUsePrivateApi = true;
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
});

it.each([
  { author: 'other' },
  { own: false },
  { canPost: false },
  { author: 'other', highlight: true },
])('keeps owner controls out of the viewer for %p', (options) => {
  mount(options);
  expect(viewer().onMore).toBeUndefined();
});
it('drops owner controls without an eligible private session', () => {
  mockAuth.canUsePrivateApi = false;
  mount();
  expect(viewer().onMore).toBeUndefined();
});
it.each([false, true])(
  'pauses playback and ignores a second menu tap while editing (highlight %s)',
  async (highlight) => {
    let finish!: () => void;
    actions.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    mount({ highlight });
    const more = viewer().onMore;
    act(() => {
      void more();
      void more();
    });
    expect(actions).toHaveBeenCalledTimes(1);
    expect(actions.mock.calls[0][0]).toBe('self');
    expect(!!actions.mock.calls[0][3]).toBe(highlight);
    expect(viewer().paused).toBe(true);
    expect(media().paused).toBe(true);
    act(() => media().onEnd());
    expect(select).not.toHaveBeenCalled();
    await act(async () => finish());
    expect(viewer().paused).toBe(false);
    expect(media().paused).toBe(false);
  },
);
it('never exposes layer targets for withheld material', () => {
  mount({ revealed: false });
  expect(root.root.findAllByType(StoryLayers)).toHaveLength(0);
});
it('closes the viewer before following a page or an external destination', () => {
  mount();
  const open = root.root.findByType(StoryLayers).props.open;
  open({ href: '/@reader' });
  expect(select).toHaveBeenCalledWith(null);
  expect(mockPush).toHaveBeenCalledWith('/@reader');
  expect(select.mock.invocationCallOrder[0]).toBeLessThan(mockPush.mock.invocationCallOrder[0]);
  open({ url: 'https://example.test/' });
  expect(openExternalLink).toHaveBeenCalledWith('https://example.test/');
});
