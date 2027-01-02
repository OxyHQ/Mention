import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { Storage } from '@/utils/storage';
import { DraftConflictError } from '@/utils/draftSession';
import {
  deleteStoryDraft,
  openStoryDraft,
  saveStoryDraft,
  storyDraftRevision,
  type LocalStory,
} from '../storyDraftShelf';

const mockFiles = new Map<string, string>();
const mockDirectories = new Set<string>();
let mockRoot = 'file:///app/documents';
const mockCopy = jest.fn(async (source: string, target: string) => {
  const content = mockFiles.get(source);
  if (content === undefined) throw new Error('not found');
  mockFiles.set(target, content);
});
jest.mock('expo-file-system', () => ({
  Paths: {
    get document() {
      return mockRoot;
    },
  },
  Directory: class {
    uri: string;
    constructor(root: string, name: string) {
      this.uri = `${root}/${name}`;
    }
    get exists() {
      return mockDirectories.has(this.uri);
    }
    create() {
      mockDirectories.add(this.uri);
    }
    delete() {
      mockDirectories.delete(this.uri);
      for (const key of mockFiles.keys()) if (key.startsWith(`${this.uri}/`)) mockFiles.delete(key);
    }
  },
  File: class {
    uri: string;
    constructor(parent: string | { uri: string }, name?: string) {
      this.uri = typeof parent === 'string' ? parent : `${parent.uri}/${name}`;
    }
    get exists() {
      return mockFiles.has(this.uri);
    }
    get size() {
      return mockFiles.get(this.uri)?.length ?? 0;
    }
    copy(target: { uri: string }) {
      return mockCopy(this.uri, target.uri);
    }
  },
}));
jest.mock('@/utils/storage', () => ({
  Storage: { getStrict: jest.fn(), set: jest.fn(), remove: jest.fn() },
}));

const local = new Map<string, string>();
const me = { viewer: 'me', current: () => true };
const them = { viewer: 'someone-else', current: () => true };
const media = {
  kind: 'image',
  mimeType: 'image/jpeg',
  uri: 'content://picker/camera',
  fit: 'cover',
} as const;
const capture = { kind: 'image', mimeType: 'image/png', uri: 'file:///cache/sticker.png' } as const;
const story: LocalStory = {
  words: 'Sunset',
  color: 2,
  media,
  layers: [
    {
      id: 'photo',
      kind: 'photo',
      x: 0.4,
      y: 0.7,
      rotation: 345,
      capture,
      image: capture.uri,
      photo: { frame: 'polaroid' },
    },
    {
      id: 'drawing',
      kind: 'drawing',
      x: 0.5,
      y: 0.5,
      rotation: 0,
      drawing: {
        strokes: [{ tool: 'pen', color: '#ff0000', width: 0.02, points: [0.12, 0.2, 0.3, 0.4] }],
      },
    },
  ],
};
beforeEach(() => {
  jest.clearAllMocks();
  signInAs(me.viewer);
  mockRoot = 'file:///app/documents';
  mockFiles.clear();
  mockDirectories.clear();
  mockFiles.set(media.uri, 'image');
  mockFiles.set(capture.uri, 'sticker');
  local.clear();
  jest
    .mocked(Storage.getStrict)
    .mockImplementation(async (key) =>
      local.has(key) ? { found: true, value: JSON.parse(local.get(key) ?? '') } : { found: false },
    );
  jest.mocked(Storage.set).mockImplementation(async (key, record) => {
    local.set(key, JSON.stringify(record));
    return true;
  });
  jest.mocked(Storage.remove).mockImplementation(async (key) => local.delete(key));
});
afterEach(signOutForTests);

