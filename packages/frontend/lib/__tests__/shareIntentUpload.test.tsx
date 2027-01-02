import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { ImperativeRouter } from 'expo-router';
import { useShareIntentRouter } from '../shareIntent.native';

const mockReset = jest.fn();
const mockPush = jest.fn();
const mockPending = jest.fn();
const mockTransport = jest.fn();
const mockPrepare = jest.fn();
const mockRelease = jest.fn();
let mockViewer: string | null;
let mockIntent: {
  text?: string;
  webUrl?: string;
  files?: { path: string; fileName?: string; mimeType: string }[];
};
jest.mock('expo-share-intent', () => ({
  useShareIntent: () => ({
    hasShareIntent: true,
    shareIntent: mockIntent,
    resetShareIntent: mockReset,
  }),
}));
jest.mock('@/utils/pendingShareMedia', () => ({
  setPendingShareMedia: (...args: unknown[]) => mockPending(...args),
}));
jest.mock('@oxy.so/core/logger', () => ({ logger: { warn: jest.fn() } }));
jest.mock('@/lib/accountScope', () => ({ currentAccountId: () => mockViewer }));
jest.mock('@/lib/oxyServices', () => ({
  oxyServices: {
    http: { getSessionEpoch: () => 1 },
    assets: { upload: (...args: unknown[]) => mockTransport(...args) },
  },
}));
jest.mock('@/components/Uploads/preparePhoto', () => ({
  preparePhoto: (...args: unknown[]) => mockPrepare(...args),
}));

const router = { push: mockPush } as unknown as ImperativeRouter;
const photo = { path: 'file:///source.jpg', fileName: 'source.jpg', mimeType: 'image/jpeg' };
const video = { path: 'file:///clip.mp4', mimeType: 'video/mp4' };
const temp = { uri: 'file:///temp.jpg', name: 'source.jpg', type: 'image/jpeg' };
let tree: ReactTestRenderer;
function Harness() {
  useShareIntentRouter({ router });
  return null;
}
async function mount() {
  await act(async () => {
    tree = create(<Harness />);
  });
}
beforeEach(() => {
  jest.clearAllMocks();
  mockViewer = 'one';
  mockIntent = { text: '  example ', files: [photo, video] };
  mockPrepare.mockResolvedValue({ file: temp, release: mockRelease });
  mockTransport.mockResolvedValue({ file: { id: 'clip', mime: 'video/mp4' } });
});
afterEach(() => {
  act(() => tree?.unmount());
});

test('shares local photos via the same private preparation as the camera and keeps videos intact', async () => {
  mockTransport.mockResolvedValueOnce({ file: { id: 'still', contentType: 'image/jpeg' } });
  await mount();
  expect(mockPrepare).toHaveBeenCalledTimes(1);
  expect(mockPrepare).toHaveBeenCalledWith(
    { uri: photo.path, name: photo.fileName, mimeType: photo.mimeType, kind: 'image' },
    'one',
    expect.any(Function),
  );
  expect(mockTransport).toHaveBeenNthCalledWith(1, temp, { visibility: 'private' });
  expect(mockTransport).toHaveBeenNthCalledWith(
    2,
    { uri: video.path, name: 'clip.mp4', type: 'video/mp4' },
    { visibility: 'private' },
  );
  expect(mockRelease).toHaveBeenCalledTimes(1);
  expect(mockPending).toHaveBeenCalledWith([
    { id: 'still', contentType: 'image/jpeg' },
    { id: 'clip', contentType: 'video/mp4' },
  ]);
  expect(mockPush).toHaveBeenCalledWith({ pathname: '/compose', params: { text: 'example' } });
  expect(mockReset).toHaveBeenCalledTimes(1);
});

test('never hands the next account a previous share or starts the remaining uploads', async () => {
  mockTransport.mockImplementationOnce(async () => {
    mockViewer = 'two';
    return { file: { id: 'stale' } };
  });
  await mount();
  expect(mockTransport).toHaveBeenCalledTimes(1);
  expect(mockRelease).toHaveBeenCalledTimes(1);
  expect(mockPending).not.toHaveBeenCalled();
  expect(mockPush).not.toHaveBeenCalled();
  expect(mockReset).toHaveBeenCalledTimes(1);
});

test('shares plain text without reading a preference or requiring media and drops unauthenticated files', async () => {
  mockViewer = null;
  await mount();
  expect(mockTransport).not.toHaveBeenCalled();
  expect(mockPush).not.toHaveBeenCalled();
  mockIntent = { text: ' hello ', webUrl: 'https://example.invalid' };
  await act(async () => tree.update(<Harness />));
  expect(mockPrepare).not.toHaveBeenCalled();
  expect(mockPush).toHaveBeenCalledWith({
    pathname: '/compose',
    params: { text: 'hello', url: 'https://example.invalid' },
  });
});

test('limits a share to four files, drops non-media, and never retries failed uploads', async () => {
  mockIntent = {
    files: [{ path: 'file:///a', mimeType: 'text/plain' }, photo, video, video, video, video],
  };
  mockTransport.mockRejectedValue(new Error('transport'));
  await mount();
  expect(mockTransport).toHaveBeenCalledTimes(4);
  expect(mockPending).not.toHaveBeenCalled();
  expect(mockPush).not.toHaveBeenCalled();
  expect(mockReset).toHaveBeenCalledTimes(1);
});
