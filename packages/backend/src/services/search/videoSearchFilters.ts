/**
 * `GET /search`'s video filters: duration, upload date, sort and orientation
 * (`@mention/shared-types` `PostSearchVideoFilters`, docs/api.mdx "`GET /search`").
 *
 * Duration and orientation share one probe over `post_media`, so the same video has to satisfy
 * both: a post with a short portrait clip and a long landscape one is not a "long landscape"
 * result. A video whose duration is unknown matches no duration filter; one whose orientation was
 * not recorded is judged by its width and height.
 */

import { and, eq, exists, gte, sql, type SQL } from 'drizzle-orm';
import {
  POST_SEARCH_SORTS,
  SEARCH_UPLOAD_DATES,
  VIDEO_SEARCH_DURATIONS,
  VIDEO_SEARCH_ORIENTATIONS,
  type PostSearchSort,
  type SearchUploadDate,
  type VideoSearchDuration,
  type VideoSearchOrientation,
} from '@mention/shared-types';
import { getDb } from '../../db/postgres';
import { postMedia } from '../../db/schema/postContent';
import { posts } from '../../db/schema/posts';

/** `short` is under this many seconds, `long` over {@link LONG_VIDEO_FROM_SEC}. */
export const SHORT_VIDEO_UNDER_SEC = 4 * 60;
export const LONG_VIDEO_FROM_SEC = 20 * 60;

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** How far back each `uploadDate` reaches. */
export const UPLOAD_DATE_SPAN_MS: Readonly<Record<SearchUploadDate, number>> = {
  hour: HOUR_MS,
  today: DAY_MS,
  week: 7 * DAY_MS,
  month: 30 * DAY_MS,
  year: 365 * DAY_MS,
};

export interface VideoSearchFilters {
  duration?: VideoSearchDuration;
  uploadDate?: SearchUploadDate;
  sort: PostSearchSort;
  orientation?: VideoSearchOrientation;
}

function pick<T extends string>(
  value: unknown,
  allowed: readonly T[],
  name: string,
): T | undefined {
  if (value === undefined || value === '') return undefined;
  if (typeof value === 'string' && (allowed as readonly string[]).includes(value))
    return value as T;
  throw new VideoSearchFilterError(`${name} must be one of: ${allowed.join(', ')}`);
}

/** A filter value outside its set; the route answers 400 with the message. */
export class VideoSearchFilterError extends Error {}

/**
 * The filters from a `GET /search` query. `orientation=portrait` is read as `vertical`, the
 * name the media rows use. Throws {@link VideoSearchFilterError} for a value outside its set.
 */
export function parseVideoSearchFilters(query: Record<string, unknown>): VideoSearchFilters {
  const orientation = query.orientation === 'portrait' ? 'vertical' : query.orientation;
  return {
    duration: pick(query.duration, VIDEO_SEARCH_DURATIONS, 'duration'),
    uploadDate: pick(query.uploadDate, SEARCH_UPLOAD_DATES, 'uploadDate'),
    sort: pick(query.sort, POST_SEARCH_SORTS, 'sort') ?? 'relevance',
    orientation: pick(orientation, VIDEO_SEARCH_ORIENTATIONS, 'orientation'),
  };
}

function durationSql(duration: VideoSearchDuration): SQL {
  switch (duration) {
    case 'short':
      return sql`${postMedia.durationSec} < ${SHORT_VIDEO_UNDER_SEC}`;
    case 'medium':
      return sql`${postMedia.durationSec} >= ${SHORT_VIDEO_UNDER_SEC} and ${postMedia.durationSec} <= ${LONG_VIDEO_FROM_SEC}`;
    case 'long':
      return sql`${postMedia.durationSec} > ${LONG_VIDEO_FROM_SEC}`;
  }
}

function orientationSql(orientation: VideoSearchOrientation): SQL {
  return orientation === 'landscape'
    ? sql`(${postMedia.orientation} = 'landscape' or (${postMedia.orientation} is null and ${postMedia.width} > ${postMedia.height}))`
    : sql`(${postMedia.orientation} = 'portrait' or (${postMedia.orientation} is null and ${postMedia.height} > ${postMedia.width}))`;
}

// When the text index is narrowing a time window, an unrestricted
// media semi-join can scan all video rows before finding a single match.
// A scalar probe keeps the lookup on (post_id, position). Without words
// the media index can itself drive the search, so keep EXISTS there.
export function searchMediaMatch(
  textSearch: boolean,
  type?: 'image' | 'video' | 'gif',
  terms: SQL[] = [],
): SQL {
  const match = getDb()
    .select({ ok: sql`true` })
    .from(postMedia)
    .where(and(eq(postMedia.postId, posts.id), type && eq(postMedia.type, type), ...terms));
  return textSearch ? sql`(${match.limit(1)})` : exists(match);
}

/** The `posts` conditions the filters add; none for a search that sets none of them. */
export function videoSearchConditions(
  filters: VideoSearchFilters,
  now = new Date(),
  textSearch = false,
): SQL[] {
  const conditions: SQL[] = [];
  const mediaTerms: SQL[] = [];
  if (filters.duration) mediaTerms.push(durationSql(filters.duration));
  if (filters.orientation) mediaTerms.push(orientationSql(filters.orientation));
  if (mediaTerms.length > 0) {
    conditions.push(searchMediaMatch(textSearch, 'video', mediaTerms));
  }
  if (filters.uploadDate) {
    conditions.push(
      gte(posts.createdAt, new Date(now.getTime() - UPLOAD_DATE_SPAN_MS[filters.uploadDate])),
    );
  }
  return conditions;
}

/** Where a `sort=views` page ended: views, then id. */
export interface ViewsAnchor {
  views: number;
  id: string;
}

const VIEWS_CURSOR_PREFIX = 'sv1.';

export function encodeViewsCursor(anchor: ViewsAnchor): string {
  return `${VIEWS_CURSOR_PREFIX}${Buffer.from(
    JSON.stringify({ v: anchor.views, i: anchor.id }),
    'utf8',
  ).toString('base64url')}`;
}

export function decodeViewsCursor(cursor: string): ViewsAnchor | undefined {
  if (!cursor.startsWith(VIEWS_CURSOR_PREFIX) || cursor.length > 512) return undefined;
  try {
    const parsed = JSON.parse(
      Buffer.from(cursor.slice(VIEWS_CURSOR_PREFIX.length), 'base64url').toString('utf8'),
    ) as { v?: unknown; i?: unknown };
    return typeof parsed.v === 'number' &&
      Number.isInteger(parsed.v) &&
      parsed.v >= 0 &&
      typeof parsed.i === 'string' &&
      parsed.i.length > 0 &&
      parsed.i.length <= 128
      ? { views: parsed.v, id: parsed.i }
      : undefined;
  } catch {
    return undefined;
  }
}

/** The rows after a `sort=views` anchor, in `(views, id)` descending order. */
export function viewsKeyset(anchor: ViewsAnchor): SQL {
  return sql`(${posts.statsViewsCount}, ${posts.id}) < (${anchor.views}::integer, ${anchor.id}::text)`;
}
