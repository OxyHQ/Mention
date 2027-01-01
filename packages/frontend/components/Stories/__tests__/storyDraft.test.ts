import type { ImagePickerAsset } from 'expo-image-picker';
import type { HydratedPost } from '@mention/shared-types/post';
import { MAX_STORY_TEXT_LENGTH } from '@mention/shared-types/story';
import { backgrounds, galleryCapture, storyPreview, storyRequest } from '../storyDraft';
import { storyContent } from '../tray';

const empty = { words: '', colors: backgrounds[0] };
const gallery = (asset: Partial<ImagePickerAsset>) =>
  galleryCapture({ uri: 'file:///image', width: 0, height: 0, ...asset });

it('rejects empty or oversized words and accepts the wire limit', () => {
  const words = 'a'.repeat(MAX_STORY_TEXT_LENGTH);
  expect(storyRequest(empty, 'everyone')).toBeUndefined();
  expect(storyRequest({ ...empty, words }, 'everyone')?.text).toHaveLength(MAX_STORY_TEXT_LENGTH);
  expect(storyRequest({ ...empty, words: `${words}x` }, 'everyone')).toBeUndefined();
});

it('only accepts local pictures and videos with valid optional dimensions and duration', () => {
  expect(gallery({})).toBeUndefined();
  expect(gallery({ mimeType: 'audio/mpeg' })).toBeUndefined();
  expect(gallery({ type: 'image', uri: '' })).toBeUndefined();
  expect(gallery({ type: 'image', uri: 'https://media.test/image' })).toBeUndefined();
  const video = gallery({ mimeType: 'video/mp4', width: -1, height: 480, duration: Infinity });
  expect(video).toMatchObject({
    kind: 'video',
    width: undefined,
    height: 480,
    duration: undefined,
  });
  const media = gallery({ type: 'image', mimeType: 'image/png' });
  for (const invalid of [
    undefined,
    '',
    'file:///image',
    'https://media.test/photo',
    '/tmp/photo',
  ]) {
    expect(storyRequest({ ...empty, media }, 'everyone', invalid)).toBeUndefined();
  }
  expect(storyRequest({ ...empty, media }, 'everyone', 'file-id')).toMatchObject({
    kind: 'image',
    mediaId: 'file-id',
    fit: 'contain',
  });
});

it('never republishes a private post or a post with an unrelated upload', () => {
  const post = { id: 'p', metadata: { visibility: 'private' }, content: {} } as HydratedPost;
  expect(storyRequest({ ...empty, post }, 'everyone')).toBeUndefined();
  expect(storyContent(storyPreview({ ...empty, post }))).toEqual({ kind: 'unavailable' });
  const publicPost = {
    ...post,
    metadata: { ...post.metadata, visibility: 'public' },
  } as HydratedPost;
  const media = gallery({ type: 'image' });
  expect(storyRequest({ ...empty, post: publicPost, media }, 'everyone', 'file')).toBeUndefined();
});

it('keeps the first video and the viewer’s withholding rules in the shared preview', () => {
  const post = {
    id: 'p',
    metadata: { visibility: 'public' },
    content: {
      text: 'a'.repeat(350),
      media: [
        { type: 'image', url: 'https://media.test/still' },
        { type: 'video', url: 'https://media.test/video', withheld: true },
      ],
    },
  } as HydratedPost;
  const preview = storyPreview({ ...empty, post });
  expect(preview.sharedPost?.text).toHaveLength(280);
  expect(preview.sharedPost?.media?.type).toBe('video');
  expect(storyContent(preview)).toEqual({ kind: 'unavailable' });
});
