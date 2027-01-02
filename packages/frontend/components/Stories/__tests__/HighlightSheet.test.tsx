import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { HydratedStory, HydratedStoryHighlight } from '@mention/shared-types/story';
import { useDialogHeader } from '@oxy.so/bloom/dialog';
import { TextFieldInput } from '@oxy.so/bloom/text-field';
import { toast } from '@oxy.so/bloom/toast';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { authenticatedClient } from '@/utils/api';
import { PostingAccessContext } from '@/hooks/useCanPost';
import { ArchivePicker } from '../lazyArchive';
import { StoryThumbnail } from '../StoryThumbnail';
import HighlightSheet from '../HighlightSheet';
import type { HighlightDraft } from '../openHighlightSheet';

const mockAssets = { list: jest.fn(), access: jest.fn() };
let mockEpoch = 0;
jest.mock('@oxy.so/bloom/chat-indicators', () => ({
  StoryRing: ({ children }: React.PropsWithChildren) => children,
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    user: { id: 'owner' },
    canUsePrivateApi: true,
    oxyServices: { http: { getSessionEpoch: () => mockEpoch }, assets: mockAssets },
  }),
}));
jest.mock('@/utils/api', () => ({
  authenticatedClient: { get: jest.fn(), post: jest.fn(), patch: jest.fn() },
}));
jest.mock('@oxy.so/bloom/layout', () => ({
  ScrollArea: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@oxy.so/bloom/loading', () => ({ Loading: () => null }));
jest.mock('@oxy.so/bloom/dialog', () => ({ useDialogHeader: jest.fn() }));
jest.mock('@oxy.so/bloom/text-field', () => ({
  TextField: ({ children }: { children: React.ReactNode }) => children,
  TextFieldInput: () => null,
}));
jest.mock('@oxy.so/bloom/locale', () => ({
  useBloomLocale: () => 'en',
  formatGregorian: () => 'Dec 25',
}));
jest.mock('@oxy.so/bloom/theme', () => ({
  useTheme: () => ({ colors: { text: '#111', primary: '#3399FF' } }),
}));
jest.mock('@oxy.so/bloom/button', () => ({ Button: () => null }));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: jest.fn() }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('../lazyArchive', () => ({ ArchivePicker: () => null }));
jest.mock('expo-linear-gradient', () => ({ LinearGradient: 'LinearGradient' }));

const api = jest.mocked(authenticatedClient);
const recent = { id: 'recent', kind: 'text', createdAt: '2026-01-02' } as HydratedStory;
const old = { id: 'old', kind: 'text', createdAt: '2025-07-09' } as HydratedStory;
const highlight = { id: 'summer', title: 'Summer', itemCount: 1 } as HydratedStoryHighlight;
const saved = { highlight, isOwn: true, user: { id: 'owner' }, items: [old] };
const close = jest.fn();
let client: QueryClient;
let root: TestRenderer.ReactTestRenderer;
let controller: AbortController;
const header = () => jest.mocked(useDialogHeader).mock.calls.at(-1)?.[0];
const picker = () => root.root.findByType(ArchivePicker).props;
const title = () => root.root.findByType(TextFieldInput).props;
async function primary() {
  const action = header()?.primaryAction;
  if (!action || action.disabled) throw new Error('Missing enabled action');
  await act(async () => action.onPress());
}
async function open(draft: HighlightDraft, allow = true) {
  await act(async () => {
    root = TestRenderer.create(
      <QueryClientProvider client={client}>
        <PostingAccessContext.Provider value={{ canPost: allow, appealUrl: null }}>
          <HighlightSheet viewer="owner" signal={controller.signal} draft={draft} onClose={close} />
        </PostingAccessContext.Provider>
      </QueryClientProvider>,
    );
  });
}
async function chooseImage() {
  const file = { id: 'file', ownerUserId: 'owner', status: 'active', mime: 'image/png' };
  mockAssets.list.mockResolvedValueOnce({
    files: [file, { ...file, id: 'other', ownerUserId: 'other' }],
  });
  mockAssets.access.mockResolvedValueOnce({
    results: {
      file: {
        visibility: 'public',
        allowed: true,
        mime: file.mime,
        url: 'https://example.test/sky',
      },
    },
  });
  await act(async () =>
    root.root.findByProps({ accessibilityLabel: 'stories.highlight.coverUpload' }).props.onPress(),
  );
  await settle();
  expect(mockAssets.access).toHaveBeenCalledWith([{ fileId: 'file', variant: 'thumb' }]);
  expect(root.root.findAllByProps({ testID: 'highlight-image-other' })).toHaveLength(0);
  act(() => root.root.findByProps({ testID: 'highlight-image-file' }).props.onPress());
}

async function settle() {
  for (let n = 0; n < 4; n++)
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 1));
    });
}

beforeEach(() => {
  jest.resetAllMocks();
  client = new QueryClient();
  controller = new AbortController();
  mockEpoch = 1;
  signInAs('owner');
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
  signOutForTests();
});

