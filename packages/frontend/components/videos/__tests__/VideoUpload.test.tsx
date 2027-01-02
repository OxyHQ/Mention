import { create, act, type ReactTestRenderer } from 'react-test-renderer';
import { PostVisibility } from '@mention/shared-types/post';
import VideoUploadRoute from '@/app/(app)/video-upload';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';

const mockUpload = jest.fn();
const mockPoster = jest.fn();
const mockCreate = jest.fn();
const mockDocument = jest.fn();
const mockLibrary = jest.fn();
const mockConfirm = jest.fn();
const mockToast = jest.fn();
const mockPrevent = jest.fn();
const mockRelease = jest.fn();
const mockPresent = jest.fn();
const mockInvalidate = jest.fn();
const mockRouter = { replace: jest.fn(), back: jest.fn(), canGoBack: () => true };
const mockPlayer = { currentTime: 3.5, duration: 29, pause: jest.fn() };
let mockPolicy = { supervised: false, ready: true, isError: false };
let mockUser: { id: string } | undefined;
let mockEpoch: number;

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    user: mockUser,
    canUsePrivateApi: Boolean(mockUser),
    isAuthResolved: true,
    oxyServices: { http: { getSessionEpoch: () => mockEpoch }, assets: { setPoster: mockPoster } },
    showBottomSheet: mockLibrary,
  }),
  useFileDownloadUrl: (_service: unknown, id?: string) => ({
    url: id ? `fixture/${id}` : undefined,
    loading: false,
  }),
}));
jest.mock('@/lib/accountScope', () => ({
  currentAccountId: () => mockUser?.id,
  subscribeAccount: () => () => {},
}));
jest.mock('@/lib/oxyServices', () => ({
  oxyServices: {
    http: { getSessionEpoch: () => mockEpoch },
    assets: { upload: (...args: unknown[]) => mockUpload(...args) },
  },
}));
jest.mock('@oxy.so/core/logger', () => ({ logger: { warn: jest.fn() } }));
jest.mock('@/lib/navigation/router', () => ({ useRouter: () => mockRouter }));
jest.mock('expo-router', () => ({
  usePreventRemove: (...args: unknown[]) => mockPrevent(...args),
}));
jest.mock('expo-document-picker', () => ({
  getDocumentAsync: (...args: unknown[]) => mockDocument(...args),
}));
jest.mock('expo-video', () => ({ useVideoPlayer: () => mockPlayer }));
jest.mock('@/components/Trust/PostingRestricted', () => ({ PostingRestricted: () => null }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'Button' }));
jest.mock('@oxy.so/bloom/field', () => ({ Field: 'Field' }));
jest.mock('@oxy.so/bloom/screen', () => ({ Screen: 'Screen' }));
jest.mock('@oxy.so/bloom/page-header', () => ({ PageHeader: 'PageHeader' }));
jest.mock('@oxy.so/bloom/loading', () => ({ Loading: 'Loading' }));
jest.mock('@oxy.so/bloom/panel-routing', () => ({ useOptionalPanelRouter: () => null }));
jest.mock('@oxy.so/bloom/select', () => ({ SelectField: 'SelectField' }));
jest.mock('@oxy.so/bloom/stat-bar', () => ({ Meter: 'Meter' }));
jest.mock('@oxy.so/bloom/switch', () => ({ Switch: 'Switch' }));
jest.mock('@oxy.so/bloom/text-field', () => ({ TextFieldInput: 'TextFieldInput' }));
jest.mock('@oxy.so/bloom/textarea', () => ({ Textarea: 'Textarea' }));
jest.mock('@oxy.so/bloom/typography', () => ({ Text: 'Text' }));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: (...args: unknown[]) => mockToast(...args) }));
jest.mock('@/components/common/VideoPlayer', () => 'VideoPlayer');
jest.mock('@/components/Compose/ReplySettingsMenu', () => ({ ReplySettingsMenu: 'Menu' }));
jest.mock('@/hooks/useSupervisionState', () => ({ useSupervisionState: () => mockPolicy }));
jest.mock('@/stores/postsStore', () => ({ usePostsStore: () => mockCreate }));
jest.mock('@/lib/queryClient', () => ({
  queryClient: { invalidateQueries: (...args: unknown[]) => mockInvalidate(...args) },
}));
jest.mock('@/utils/sheet', () => ({ presentSheet: (...args: unknown[]) => mockPresent(...args) }));
jest.mock('@/utils/alerts', () => ({
  confirmDialog: (...args: unknown[]) => mockConfirm(...args),
}));

