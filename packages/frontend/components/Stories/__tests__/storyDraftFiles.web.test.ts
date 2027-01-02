import { copyStoryFiles, openStoryFiles, removeStoryFiles } from '../storyDraftFiles.web';

const writer = {
  write: jest.fn(async (_blob: Blob) => {}),
  close: jest.fn(async () => {}),
  abort: jest.fn(async () => {}),
};
const file = {
  getFile: jest.fn(async () => ({ size: 5 })),
  createWritable: jest.fn(async () => writer),
};
const directory = { getFileHandle: jest.fn(async () => file) };
const root = { getDirectoryHandle: jest.fn(async () => directory), removeEntry: jest.fn() };
const objectURL = jest.fn(() => 'blob:local');
const revoke = jest.fn();
const request = jest.fn(async () => ({ ok: true, blob: async () => ({ size: 5 }) }));

function replace(target: object, key: string, value: unknown) {
  const descriptor = Object.getOwnPropertyDescriptor(target, key);
  Object.defineProperty(target, key, { value, configurable: true });
  return () => {
    if (descriptor) Object.defineProperty(target, key, descriptor);
    else Reflect.deleteProperty(target, key);
  };
}

const restore: Array<() => void> = [];
beforeAll(() => {
  restore.push(
    replace(globalThis, 'navigator', { storage: { getDirectory: async () => root } }),
    replace(globalThis, 'fetch', request),
    replace(URL, 'createObjectURL', objectURL),
    replace(URL, 'revokeObjectURL', revoke),
  );
});
afterAll(() => {
  for (const reset of restore) reset();
});
beforeEach(() => {
  jest.clearAllMocks();
});

const image = { path: 'media.png', uri: 'data:image/png;base64,aW1hZ2U=' };
it('writes binary media to the origin private directory, releases previews and retires the revision', async () => {
  await copyStoryFiles('revision', [image], () => {});
  expect(root.getDirectoryHandle).toHaveBeenCalledWith('revision', { create: true });
  expect(request).toHaveBeenCalledWith(image.uri);
  expect(writer.write).toHaveBeenCalledWith({ size: 5 });
  expect(writer.close).toHaveBeenCalledTimes(1);
  const opened = await openStoryFiles('revision', [image.path]);
  expect(opened.urls).toEqual(['blob:local']);
  opened.release();
  opened.release();
  expect(revoke).toHaveBeenCalledTimes(1);
  await removeStoryFiles('revision');
  expect(root.removeEntry).toHaveBeenCalledWith('revision', { recursive: true });
});

it('never fetches remote content or commits an interrupted write', async () => {
  const url = { ...image, uri: 'https://example.invalid/other' };
  await expect(copyStoryFiles('revision', [url], () => {})).rejects.toThrow();
  expect(request).not.toHaveBeenCalled();
  writer.write.mockRejectedValueOnce(new Error('quota'));
  await expect(copyStoryFiles('revision', [image], () => {})).rejects.toThrow('quota');
  expect(writer.abort).toHaveBeenCalledTimes(1);
  expect(writer.close).not.toHaveBeenCalled();
});

it('releases earlier blobs if a later layer is missing', async () => {
  file.getFile.mockResolvedValueOnce({ size: 5 }).mockResolvedValueOnce({ size: 0 });
  await expect(openStoryFiles('revision', [image.path, 'photo-1.png'])).rejects.toThrow();
  expect(revoke).toHaveBeenCalledWith('blob:local');
});
