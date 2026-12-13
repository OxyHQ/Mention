/**
 * The `photos` feed (the TV screensaver): its definition, what counts as a photo,
 * the portrait/landscape mix, and which trending photos a reader is offered.
 * The SQL half of the photo rule runs against Postgres in `photosFeedSources.test.ts`.
 */

import { describe, expect, it } from 'bun:test';
import { PostType, type MediaItem } from '@mention/shared-types';
import {
  isWithheldFromProtectedProfile,
  resolveDefinition,
} from '../mtn/feed/definitions/resolveDefinition';
import { photoOnlyFilter, safetyFilter } from '../mtn/feed/engine/filters';
import {
  PHOTO_MIN_LONG_SIDE_PX,
  interleaveOrientations,
  isPhotoMedia,
  photoOrientationOf,
  sliceOrientation,
} from '../mtn/feed/photos';
import { pickTrendingPhotos, type TrendingPhoto } from '../mtn/feed/engine/sources/photoSources';
import type { CandidatePost, FeedEngineContext } from '../mtn/feed/engine/types';

const LANDSCAPE: MediaItem = { id: 'file-landscape', type: 'image', width: 4032, height: 3024 };
const PORTRAIT: MediaItem = { id: 'file-portrait', type: 'image', width: 1440, height: 1920 };

function postWith(media: MediaItem[], extra: Partial<CandidatePost> = {}): CandidatePost {
  return {
    id: `post-${Math.random()}`,
    oxyUserId: 'author',
    type: PostType.TEXT,
    content: { media },
    ...extra,
  } as unknown as CandidatePost;
}

const noViewer = {} as FeedEngineContext;

describe('the photos definition', () => {
  it('is a ranked feed of followed and trending photos, mixed by orientation', async () => {
    const def = await resolveDefinition('photos', { currentUserId: 'viewer' });
    expect(def?.id).toBe('photos');
    expect(def?.mode).toBe('ranked');
    expect(def?.sources.map((ref) => ref.module)).toEqual(['followedPhotos', 'trendingPhotos']);
    expect(def?.execution?.orientationMix).toBe(true);
    expect(def?.execution?.sessionPagination).toBe(true);
    expect(def?.execution?.recommendation).toBeDefined();
  });

  it('reads the trending photos alone for a signed-out reader', async () => {
    const def = await resolveDefinition('photos');
    expect(def?.sources.map((ref) => ref.module)).toEqual(['trendingPhotos']);
    expect(def?.execution?.orientationMix).toBe(true);
  });

  it('keeps every photo to photos, and sensitive ones out whatever the reader opted into', async () => {
    const def = await resolveDefinition('photos');
    const modules = def?.filters.filter((ref) => ref.enabled).map((ref) => ref.module);
    expect(modules).toContain('photoOnly');
    const safety = def?.filters.find((ref) => ref.module === 'safety');
    expect(safety?.enabled).toBe(true);
    expect(safety?.params?.allowViewerPreference).toBeUndefined();
  });

  it('does not mark what passed on a screensaver as seen in the shared seen set', async () => {
    const def = await resolveDefinition('photos');
    expect(def?.execution?.seenPosts).toBeFalsy();
  });

  it('is withheld from a protected (minor) profile, like every ranked feed', async () => {
    expect(await resolveDefinition('photos', { feedProfile: 'protected' })).toBeNull();
    expect(await isWithheldFromProtectedProfile('photos', { feedProfile: 'protected' })).toBe(true);
  });
});

describe('what counts as a photo', () => {
  it('is an image Oxy serves, large enough for a television', () => {
    expect(isPhotoMedia(LANDSCAPE)).toBe(true);
    expect(isPhotoMedia(PORTRAIT)).toBe(true);
    expect(
      isPhotoMedia({ id: 'file-edge', type: 'image', width: PHOTO_MIN_LONG_SIDE_PX, height: 600 }),
    ).toBe(true);
  });

  it('is never a video, its poster, or a GIF', () => {
    expect(isPhotoMedia({ ...LANDSCAPE, type: 'video' })).toBe(false);
    expect(isPhotoMedia({ ...LANDSCAPE, type: 'gif' })).toBe(false);
    // A video's poster is a rendition of the video row, never an image row.
    const videoPost = postWith([
      { id: 'file-video', type: 'video', width: 1920, height: 1080, posterUrl: 'https://x/p.jpg' },
    ]);
    expect(photoOnlyFilter.keep?.(videoPost, noViewer, {})).toBe(false);
  });

  it('is not a withheld file, a raw origin URL, a small image, or one of unknown size', () => {
    expect(isPhotoMedia({ ...LANDSCAPE, withheld: 'deleted' })).toBe(false);
    expect(isPhotoMedia({ ...LANDSCAPE, id: 'https://remote.example/photo.jpg' })).toBe(false);
    expect(isPhotoMedia({ ...LANDSCAPE, width: 800, height: 600 })).toBe(false);
    expect(isPhotoMedia({ id: 'file-unknown', type: 'image' })).toBe(false);
  });

  it('keeps a post with a photo among other media, and drops one typed IMAGE with none', () => {
    const mixed = postWith([{ id: 'file-video', type: 'video' }, LANDSCAPE]);
    expect(photoOnlyFilter.keep?.(mixed, noViewer, {})).toBe(true);
    const typedOnly = postWith([], { type: PostType.IMAGE } as Partial<CandidatePost>);
    expect(photoOnlyFilter.keep?.(typedOnly, noViewer, {})).toBe(false);
  });

  it('drops a sensitive photo even for a reader who opted into sensitive content', () => {
    const sensitive = postWith([LANDSCAPE], {
      metadata: { isSensitive: true },
    } as Partial<CandidatePost>);
    const optedIn = { currentUserId: 'viewer', showSensitiveContent: true } as FeedEngineContext;
    expect(safetyFilter.keep?.(sensitive, optedIn, {})).toBe(false);
    const nsfwTag = postWith([LANDSCAPE], { hashtags: ['nsfw'] } as Partial<CandidatePost>);
    expect(safetyFilter.keep?.(nsfwTag, optedIn, {})).toBe(false);
  });
});

