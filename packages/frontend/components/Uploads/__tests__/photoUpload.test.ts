import { uploadLocalMedia, uploadOwner, type LocalCapture } from '../localUpload';
import { isSimplePhoto } from '../preparePhoto';
import { readUploadQuality } from '@/lib/uploadQuality';

let mockViewer: string | null;
let mockEpoch: number;
let mockInputSize: number;
let mockEncodedSize: number;
const mockGet = jest.fn();
const mockAccess = jest.fn();
const mockTransport = jest.fn();
const mockBytes = jest.fn();
const mockClose = jest.fn();
const mockDelete = jest.fn();
const mockGetSize = jest.fn();
const mockManipulate = jest.fn();
const mockRender = jest.fn();
const mockRelease = jest.fn();
const mockReleaseImage = jest.fn();
const mockSave = jest.fn();
jest.mock('@/lib/accountScope', () => ({ currentAccountId: () => mockViewer }));
jest.mock('@/lib/oxyServices', () => ({
  oxyServices: {
    http: { getSessionEpoch: () => mockEpoch },
    appData: { get: (...args: unknown[]) => mockGet(...args) },
    assets: { upload: (...args: unknown[]) => mockTransport(...args) },
  },
}));
jest.mock('@/lib/mentionPlusAccess', () => ({
  readMentionPlusAccess: (...args: unknown[]) => mockAccess(...args),
}));
jest.mock('expo-file-system', () => ({
  File: class {
    readonly uri: string;
    constructor(mockUri: string) {
      this.uri = mockUri;
    }
    get size() {
      return this.uri === 'file:///temporary' ? mockEncodedSize : mockInputSize;
    }
    open() {
      return { readBytes: mockBytes, close: mockClose };
    }
    delete() {
      mockDelete(this.uri);
    }
  },
}));
jest.mock('react-native', () => ({
  Image: {
    getSize: (
      uri: string,
      resolve: (width: number, height: number) => void,
      reject: (error: unknown) => void,
    ) => {
      void mockGetSize(uri).then(
        ({ width, height }: { width: number; height: number }) => resolve(width, height),
        reject,
      );
    },
  },
}));
jest.mock('expo-image-manipulator', () => ({
  ImageManipulator: { manipulate: (...args: unknown[]) => mockManipulate(...args) },
  SaveFormat: { PNG: 'png', JPEG: 'jpeg' },
}));

const capture: LocalCapture = { uri: 'file:///source.jpg', kind: 'image', mimeType: 'image/jpeg' };
const upload = (photo = capture, signal?: AbortSignal) => {
  const owner = uploadOwner();
  if (!owner) throw new Error('Missing owner');
  return uploadLocalMedia(photo, owner, { signal });
};
const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
const jpeg = (meta = '') =>
  Uint8Array.of(255, 216, 255, 224, ...ascii(`JFIF${meta}`), 255, 192, 0, 17, 8, 255, 218);
const png = (meta = '', bits = 8) =>
  Uint8Array.of(
    137,
    80,
    78,
    71,
    13,
    10,
    26,
    10,
    0,
    0,
    0,
    13,
    ...ascii('IHDR'),
    0,
    0,
    10,
    0,
    0,
    0,
    5,
    0,
    bits,
    6,
    ...ascii(`${meta}IDAT`),
  );

beforeEach(() => {
  jest.clearAllMocks();
  mockViewer = 'one';
  mockEpoch = 1;
  mockGet.mockResolvedValue('standard');
  mockAccess.mockResolvedValue(false);
  mockTransport.mockResolvedValue({ file: { id: 'uploaded' } });
  mockBytes.mockResolvedValue(jpeg());
  mockGetSize.mockResolvedValue({ width: 3000, height: 2000 });
  mockInputSize = 900_000;
  mockEncodedSize = 400_000;
  mockManipulate.mockReturnValue({ renderAsync: mockRender, release: mockRelease });
  mockRender.mockResolvedValue({ saveAsync: mockSave, release: mockReleaseImage });
  mockSave.mockResolvedValue({ uri: 'file:///temporary' });
});

it('requires a recognizable still-image header and a bounded start of pixel data', () => {
  expect(isSimplePhoto('image/png', png())).toBe(true);
  expect(isSimplePhoto('image/jpeg', jpeg())).toBe(true);
  for (const header of [
    jpeg('MPF'),
    jpeg('GainMap'),
    jpeg('XMP'),
    jpeg('HDR'),
    jpeg('ICC_PROFILE'),
    jpeg('MotionPhoto'),
    jpeg().slice(0, -1),
    png(),
    Uint8Array.of(255, 216, 255, 216, 255, 218),
  ]) {
    expect(isSimplePhoto('image/jpeg', header)).toBe(false);
  }
  for (const header of [
    png('acTL'),
    png('fcTL'),
    png('cICP'),
    png('mDCv'),
    png('iCCP'),
    png('eXIf'),
    png('', 16),
    png().slice(0, -1),
    jpeg(),
  ]) {
    expect(isSimplePhoto('image/png', header)).toBe(false);
  }
});