const document = {
  canceled: false,
  assets: [{ uri: 'file:///clip.mp4', name: 'first-clip.mp4', mimeType: 'video/mp4', size: 1024 }],
};
const uploaded = { file: { id: 'private-file', mime: 'video/mp4', links: [] } };
let tree: ReactTestRenderer;
function field(id: string) {
  return tree.root.findByProps({ testID: `video-upload-${id}` }).props;
}
function control(type: string) {
  return tree.root.find((node) => String(node.type) === type).props;
}
async function press(id: string) {
  await act(async () => {
    field(id).onPress();
  });
}
async function render() {
  await act(async () => tree.update(<VideoUploadRoute />));
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

beforeEach(async () => {
  jest.clearAllMocks();
  mockPolicy = { supervised: false, ready: true, isError: false };
  mockUser = { id: 'viewer' };
  mockEpoch = 1;
  mockDocument.mockResolvedValue(document);
  mockUpload.mockResolvedValue(uploaded);
  mockCreate.mockResolvedValue({ id: 'post' });
  mockPrevent.mockReturnValue(mockRelease);
  await act(async () => {
    tree = create(<VideoUploadRoute />);
  });
});
afterEach(() => act(() => tree.unmount()));

it('uploads once privately and keeps edits, audience and reply controls when selecting the cover', async () => {
  expect(field('publish').disabled).toBe(true);
  await press('choose');
  expect(mockDocument).toHaveBeenCalledWith(
    expect.objectContaining({ type: 'video/*', base64: false }),
  );
  expect(mockUpload).toHaveBeenCalledWith(
    { uri: 'file:///clip.mp4', name: 'first-clip.mp4', type: 'video/mp4' },
    expect.objectContaining({ visibility: 'private' }),
  );
  expect(field('title').value).toBe('first clip');
  expect(control('VideoPlayer')).toMatchObject({ autoPlay: false, src: 'file:///clip.mp4' });
  act(() => {
    control('VideoPlayer').onAspectRatio(9 / 16);
    field('title').onChangeText(' Custom ');
    field('description').onChangeText(' A day ');
    field('audience').onValueChange(PostVisibility.FOLLOWERS_ONLY);
    field('review').onCheckedChange(true);
    field('sensitive').onCheckedChange(true);
    control('Menu').onReplyPermissionChange(['followers']);
    control('Menu').onQuotesDisabledChange(true);
  });
  expect(field('shelf').children).toBe('videoUpload.clips');
  await press('cover');
  expect(mockPlayer.pause).toHaveBeenCalled();
  expect(mockPoster).not.toHaveBeenCalled();
  const confirmation = deferred<{ id: string }>();
  mockCreate.mockReturnValueOnce(confirmation.promise);
  mockPoster.mockRejectedValueOnce(new Error('poster rejected'));
  await act(async () => {
    field('publish').onPress();
    field('publish').onPress();
  });
  expect(mockCreate).toHaveBeenCalledTimes(1);
  expect(mockCreate).toHaveBeenCalledWith(
    expect.objectContaining({
      content: expect.objectContaining({
        title: 'Custom',
        text: 'A day',
        media: [{ id: 'private-file', type: 'video' }],
      }),
      visibility: PostVisibility.FOLLOWERS_ONLY,
      reviewReplies: true,
      quotesDisabled: true,
      replyPermission: ['followers'],
      metadata: { isSensitive: true },
    }),
    { includePost: true },
  );
  expect(mockPoster).not.toHaveBeenCalled();
  await act(async () => {
    field('screen').header.props.onBack();
    confirmation.resolve({ id: 'post' });
  });
  expect(mockConfirm).not.toHaveBeenCalled();
  expect(mockPoster).toHaveBeenCalledWith('private-file', { timeSec: 3.5 });
  expect(mockToast).toHaveBeenCalledWith('videoUpload.coverFailed', { type: 'error' });
  expect(mockRouter.replace).toHaveBeenCalledWith({
    pathname: '/clips',
    params: { postId: 'post', mediaIndex: '0' },
  });
  expect(mockRelease).toHaveBeenCalled();
  await press('publish');
  expect(mockCreate).toHaveBeenCalledTimes(1);
});

it('cancels an upload, ignores its late completion and retries the same file with its edits intact', async () => {
  const first = deferred<typeof uploaded>();
  mockUpload.mockReturnValueOnce(first.promise).mockRejectedValueOnce(new Error('offline'));
  await press('choose');
  const { signal } = mockUpload.mock.calls[0][1];
  act(() => field('title').onChangeText('My title'));
  await press('cancel');
  expect(signal.aborted).toBe(true);
  expect(field('publish').disabled).toBe(true);
  await press('retry');
  await act(async () => {
    first.resolve({ file: { ...uploaded.file, id: 'obsolete' } });
  });
  expect(field('publish').disabled).toBe(true);
  await act(async () => {
    field('retry').onPress();
    field('retry').onPress();
  });
  expect(mockUpload).toHaveBeenCalledTimes(3);
  expect(field('title').value).toBe('My title');
  await press('publish');
  expect(mockCreate).toHaveBeenCalledTimes(1);
  expect(mockCreate.mock.calls[0][0].content.media[0].id).toBe('private-file');
});

it('guards system and header back consistently, cancelling only after a single discard confirmation', async () => {
  mockUpload.mockReturnValueOnce(new Promise(() => {}));
  expect(mockPrevent.mock.calls.at(-1)[0]).toBe(false);
  await press('choose');
  const { signal } = mockUpload.mock.calls[0][1];
  const [enabled, remove] = mockPrevent.mock.calls.at(-1);
  const repeat = jest.fn();
  expect(enabled).toBe(true);
  mockConfirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await act(async () => {
    field('screen').header.props.onBack();
    remove({ repeat });
  });
  expect(mockConfirm).toHaveBeenCalledTimes(1);
  expect(mockRouter.back).not.toHaveBeenCalled();
  expect(signal.aborted).toBe(false);
  await act(async () => {
    remove({ repeat });
    remove({ repeat });
  });
  expect(signal.aborted).toBe(true);
  expect(repeat).toHaveBeenCalledTimes(1);
  expect(mockCreate).not.toHaveBeenCalled();
});

it('requires a fresh supervision decision and keeps a restricted draft private when the restriction lifts', async () => {
  mockPolicy = { ready: false, supervised: false, isError: true };
  await render();
  await press('choose');
  expect(field('publish').disabled).toBe(true);
  await press('publish');
  expect(mockCreate).not.toHaveBeenCalled();
  mockPolicy = { ready: true, supervised: true, isError: false };
  await render();
  expect(field('protected').children).toBe('safety.privatePost');
  expect(tree.root.findAllByProps({ testID: 'video-upload-audience' })).toHaveLength(0);
  mockPolicy = { ...mockPolicy, supervised: false };
  await render();
  expect(field('audience').value).toBe(PostVisibility.PRIVATE);
  await press('publish');
  expect(mockCreate.mock.calls[0][0].visibility).toBe(PostVisibility.PRIVATE);
});

it('accepts only video ids from Oxy, skips the second upload, and never offers a poster for a library file', async () => {
  await press('oxy');
  const picker = mockLibrary.mock.calls[0][0].props;
  expect(picker).toMatchObject({ multiSelect: false, defaultVisibility: 'private' });
  await act(async () => {
    await picker.onSelect({ id: 'image', contentType: 'image/gif' });
    await picker.onSelect({ id: 'https://example.test', contentType: 'video/mp4' });
  });
  expect(field('publish').disabled).toBe(true);
  await act(async () => {
    await picker.onSelect({ id: 'library', contentType: 'video/mp4' });
  });
  expect(mockUpload).not.toHaveBeenCalled();
  expect(control('VideoPlayer').src).toBe('fixture/library');
  act(() => {
    control('VideoPlayer').onAspectRatio(16 / 9);
    field('title').onChangeText('Library');
  });
  expect(field('shelf').children).toBe('videoUpload.watch');
  expect(tree.root.findAllByProps({ testID: 'video-upload-cover' })).toHaveLength(0);
  await press('publish');
  expect(mockRouter.replace).toHaveBeenCalledWith({
    pathname: '/watch/[id]/[mediaIndex]',
    params: { id: 'post', mediaIndex: '0' },
  });
});

it('never retries a lost response automatically and requires explicit consent to post again', async () => {
  mockCreate.mockRejectedValueOnce(new Error('Connection lost'));
  await press('choose');
  await press('publish');
  expect(mockCreate).toHaveBeenCalledTimes(1);
  mockConfirm.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await press('publish');
  expect(mockConfirm).toHaveBeenCalledWith(
    expect.objectContaining({ title: 'videoUpload.unconfirmed' }),
  );
  expect(mockCreate).toHaveBeenCalledTimes(1);
  await press('publish');
  expect(mockCreate).toHaveBeenCalledTimes(2);
  expect(mockUpload).toHaveBeenCalledTimes(1);
});

it('never widens the audience when supervision changes during a retry prompt', async () => {
  mockCreate.mockRejectedValueOnce(new Error('Offline'));
  const confirmation = deferred<boolean>();
  mockConfirm.mockReturnValueOnce(confirmation.promise);
  await press('choose');
  await press('publish');
  await press('publish');
  mockPolicy = { ...mockPolicy, supervised: true };
  await render();
  mockPolicy = { ...mockPolicy, supervised: false };
  await render();
  await act(async () => confirmation.resolve(true));
  expect(mockCreate.mock.calls[1][0].visibility).toBe(PostVisibility.PRIVATE);
});

it('closes the old confirmation and drops the draft when the same user starts a different session', async () => {
  const confirmation = deferred<boolean>();
  mockConfirm.mockReturnValueOnce(confirmation.promise);
  await press('choose');
  await act(async () => field('screen').header.props.onBack());
  const { signal } = mockConfirm.mock.calls[0][0];
  mockEpoch++;
  await render();
  expect(signal.aborted).toBe(true);
  await act(async () => confirmation.resolve(true));
  expect(mockRouter.back).not.toHaveBeenCalled();
  expect(field('publish').disabled).toBe(true);
  expect(tree.root.findAllByProps({ testID: 'video-upload-title' })).toHaveLength(0);
});

it('never falls back to immediate posting when a schedule has expired or requires Mention+', async () => {
  await press('choose');
  await press('schedule');
  const sheet = mockPresent.mock.calls[0][0]({ dismiss: jest.fn() }).props.children.props;
  act(() => sheet.onSelect(new Date(0)));
  await press('publish');
  expect(mockCreate).not.toHaveBeenCalled();
  const date = new Date(Date.now() + 3600000);
  act(() => sheet.onSelect(date));
  mockCreate.mockRejectedValueOnce({
    isAxiosError: true,
    response: { status: 403, data: { code: 'MENTION_PLUS_REQUIRED' } },
  });
  await press('publish');
  expect(mockToast).toHaveBeenCalledWith('videoUpload.scheduleRequiresPlus', { type: 'error' });
  expect(mockRouter.back).not.toHaveBeenCalled();
  await press('publish');
  expect(mockConfirm).not.toHaveBeenCalled();
  expect(mockCreate.mock.calls[1][0]).toMatchObject({
    scheduledFor: date.toISOString(),
    status: 'scheduled',
  });
  expect(mockInvalidate).toHaveBeenCalledWith({
    queryKey: viewerQueryKeys.scheduledPosts('viewer'),
  });
  expect(mockRouter.back).toHaveBeenCalledTimes(1);
  expect(mockRouter.replace).not.toHaveBeenCalled();
});

it('drops a stale picker, cancels transfers and never carries a draft to another account', async () => {
  const picker = deferred<typeof document>();
  mockDocument.mockReturnValueOnce(picker.promise);
  await press('choose');
  mockEpoch++;
  await act(async () => picker.resolve(document));
  expect(mockUpload).not.toHaveBeenCalled();
  mockUpload.mockReturnValueOnce(new Promise(() => {}));
  await press('choose');
  mockUser = { id: 'other' };
  await render();
  expect(mockUpload.mock.calls[0][1].signal.aborted).toBe(true);
  expect(field('publish').disabled).toBe(true);
  expect(tree.root.findAllByProps({ testID: 'video-upload-title' })).toHaveLength(0);
  mockUser = undefined;
  await render();
  expect(tree.root.findAllByProps({ testID: 'video-upload-choose' })).toHaveLength(0);
  expect(mockCreate).not.toHaveBeenCalled();
});

it('does not update a poster or navigate after the posting account changes', async () => {
  const posted = deferred<{ id: string }>();
  mockCreate.mockReturnValueOnce(posted.promise);
  await press('choose');
  act(() => control('VideoPlayer').onAspectRatio(16 / 9));
  await press('cover');
  await press('publish');
  mockUser = { id: 'other' };
  await render();
  await act(async () => posted.resolve({ id: 'post' }));
  expect(mockPoster).not.toHaveBeenCalled();
  expect(mockRouter.replace).not.toHaveBeenCalled();
  expect(mockRouter.back).not.toHaveBeenCalled();
});
