import { COMMUNITY_POST_TITLE_MAX_LENGTH } from '@mention/shared-types/community';
import {
  MAX_POST_TEXT_LENGTH,
  PostVisibility,
  type HydratedPost,
  type MediaItem,
} from '@mention/shared-types/post';
import {
  blankVideo,
  canPublishVideo,
  opensInClips,
  pickedVideo,
  videoDestination,
  videoRequest,
  videoTitle,
} from '../videoUploadDraft';

const title = 'A short film';
const draft = { ...blankVideo, title };

it('suggests an editable file title, bounds both fields and waits for a confirmed file id', () => {
  expect(videoTitle('A_short-film.mp4')).toBe(title);
  expect(videoTitle('A.v2.webm')).toBe('A.v2');
  expect(videoTitle('.short')).toBe('.short');
  expect(videoTitle('x'.repeat(500))).toHaveLength(COMMUNITY_POST_TITLE_MAX_LENGTH);
  expect(canPublishVideo(draft)).toBe(false);
  expect(canPublishVideo(draft, ' ')).toBe(false);
  expect(canPublishVideo({ ...draft, title: ' ' }, 'file')).toBe(false);
  expect(
    canPublishVideo({ ...draft, title: 'a'.repeat(COMMUNITY_POST_TITLE_MAX_LENGTH + 1) }, 'file'),
  ).toBe(false);
  expect(
    canPublishVideo({ ...draft, description: 'a'.repeat(MAX_POST_TEXT_LENGTH + 1) }, 'file'),
  ).toBe(false);
  expect(canPublishVideo(draft, 'file')).toBe(true);
});

it('does not upload unreadable or non-video selections', () => {
  const file = {
    name: 'video.mp4',
    uri: 'file:///capture.mp4',
    mimeType: 'video/mp4',
    lastModified: 1,
  };
  expect(pickedVideo(file)).toMatchObject({ kind: 'video', mimeType: file.mimeType });
  expect(pickedVideo({ ...file, size: 0 })).toBeUndefined();
  expect(pickedVideo({ ...file, uri: '' })).toBeUndefined();
  expect(pickedVideo({ ...file, mimeType: 'image/gif' })).toBeUndefined();
});

it.each([PostVisibility.PUBLIC, PostVisibility.FOLLOWERS_ONLY, PostVisibility.PRIVATE] as const)(
  'preserves %s unless supervision requires a narrower audience',
  (visibility) => {
    const details = { ...draft, visibility };
    expect(videoRequest('media', details, false, null)).toEqual({
      visibility,
      content: {
        title,
        text: '',
        media: [{ id: 'media', type: 'video' }],
        attachments: [{ id: 'media', type: 'media', mediaType: 'video' }],
      },
      hashtags: [],
      mentions: [],
      replyPermission: ['anyone'],
      reviewReplies: false,
      quotesDisabled: false,
    });
    expect(videoRequest('media', details, true, null).visibility).toBe('private');
  },
);

it('keeps the exact chosen schedule, sensitive flag, review and quote settings', () => {
  const date = new Date('2041-04-01T11:30:00.000Z');
  expect(
    videoRequest(
      'file',
      {
        ...draft,
        title: '  Caption  ',
        description: '  Chapters  ',
        sensitive: true,
        replyPermission: ['followers', 'mentioned'],
        reviewReplies: true,
        quotesDisabled: true,
      },
      false,
      date,
    ),
  ).toMatchObject({
    content: { title: 'Caption', text: 'Chapters' },
    status: 'scheduled',
    scheduledFor: date.toISOString(),
    metadata: { isSensitive: true },
    replyPermission: ['followers', 'mentioned'],
    reviewReplies: true,
    quotesDisabled: true,
  });
});

it('uses the shared boundary and the confirmed media index, with preview and Watch fallbacks', () => {
  const media: MediaItem = { type: 'video', id: 'file' };
  expect(opensInClips(1)).toBe(false);
  expect(opensInClips(1 / 1.1)).toBe(true);
  expect(opensInClips(9 / 16, { ...media, orientation: 'square' })).toBe(false);
  expect(opensInClips(16 / 9, { ...media, width: 720, height: 1280 })).toBe(true);
  expect(opensInClips(9 / 16, { ...media, aspectRatio: 16 / 9 })).toBe(false);
  expect(opensInClips(9 / 16, media)).toBe(true);
  const post: Pick<HydratedPost, 'content' | 'attachments'> = {
    content: { media: [] },
    attachments: {
      media: [
        { type: 'image', id: 'image' },
        { ...media, orientation: 'portrait' },
      ],
    },
  };
  expect(videoDestination({ id: 'p', post }, 'file', 16 / 9)).toEqual({
    pathname: '/clips',
    params: { postId: 'p', mediaIndex: '1' },
  });
  expect(videoDestination({ id: 'p' }, 'file')).toEqual({
    pathname: '/watch/[id]/[mediaIndex]',
    params: { id: 'p', mediaIndex: '0' },
  });
});