it.each([
  ['standard', 1280, 0.8],
  ['hd', 2560, 0.88],
  ['original', 2560, 0.88],
] as const)(
  'applies the existing %s choice to a still photo, respecting Original eligibility',
  async (quality, side, compress) => {
    mockGet.mockResolvedValue(quality);
    expect(await upload()).toEqual({ file: { id: 'uploaded' } });
    expect(mockGet).toHaveBeenCalledWith('mention', 'upload-quality');
    expect(mockAccess).toHaveBeenCalledTimes(quality === 'original' ? 1 : 0);
    if (quality === 'original') expect(mockAccess).toHaveBeenCalledWith(expect.anything(), 'one');
    expect(mockBytes).toHaveBeenCalledWith(32 * 1024);
    expect(mockClose).toHaveBeenCalledTimes(1);
    expect(mockManipulate).toHaveBeenCalledWith(capture.uri, { maxWidth: side, maxHeight: side });
    expect(mockSave).toHaveBeenCalledWith({ format: 'jpeg', compress });
    expect(mockTransport).toHaveBeenCalledWith(
      { uri: 'file:///temporary', type: 'image/jpeg', name: 'photo.jpg' },
      expect.objectContaining({ visibility: 'private' }),
    );
    expect(mockDelete).toHaveBeenCalledWith('file:///temporary');
    expect(mockRelease).toHaveBeenCalledTimes(1);
    expect(mockReleaseImage).toHaveBeenCalledTimes(1);
  },
);

it('preserves transparency, never converts small PNGs, and avoids heavier copies under the size limit', async () => {
  const photo = { ...capture, uri: 'file:///alpha.png', mimeType: 'image/png', name: 'alpha.png' };
  mockBytes.mockResolvedValue(png());
  await upload(photo);
  expect(mockSave).toHaveBeenCalledWith({ format: 'png' });
  mockGetSize.mockResolvedValue({ width: 900, height: 1280 });
  mockInputSize = 1_200_000;
  await upload(photo);
  expect(mockSave).toHaveBeenCalledTimes(1);
  mockBytes.mockResolvedValue(jpeg());
  mockEncodedSize = 1_300_000;
  await upload();
  expect(mockSave).toHaveBeenCalledTimes(2);
  expect(mockTransport).toHaveBeenLastCalledWith(
    expect.objectContaining({ uri: capture.uri }),
    expect.anything(),
  );
  expect(mockDelete).toHaveBeenCalledTimes(2);
  mockInputSize = 1024 * 1024;
  await upload();
  expect(mockSave).toHaveBeenCalledTimes(2);
});

it('does not read a preference for video, animated or unrecognized media', async () => {
  const file = { name: 'example.mp4' } as File;
  await upload({ ...capture, kind: 'video', mimeType: 'video/mp4', file });
  expect(mockTransport).toHaveBeenCalledWith(file, expect.anything());
  for (const mimeType of ['image/webp', 'image/avif', 'image/heic', 'image/gif'])
    await upload({ ...capture, mimeType });
  await upload({ ...capture, uri: 'content://example' });
  expect(mockGet).not.toHaveBeenCalled();
  expect(mockBytes).not.toHaveBeenCalled();
  expect(mockTransport).toHaveBeenCalledTimes(6);
});

it('leaves the source unchanged for absent or unknown choices, entitled Original and unreadable preferences', async () => {
  for (const choice of [null, undefined, 'ultra', { value: 'standard' }]) {
    mockGet.mockResolvedValueOnce(choice);
    expect(await readUploadQuality()).toBeNull();
  }
  mockAccess.mockResolvedValueOnce(true);
  mockGet.mockResolvedValueOnce('original');
  await upload();
  mockGet.mockRejectedValueOnce(new Error('offline'));
  await upload();
  mockGet.mockResolvedValueOnce(null);
  await upload();
  expect(mockBytes).not.toHaveBeenCalled();
  expect(mockTransport).toHaveBeenCalledTimes(3);
  for (const [file] of mockTransport.mock.calls) expect(file.uri).toBe(capture.uri);
});

it('preserves small, unrecognized and unreadable files, and releases decoded images after local errors', async () => {
  mockInputSize = 1024;
  await upload();
  expect(mockBytes).not.toHaveBeenCalled();
  mockInputSize = 200_000;
  mockBytes.mockRejectedValueOnce(new Error('read error')).mockResolvedValueOnce(jpeg('HDR'));
  await upload();
  await upload();
  expect(mockClose).toHaveBeenCalledTimes(2);
  expect(mockManipulate).not.toHaveBeenCalled();
  mockSave
    .mockRejectedValueOnce(new Error('encoder unavailable'))
    .mockResolvedValueOnce({ uri: capture.uri });
  await upload();
  await upload();
  expect(mockReleaseImage).toHaveBeenCalledTimes(2);
  expect(mockRelease).toHaveBeenCalledTimes(2);
  expect(mockDelete).not.toHaveBeenCalled();
  for (const [file] of mockTransport.mock.calls) expect(file.uri).toBe(capture.uri);
});

it('never retries an upload on a transport failure and removes the temporary copy', async () => {
  mockTransport.mockRejectedValueOnce(new Error('upload failed'));
  await expect(upload()).rejects.toThrow('upload failed');
  expect(mockTransport).toHaveBeenCalledTimes(1);
  expect(mockDelete).toHaveBeenCalledWith('file:///temporary');
});

it('stops before transfer after a session change or cancellation, even after saving the copy', async () => {
  mockGet.mockImplementationOnce(async () => {
    mockEpoch++;
    return 'original';
  });
  expect(await upload()).toBeUndefined();
  expect(mockAccess).not.toHaveBeenCalled();
  mockBytes.mockImplementationOnce(async () => {
    mockViewer = 'two';
    return jpeg();
  });
  expect(await upload()).toBeUndefined();
  expect(mockManipulate).not.toHaveBeenCalled();
  const controller = new AbortController();
  mockSave.mockImplementationOnce(async () => {
    controller.abort();
    return { uri: 'file:///temporary' };
  });
  expect(await upload(capture, controller.signal)).toBeUndefined();
  expect(mockDelete).toHaveBeenCalledWith('file:///temporary');
  expect(mockTransport).not.toHaveBeenCalled();
  mockViewer = null;
  expect(uploadOwner()).toBeNull();
});