describe('orientation', () => {
  it('reads the first photo: taller is portrait, square and wider are landscape', () => {
    expect(photoOrientationOf(postWith([PORTRAIT, LANDSCAPE]))).toBe('portrait');
    expect(photoOrientationOf(postWith([LANDSCAPE, PORTRAIT]))).toBe('landscape');
    expect(
      photoOrientationOf(
        postWith([{ id: 'file-square', type: 'image', width: 2048, height: 2048 }]),
      ),
    ).toBe('landscape');
    // A video before the photo does not decide it.
    expect(
      photoOrientationOf(
        postWith([{ id: 'v', type: 'video', width: 1080, height: 1920 }, LANDSCAPE]),
      ),
    ).toBe('landscape');
    expect(photoOrientationOf(postWith([]))).toBeUndefined();
  });

  it('reads a slice by its anchor post', () => {
    const slice = { items: [{ post: postWith([PORTRAIT]) }] } as never;
    expect(sliceOrientation(slice)).toBe('portrait');
  });
});

describe('interleaveOrientations', () => {
  const of = (item: string) =>
    item.startsWith('P') ? ('portrait' as const) : ('landscape' as const);

  it('alternates the two, each in its own order, starting with the first item', () => {
    expect(interleaveOrientations(['L1', 'L2', 'L3', 'P1', 'L4', 'P2'], of)).toEqual([
      'L1',
      'P1',
      'L2',
      'P2',
      'L3',
      'L4',
    ]);
    expect(interleaveOrientations(['P1', 'P2', 'L1'], of)).toEqual(['P1', 'L1', 'P2']);
  });

  it('drops and adds nothing', () => {
    const items = ['P1', 'L1', 'L2', 'L3', 'P2', 'P3', 'P4', 'L4'];
    const mixed = interleaveOrientations(items, of);
    expect([...mixed].sort()).toEqual([...items].sort());
  });

  it('leaves a single orientation as it was', () => {
    expect(interleaveOrientations(['L1', 'L2', 'L3'], of)).toEqual(['L1', 'L2', 'L3']);
    expect(interleaveOrientations([], of)).toEqual([]);
  });
});

describe('pickTrendingPhotos', () => {
  const pool: TrendingPhoto[] = [
    { id: 'p1', authorId: 'a', orientation: 'landscape' },
    { id: 'p2', authorId: 'blocked', orientation: 'portrait' },
    { id: 'p3', authorId: 'b', orientation: 'landscape' },
    { id: 'p4', authorId: 'muted', orientation: 'portrait' },
    { id: 'p5', authorId: 'hidden', orientation: 'landscape' },
    { id: 'p6', authorId: 'c', orientation: 'portrait' },
    { id: 'p7', authorId: null, orientation: 'landscape' },
  ];

  it('offers the pool in its order to a reader with no exclusions', () => {
    expect(pickTrendingPhotos(pool, noViewer, 3).map((photo) => photo.id)).toEqual([
      'p1',
      'p2',
      'p3',
    ]);
  });

  it('leaves out what the reader has seen this session', () => {
    const ctx = { seenPostIds: ['p1', 'p3'] } as FeedEngineContext;
    expect(pickTrendingPhotos(pool, ctx, 3).map((photo) => photo.id)).toEqual(['p2', 'p4', 'p5']);
  });

  it('leaves out authors the reader blocked, muted or hid', () => {
    const ctx = {
      currentUserId: 'viewer',
      excludedAuthorIds: ['muted'],
      viewerPrivacy: { blockedIds: ['blocked'], restrictedIds: [] },
      userBehavior: { hiddenAuthors: ['hidden'] },
    } as unknown as FeedEngineContext;
    expect(pickTrendingPhotos(pool, ctx, 10).map((photo) => photo.id)).toEqual([
      'p1',
      'p3',
      'p6',
      'p7',
    ]);
  });
});