it('creates a trimmed, chronological highlight once and picks an explicit cover', async () => {
  api.post.mockResolvedValue({ data: saved });
  await open({ items: [] });
  expect(header()?.primaryAction?.disabled).toBe(true);
  act(() => {
    picker().onSelect(recent);
    picker().onSelect(old);
  });
  await primary();
  expect(title().maxLength).toBe(30);
  act(() => title().onChangeText('  '));
  expect(header()?.primaryAction?.disabled).toBe(true);
  act(() => title().onChangeText('  Birds  '));
  const cover = root.root.findByProps({ testID: 'highlight-cover-recent' });
  expect(cover.findByType(StoryThumbnail).props).toMatchObject({
    item: { id: 'recent' },
    small: true,
  });
  act(() => cover.props.onPress());
  const done = header()?.primaryAction?.onPress;
  await act(async () => {
    done?.();
    done?.();
  });
  expect(api.post).toHaveBeenCalledTimes(1);
  expect(api.post).toHaveBeenCalledWith(
    '/stories/highlights',
    { title: 'Birds', storyIds: ['old', 'recent'], coverStoryId: 'recent' },
    { signal: controller.signal },
  );
  expect(close).toHaveBeenCalledTimes(1);
});

it('edits without publishing an already-chosen photo again', async () => {
  api.patch.mockResolvedValue({ data: saved });
  await open({
    items: [old],
    highlight: {
      ...highlight,
      coverMediaId: 'existing',
      coverUrl: 'https://example.test/existing',
    },
  });
  await primary();
  act(() => title().onChangeText('On the road'));
  await primary();
  expect(api.patch).toHaveBeenCalledWith(
    '/stories/highlights/summer',
    { title: 'On the road', storyIds: ['old'] },
    { signal: controller.signal },
  );
  expect(mockAssets.access).not.toHaveBeenCalled();
});

it('clears the explicit cover after removing its story, without deleting a story', async () => {
  api.patch.mockResolvedValue({ data: saved });
  await open({ items: [old, recent], highlight: { ...highlight, coverStoryId: 'recent' } });
  act(() => picker().onSelect(recent));
  await primary();
  await primary();
  expect(api.patch).toHaveBeenCalledWith(
    '/stories/highlights/summer',
    {
      title: 'Summer',
      storyIds: ['old'],
      coverMediaId: null,
      coverStoryId: null,
    },
    { signal: controller.signal },
  );
});

it('cancels a cover draft without any mutations', async () => {
  await open({ items: [recent] });
  await primary();
  await chooseImage();
  act(() => header()?.onBack?.());
  act(() => header()?.onBack?.());
  expect(close).toHaveBeenCalledTimes(1);
  expect(api.patch).not.toHaveBeenCalled();
  expect(api.post).not.toHaveBeenCalled();
  expect(mockAssets.list).toHaveBeenCalledTimes(1);
  expect(mockAssets.access).toHaveBeenCalledTimes(1);
});

it.each(['revoked', 'epoch', 'abort'])(
  'does not save after a cover becomes inaccessible or the session changes (%s)',
  async (mode) => {
    mockAssets.access.mockImplementation(async () => {
      if (mode === 'epoch') mockEpoch++;
      if (mode === 'abort') controller.abort();
      return {
        results: {
          file: {
            visibility: mode === 'revoked' ? 'private' : 'public',
            allowed: true,
            mime: 'image/png',
            url: 'https://example.test/sky',
          },
        },
      };
    });
    await open({ items: [old] });
    await primary();
    await chooseImage();
    await primary();
    expect(api.post).not.toHaveBeenCalled();
    expect(close).not.toHaveBeenCalled();
    if (mode === 'revoked')
      expect(toast).toHaveBeenCalledWith('stories.highlight.saveFailed', { type: 'error' });
  },
);

it('rejects duplicate additions and preserves an existing highlight’s cover and title', async () => {
  api.get
    .mockResolvedValueOnce({ data: { highlights: [highlight] } })
    .mockResolvedValueOnce({ data: { ...saved, items: [recent] } })
    .mockResolvedValueOnce({ data: saved })
    .mockResolvedValue({ data: { highlights: [highlight] } });
  api.patch.mockResolvedValue({ data: saved });
  await open({ items: [recent], add: true });
  await settle();
  const add = () => root.root.findByProps({ accessibilityLabel: 'Summer' }).props.onPress();
  await act(async () => add());
  expect(toast).toHaveBeenCalledWith('stories.highlight.alreadyIn');
  expect(api.patch).not.toHaveBeenCalled();
  await act(async () => add());
  expect(api.patch).toHaveBeenCalledWith(
    '/stories/highlights/summer',
    { storyIds: ['old', 'recent'] },
    { signal: controller.signal },
  );
  expect(close).toHaveBeenCalledTimes(1);
});

it('withholds all write controls without posting permission', async () => {
  await open({ items: [recent] }, false);
  expect(header()).toBeUndefined();
  expect(root.root.findAllByType(ArchivePicker)).toHaveLength(0);
});
