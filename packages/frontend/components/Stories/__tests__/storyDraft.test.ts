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

it('places text separately below a shared answer, with no identity or preview keys on the wire', () => {
  const sticker = {
    kind: 'answer',
    question: ' Your day? ',
    answer: ' Good! ',
    profileId: 'private',
  } as const;
  const draft = { ...empty, sticker, words: ' Mine too ' };
  const question = {
    kind: 'question',
    x: 0.5,
    y: 0.45,
    text: 'Your day?',
    question: { answer: 'Good!' },
  };
  const caption = { kind: 'text', x: 0.5, y: 0.75, text: 'Mine too' };
  expect(storyPreview(draft).overlays).toEqual([
    { ...question, id: 'answer', rotation: 0 },
    { ...caption, id: 'caption', rotation: 0 },
  ]);
  const body = storyRequest(draft, 'everyone');
  expect(body?.overlays).toEqual([question, caption]);
  expect(body?.text).toBeUndefined();
  expect(body?.respondsTo).toBeUndefined();
});

it.each([
  { kind: 'answer' as const, question: '', answer: 'ok' },
  { kind: 'answer' as const, question: 'x'.repeat(81), answer: 'ok' },
  { kind: 'answer' as const, question: 'why?', answer: 'x'.repeat(201) },
  { kind: 'add_yours' as const, overlayId: ' ', prompt: 'Your view' },
  { kind: 'add_yours' as const, overlayId: 'valid', prompt: '' },
])('rejects malformed $kind payloads rather than dropping the original context', (sticker) => {
  expect(storyRequest({ ...empty, sticker, words: 'A note' }, 'close_friends')).toBeUndefined();
});

it('cannot attach either sticker context to a shared post', () => {
  const post = { id: 'post', metadata: { visibility: 'public' }, content: {} } as HydratedPost;
  const sticker = { kind: 'answer', question: 'Where?', answer: 'Here' } as const;
  expect(storyRequest({ ...empty, post, sticker }, 'everyone')).toBeUndefined();
});

test('retains a browser photo for bounded type checks without changing the video handoff', () => {
  const file = { name: 'photo.png' } as File;
  expect(gallery({ type: 'image', mimeType: 'image/png', uri: 'blob:photo', file })?.file).toBe(
    file,
  );
  expect(
    gallery({ type: 'video', mimeType: 'video/mp4', uri: 'blob:movie', file })?.file,
  ).toBeUndefined();
});