it('rebuilds both file URIs after picker eviction and a sandbox move, then removes just its private copies', async () => {
  const id = await saveStoryDraft(me, null, story);
  expect([...local.values()][0]).not.toMatch(/file:|content:|cache/);
  mockFiles.delete(media.uri);
  mockFiles.delete(capture.uri);
  const previousRoot = mockRoot;
  mockRoot = 'file:///upgrade/documents';
  for (const dir of [...mockDirectories]) {
    mockDirectories.delete(dir);
    mockDirectories.add(dir.replace(previousRoot, mockRoot));
  }
  for (const [path, content] of [...mockFiles]) {
    mockFiles.delete(path);
    mockFiles.set(path.replace(previousRoot, mockRoot), content);
  }
  const reopened = await openStoryDraft(me, id);
  expect(mockFiles.get(reopened.media?.uri ?? '')).toBe('image');
  expect(mockFiles.get(reopened.layers[0].image ?? '')).toBe('sticker');
  expect(reopened.layers[0].image).toBe(reopened.layers[0].capture?.uri);
  expect(reopened.layers[1]).toEqual(story.layers[1]);
  const edited = await saveStoryDraft(me, id, { ...reopened, words: 'Updated' });
  expect(mockDirectories.size).toBe(1);
  expect((await openStoryDraft(me, edited)).words).toBe('Updated');
  await deleteStoryDraft(me, edited);
  expect(mockFiles.size).toBe(0);
  expect(mockDirectories.size).toBe(0);
});

it.each(['file', 'metadata', 'account'])(
  'retains the old media and cleans staging on a %s failure',
  async (failure) => {
    const id = await saveStoryDraft(me, null, story);
    const before = new Map(mockFiles);
    if (failure === 'file') mockFiles.delete(capture.uri);
    if (failure === 'metadata') jest.mocked(Storage.set).mockResolvedValueOnce(false);
    if (failure === 'account')
      mockCopy.mockImplementationOnce(async (source, target) => {
        mockFiles.set(target, mockFiles.get(source) ?? '');
        signInAs(them.viewer);
      });
    await expect(saveStoryDraft(me, id, { ...story, words: 'Interrupted' })).rejects.toThrow();
    signInAs(me.viewer);
    expect((await openStoryDraft(me, id)).words).toBe('Sunset');
    expect(mockDirectories.size).toBe(1);
    if (failure === 'file') before.delete(capture.uri);
    expect(mockFiles).toEqual(before);
  },
);

it('serializes writes and never lets an old revision replace or delete its successor', async () => {
  const first = saveStoryDraft(me, null, story);
  const second = saveStoryDraft(me, null, story);
  const id = await first;
  await expect(second).rejects.toThrow(DraftConflictError);
  const latest = await saveStoryDraft(me, id, { ...story, words: 'Latest' });
  await expect(deleteStoryDraft(me, id)).rejects.toThrow(DraftConflictError);
  await expect(openStoryDraft(me, id)).rejects.toThrow(DraftConflictError);
  expect(await storyDraftRevision(me)).toBe(latest);
  expect(mockDirectories.size).toBe(1);
});

it('isolates accounts, requires an active owner and rejects a copied manifest', async () => {
  const id = await saveStoryDraft(me, null, story);
  const original = [...local.values()][0];
  signInAs(them.viewer);
  expect(await storyDraftRevision(them)).toBeNull();
  await expect(openStoryDraft(me, id)).rejects.toThrow();
  await expect(saveStoryDraft(me, id, story)).rejects.toThrow();
  await expect(deleteStoryDraft(me, id)).rejects.toThrow();
  await saveStoryDraft(them, null, { words: 'Mine', color: 1, layers: [] });
  const key = [...local.keys()][1];
  local.set(key, original);
  await expect(storyDraftRevision(them)).rejects.toThrow();
  signInAs(me.viewer);
  expect((await openStoryDraft(me, id)).words).toBe('Sunset');
});

it('does not open an injected path, a missing attachment or a remote picker URL', async () => {
  const id = await saveStoryDraft(me, null, story);
  const [key, original] = [...local.entries()][0];
  const forged = JSON.parse(original);
  forged.value.layers[0].capture.uri = 'file:///outside/secrets';
  local.set(key, JSON.stringify(forged));
  await expect(openStoryDraft(me, id)).rejects.toThrow();
  local.set(key, original);
  const opened = await openStoryDraft(me, id);
  mockFiles.delete(opened.layers[0].capture?.uri ?? '');
  await expect(openStoryDraft(me, id)).rejects.toThrow();
  const unsafe = { ...story, media: { ...media, uri: 'https://example.invalid/picker.jpg' } };
  await expect(saveStoryDraft(me, id, unsafe)).rejects.toThrow();
  expect(local.get(key)).toBe(original);
  expect(mockCopy).toHaveBeenCalledTimes(2);
});
