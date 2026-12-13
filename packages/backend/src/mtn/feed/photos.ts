/**
 * What a PHOTO is, for the `photos` feed (the TV screensaver): one rule, stated
 * twice — as SQL for the sources and as a predicate for the candidates — and the
 * two kept side by side so they cannot drift.
 *
 * A photo is a `post_media` row that:
 *
 *  - is an `image`. Never a `video` (nor its poster, which is a rendition of the
 *    video, not a row) and never a `gif`, which animates;
 *  - is still served by Oxy (`withheld` is null);
 *  - has a known width and height, whose long side is at least
 *    {@link PHOTO_MIN_LONG_SIDE_PX}: a screensaver fills a television, and a
 *    smaller image would be shown blown up;
 *  - is an Oxy file, not a raw remote URL. Federated media is copied to Oxy, which
 *    rewrites `media_id` to the file id; a row still holding the origin URL has no
 *    stored renditions, and the feed never serves the origin.
 *
 * Its ORIENTATION is read from the same width and height: taller than wide is
 * portrait, anything else (square included: a television is landscape) is
 * landscape.
 */

import type { FeedPostSlice, MediaItem } from '@mention/shared-types';
import { and, eq, exists, gt, isNull, sql, type SQL } from 'drizzle-orm';
import { qualified } from '@oxy.so/db';
import { getDb } from '../../db/postgres';
import { postMedia, posts } from '../../db/schema';
import { isAbsoluteHttpUrl } from '../../utils/mediaResolver';

/** The two orientations the photos feed mixes. */
export type PhotoOrientation = 'portrait' | 'landscape';

export const PHOTO_ORIENTATIONS: readonly PhotoOrientation[] = ['portrait', 'landscape'];

/** The smallest long side, in pixels, a photo may have. */
export const PHOTO_MIN_LONG_SIDE_PX = 1080;

/** Portrait when taller than wide; landscape otherwise. */
export function orientationOfSize(width: number, height: number): PhotoOrientation {
  return height > width ? 'portrait' : 'landscape';
}

/** The photo rule as conditions on `post_media` itself, optionally of one orientation. */
export function photoMediaConditions(orientation?: PhotoOrientation): SQL {
  const width = qualified(postMedia.width);
  const height = qualified(postMedia.height);
  return and(
    eq(postMedia.type, 'image'),
    isNull(postMedia.withheld),
    gt(postMedia.width, 0),
    gt(postMedia.height, 0),
    sql`greatest(${width}, ${height}) >= ${PHOTO_MIN_LONG_SIDE_PX}`,
    sql`${qualified(postMedia.mediaId)} !~* '^https?://'`,
    orientation === 'portrait'
      ? sql`${height} > ${width}`
      : orientation === 'landscape'
        ? sql`${width} >= ${height}`
        : undefined,
  ) as SQL;
}

/**
 * "This post carries a photo" (of `orientation`, when given), over `posts`.
 *
 * A correlated `EXISTS` built through drizzle's query builder, like
 * `FeedQueryBuilder.buildVideosQuery`, so the `post_media.post_id = posts.id`
 * correlation renders fully qualified. Every condition must hold on ONE media row.
 * It is a probe of `post_media_post_id_position_key` per candidate, which is what
 * a scan ordered by engagement (`selectPostsByEngagementRank`) or by time over
 * `posts` wants: a cheap yes or no for each post it walks.
 */
export function carriesPhotoSql(orientation?: PhotoOrientation): SQL {
  return exists(
    getDb()
      .select({ one: sql`1` })
      .from(postMedia)
      .where(and(eq(postMedia.postId, posts.id), photoMediaConditions(orientation))),
  );
}

/** {@link photoMediaConditions} over one media item of a record. */
export function isPhotoMedia(media: MediaItem | null | undefined): boolean {
  if (media?.type !== 'image' || media.withheld) return false;
  if (typeof media.id !== 'string' || media.id.length === 0 || isAbsoluteHttpUrl(media.id)) {
    return false;
  }
  const { width, height } = media;
  if (typeof width !== 'number' || typeof height !== 'number') return false;
  if (width <= 0 || height <= 0) return false;
  return Math.max(width, height) >= PHOTO_MIN_LONG_SIDE_PX;
}

/** The part of a post the photo rule reads. */
export interface PhotoPostShape {
  content?: { media?: MediaItem[] | null } | null;
}

/** The post's photos, in its media order. */
export function photosOf(post: PhotoPostShape | null | undefined): MediaItem[] {
  const media = post?.content?.media;
  return Array.isArray(media) ? media.filter(isPhotoMedia) : [];
}

/** {@link carriesPhotoSql} over a record: whether it carries a photo. */
export function carriesPhoto(post: PhotoPostShape | null | undefined): boolean {
  return photosOf(post).length > 0;
}

/** The orientation of the post's first photo, or undefined when it carries none. */
export function photoOrientationOf(
  post: PhotoPostShape | null | undefined,
): PhotoOrientation | undefined {
  const first = photosOf(post)[0];
  return first ? orientationOfSize(first.width as number, first.height as number) : undefined;
}

/** The orientation of a feed slice: its anchor post's first photo. */
export function sliceOrientation(slice: FeedPostSlice): PhotoOrientation | undefined {
  return photoOrientationOf(slice.items[0]?.post as PhotoPostShape | undefined);
}

/**
 * Reorder `items` so portrait and landscape alternate, each orientation keeping
 * its own order. The first item stays first; after each item the next one is the
 * earliest of the OTHER orientation, or the earliest left when that orientation
 * has run out. An item of unknown orientation counts as landscape.
 *
 * Nothing is dropped and nothing is added: it only defers, like `diversifyByAuthor`.
 */
export function interleaveOrientations<T>(
  items: readonly T[],
  orientationOf: (item: T) => PhotoOrientation | undefined,
): T[] {
  const portrait: T[] = [];
  const landscape: T[] = [];
  for (const item of items) {
    (orientationOf(item) === 'portrait' ? portrait : landscape).push(item);
  }
  if (portrait.length === 0 || landscape.length === 0) return [...items];
  const result: T[] = [];
  let p = 0;
  let l = 0;
  let next: PhotoOrientation = orientationOf(items[0]) === 'portrait' ? 'portrait' : 'landscape';
  while (p < portrait.length || l < landscape.length) {
    if ((next === 'portrait' && p < portrait.length) || l >= landscape.length) {
      result.push(portrait[p]);
      p += 1;
      next = 'landscape';
    } else {
      result.push(landscape[l]);
      l += 1;
      next = 'portrait';
    }
  }
  return result;
}
