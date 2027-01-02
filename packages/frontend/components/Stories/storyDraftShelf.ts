import {
  MAX_STORY_OVERLAYS,
  MAX_STORY_TEXT_LENGTH,
  STORY_OVERLAY_KINDS,
} from '@mention/shared-types/story';
import type { LocalCapture } from '@/components/Camera/useCaptureUpload';
import { currentAccountId } from '@/lib/accountScope';
import { viewerStorageKey } from '@/lib/viewerQueryKeys';
import { draftMutationQueue } from '@/utils/draftMutationQueue';
import { createDraftId, DraftConflictError } from '@/utils/draftSession';
import { Storage } from '@/utils/storage';
import { backgrounds, validStorySticker, type StoryCapture } from './storyDraft';
import type { StoryStickerDraft } from './StoryMedia';
import type { DraftLayer } from './storyLayerDraft';
import { copyStoryFiles, openStoryFiles, removeStoryFiles } from './storyDraftFiles';

// A single, device-local slot. Never persist a hydrated post, private
// response, audience decision, upload handle or the reader's sticker state.
export interface LocalStory {
  words: string;
  color: number;
  media?: StoryCapture;
  layers: DraftLayer[];
  sticker?: StoryStickerDraft;
}

export interface SavedStory extends LocalStory {
  revision: string;
  release: () => void;
}

interface RecordV1 {
  version: 1;
  viewer: string;
  revision: string;
  value: LocalStory;
}

interface Owner {
  viewer: string;
  current: () => boolean;
}

function assertOwner({ viewer, current }: Owner) {
  if (!viewer || viewer !== currentAccountId() || !current())
    throw new Error('Story editor closed');
}

const key = (viewer: string) => viewerStorageKey('mention.story-draft.v1', viewer);
const directory = (viewer: string, revision: string) =>
  `story-${encodeURIComponent(viewer)}-${revision}`;

async function read(owner: Owner) {
  assertOwner(owner);
  const stored = await Storage.getStrict<RecordV1>(key(owner.viewer));
  assertOwner(owner);
  if (!stored.found) return null;
  const record = stored.value;
  if (
    record?.version !== 1 ||
    record.viewer !== owner.viewer ||
    typeof record.revision !== 'string' ||
    !/^draft_\d+_[a-z0-9]*$/.test(record.revision)
  )
    throw new Error('Invalid story draft');
  return record;
}

export function storyDraftRevision(owner: Owner) {
  return draftMutationQueue.run(owner.viewer, async () => (await read(owner))?.revision ?? null);
}

function snapshot(value: LocalStory, resolve: (path: string, uri: string) => string): LocalStory {
  const { words, color, media, layers, sticker } = value;
  if (
    typeof words !== 'string' ||
    words.length > MAX_STORY_TEXT_LENGTH ||
    !Number.isInteger(color) ||
    !backgrounds[color] ||
    !Array.isArray(layers) ||
    layers.length > MAX_STORY_OVERLAYS ||
    (media && media.fit !== 'cover' && media.fit !== 'contain') ||
    (sticker && !validStorySticker(sticker))
  )
    throw new Error('Invalid story draft');

  // Rebuild filenames from type and order. Never open an arbitrary URI from storage.
  function file({ kind, mimeType, uri }: LocalCapture, slot: string) {
    const match = /^(image|video)\/([a-z0-9.+-]+)$/i.exec(mimeType);
    if (!match || match[1] !== kind) throw new Error('Invalid story file type');
    const ext = match[2] === 'quicktime' ? 'mov' : match[2];
    return { kind, mimeType, uri: resolve(`${slot}.${ext}`, uri) };
  }

  return {
    words,
    color,
    media: media && {
      ...file(media, 'media'),
      fit: media.fit,
      width: media.width,
      height: media.height,
      duration: media.duration,
    },
    // A shared answer is already the editable question layer. If the author
    // removed that layer, do not save a hidden copy of the answer.
    sticker:
      sticker?.kind === 'add_yours'
        ? { kind: sticker.kind, overlayId: sticker.overlayId, prompt: sticker.prompt }
        : undefined,
    layers: layers.map(({ capture, state: _state, ...layer }, index) => {
      if (
        !STORY_OVERLAY_KINDS.includes(layer.kind) ||
        !layer.id ||
        ![layer.x, layer.y, layer.rotation, layer.scale ?? 1].every(Number.isFinite) ||
        (capture && (layer.kind !== 'photo' || capture.kind !== 'image')) ||
        [
          layer.videoUrl,
          layer.music?.coverUrl,
          layer.music?.previewUrl,
          capture ? null : layer.image,
        ].some((url) => url != null && !url.startsWith('https://'))
      )
        throw new Error('Invalid story layer');
      if (!capture) return layer;
      const photo = file(capture, `photo-${index}`);
      return { ...layer, capture: photo, image: photo.uri };
    }),
  };
}

export function openStoryDraft(owner: Owner, revision: string) {
  return draftMutationQueue.run(owner.viewer, async (): Promise<SavedStory> => {
    const record = await read(owner);
    if (record?.revision !== revision) throw new DraftConflictError();
    const paths: string[] = [];
    const value = snapshot(record.value, (path, uri) => {
      if (uri !== path) throw new Error('Invalid story file');
      paths.push(path);
      return path;
    });
    const { urls, release } = await openStoryFiles(directory(owner.viewer, revision), paths);
    try {
      assertOwner(owner);
      let i = 0;
      return { ...snapshot(value, () => urls[i++]), revision, release };
    } catch (error) {
      release();
      throw error;
    }
  });
}

// A failed cleanup cannot undo a committed pointer change or a publication.
async function retire(viewer: string, revision: string) {
  await removeStoryFiles(directory(viewer, revision)).catch(() => {});
}

export function saveStoryDraft(owner: Owner, expected: string | null, value: LocalStory) {
  const { viewer } = owner;
  return draftMutationQueue.run(viewer, async () => {
    const previous = await read(owner);
    if ((previous?.revision ?? null) !== expected) throw new DraftConflictError();
    const revision = createDraftId();
    if (revision === expected) throw new DraftConflictError();
    const files: { path: string; uri: string }[] = [];
    const draft = snapshot(value, (path, uri) => {
      files.push({ path, uri });
      return path;
    });

    // Stage the full new revision before replacing the pointer. Picker caches
    // can expire immediately after this editor closes.
    try {
      if (files.length)
        await copyStoryFiles(directory(viewer, revision), files, () => assertOwner(owner));
      assertOwner(owner);
      if (
        !(await Storage.set<RecordV1>(key(viewer), { version: 1, viewer, revision, value: draft }))
      )
        throw new Error('Story draft was not saved');
    } catch (error) {
      if (files.length) await retire(viewer, revision);
      throw error;
    }
    if (previous) await retire(viewer, previous.revision);
    return revision;
  });
}

export function deleteStoryDraft(owner: Owner, revision: string) {
  const { viewer } = owner;
  return draftMutationQueue.run(viewer, async () => {
    const previous = await read(owner);
    if (previous?.revision !== revision) throw new DraftConflictError();
    assertOwner(owner);
    if (!(await Storage.remove(key(viewer)))) throw new Error('Story draft was not deleted');
    await retire(viewer, revision);
  });
}
