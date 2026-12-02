/**
 * WHERE THE MEDIA OF A POST NOBODY ASKED FOR LIVES: at its origin, served
 * through `/media/proxy`, instead of copied into Oxy.
 *
 * Who asked is the admission policy's answer (`./admissionPolicy`): an import it
 * holds as unrequested, from an account no local user follows. Everything else
 * is hosted as before, and so is an unrequested item the origin cannot be relied
 * on for ({@link mediaHostingRule}).
 *
 * `FEDERATION_UNREQUESTED_MEDIA` is `off` (nothing is asked), `shadow`
 * (default: everything is hosted, and counted) or `enforce`.
 *
 * An item left at the origin is stored under its remote URL with
 * `cachedFromFederation: false` ({@link leaveAtOrigin}), which no other writer
 * sets: that is what the proxy reads to stream it without queueing a copy
 * ({@link isServedFromOriginOnly}). Following the author, or a signed-in person
 * opening their profile ({@link releaseOriginMedia}), makes it cacheable again.
 */

import type { MediaItem } from '@mention/shared-types';
import { config } from '../../config';
import {
  clearOriginOnlyMedia,
  findPostMediaHolders,
} from '../../db/federation/mediaCacheRepository';
import { logger } from '../../utils/logger';
import { metrics } from '../../utils/metrics';
import { findUnfollowedAuthors, type ImportOrigin, type ImportRoad } from './admissionPolicy';

/**
 * An import nobody asked for: the admission policy's `UnrequestedImport`, or the
 * edit of a post whose media was left at the origin ({@link unrequestedEdit}).
 */
export interface UnrequestedMediaImport {
  road: ImportRoad;
  origin: ImportOrigin | 'edit';
}

/** Why an item is hosted, or `unrequested`: it may stay at its origin. */
export type MediaHostingRule =
  /** Somebody asked for the post, or for the conversation it belongs to. */
  | 'requested'
  /** Nobody asked for this read, but a local user follows the author. */
  | 'followed'
  /** The follows could not be read, so nothing is assumed. */
  | 'follows_unreadable'
  /** A signed or time-limited URL: it would stop working. */
  | 'expiring_url'
  /** A video not known to play from its origin: not an MP4, QuickTime or HLS file. */
  | 'video_format'
  /** A video that declares no size: the Videos lanes need the one Oxy measures. */
  | 'video_geometry'
  | 'unrequested';

/** Why every item of one import is hosted, when the import itself decides it. */
export type ImportHostingRule = Extract<
  MediaHostingRule,
  'requested' | 'followed' | 'follows_unreadable'
>;

/** Media hosts that only hand out expiring URLs (a host or any subdomain of it). */
const EXPIRING_MEDIA_HOSTS = [
  'cdninstagram.com',
  'fbcdn.net',
  'tiktokcdn.com',
  'tiktokcdn-us.com',
  'tiktokcdn-eu.com',
  'tiktokv.com',
  'cdn.discordapp.com',
  'media.discordapp.net',
] as const;

/** Query parameters of a signed or time-limited URL (S3, GCS, CloudFront, Azure, Akamai). */
const EXPIRING_QUERY_PARAMS: ReadonlySet<string> = new Set([
  'x-amz-expires',
  'x-amz-signature',
  'x-goog-expires',
  'x-goog-signature',
  'expires',
  'x-expires',
  'signature',
  'key-pair-id',
  'sig',
  'se',
  'oe',
  'exp',
  'token',
  'hdnts',
  'hdnea',
]);

/**
 * Video files the proxy can hand to a player as they are: containers every client
 * decodes, from file servers that answer range requests, and HLS playlists. A
 * Bluesky PDS blob (`com.atproto.sync.getBlob`, no extension) answers a range
 * request with the whole file, which iOS refuses to play.
 */
const ORIGIN_PLAYABLE_VIDEO_PATH = /\.(mp4|m4v|mov|m3u8)$/i;

/** Whether a media URL may stop working by itself. An unreadable one counts. */
export function mayExpire(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return true;
  }
  const host = parsed.hostname.toLowerCase();
  if (EXPIRING_MEDIA_HOSTS.some((known) => host === known || host.endsWith(`.${known}`))) {
    return true;
  }
  return [...parsed.searchParams.keys()].some((key) =>
    EXPIRING_QUERY_PARAMS.has(key.toLowerCase()),
  );
}

function isOriginPlayableVideo(url: string): boolean {
  try {
    return ORIGIN_PLAYABLE_VIDEO_PATH.test(new URL(url).pathname);
  } catch {
    return false;
  }
}

/**
 * The rule for one remote item of an import. `importRule` is
 * {@link importHostingRule}'s answer. Pure.
 */
export function mediaHostingRule(
  item: Pick<MediaItem, 'id' | 'type' | 'width' | 'height'>,
  importRule: ImportHostingRule | undefined,
): MediaHostingRule {
  if (importRule) return importRule;
  if (mayExpire(item.id)) return 'expiring_url';
  if (item.type === 'video') {
    if (!isOriginPlayableVideo(item.id)) return 'video_format';
    if (!item.width || !item.height) return 'video_geometry';
  }
  return 'unrequested';
}

/**
 * The follows that make an account's media asked for. A pending one counts: a
 * person here asked to follow it, and the other server has yet to answer.
 */
const ASKING_FOLLOWS = ['accepted', 'pending'] as const;

/**
 * Why an import's media is hosted whatever its items are, or undefined when
 * nobody asked for it. The author is checked again because the context of an
 * unrequested post (a quoted post, a reply ancestor) may be by an account
 * followed here.
 */
export async function importHostingRule(context: {
  unrequested?: UnrequestedMediaImport;
  actorUri?: string;
}): Promise<ImportHostingRule | undefined> {
  const { unrequested, actorUri } = context;
  if (!unrequested || !actorUri) return 'requested';
  try {
    const unfollowed = await findUnfollowedAuthors([actorUri], ASKING_FOLLOWS);
    return unfollowed.has(actorUri) ? undefined : 'followed';
  } catch (error) {
    logger.warn('[Federation] unrequested media could not read follows', { error });
    return 'follows_unreadable';
  }
}

/** The item as stored when its bytes stay at the origin. */
export function leaveAtOrigin(item: MediaItem): MediaItem {
  return { ...item, remoteUrl: item.id, cachedFromFederation: false };
}

/**
 * Somebody asked for posts already held: media left at the origin when nobody had
 * is cacheable from now on, like any remote media. Never throws: the read that
 * asked goes on, and the next one asks again.
 */
export async function releaseOriginMedia(postIds: readonly string[]): Promise<void> {
  if (config.federation.unrequestedMedia !== 'enforce' || postIds.length === 0) return;
  try {
    await clearOriginOnlyMedia(postIds);
  } catch (error) {
    logger.warn('[Federation] could not release media left at its origin', { error });
  }
}

/** Whether a stored post holds a file hosted for it. */
export function holdsHostedMedia(media: readonly MediaItem[] | undefined): boolean {
  return media?.some((item) => item.cachedFromFederation === true) ?? false;
}

/**
 * An edit of a stored post is still one nobody asked for when the post's media
 * was left at the origin and none of it is hosted.
 */
export function unrequestedEdit(
  media: readonly MediaItem[] | undefined,
): UnrequestedMediaImport | undefined {
  const leftThere = media?.some((item) => item.cachedFromFederation === false);
  return leftThere && !holdsHostedMedia(media)
    ? { road: 'activitypub_inbox', origin: 'edit' }
    : undefined;
}

/**
 * Count one remote item an import offered, by why it was read (`road` and
 * `reason` of an unrequested import, `none` and `requested` otherwise).
 * `copiedBytes` is the size of the file copied into Oxy, absent when none was:
 * under `shadow` the `unrequested` bytes are what `enforce` would not copy.
 */
export function countFederatedMedia(
  rule: MediaHostingRule,
  mediaType: MediaItem['type'],
  unrequested: UnrequestedMediaImport | undefined,
  copiedBytes?: number,
): void {
  const mode = config.federation.unrequestedMedia;
  if (mode === 'off') return;
  const labels = {
    mode,
    rule,
    media_type: mediaType,
    road: unrequested?.road ?? 'none',
    reason: unrequested?.origin ?? 'requested',
  };
  metrics.incrementCounter('federation_media_hosting_total', 1, {
    ...labels,
    copied: String(copiedBytes !== undefined),
  });
  if (copiedBytes !== undefined) {
    metrics.incrementCounter('federation_media_hosting_bytes_total', copiedBytes, labels);
  }
}

/**
 * Whether every post holding `remoteUrl` left it at the origin, by an author
 * nobody here follows: the proxy then streams it and queues no copy. A follow
 * makes it cacheable again. On any doubt about a held URL the answer is "no
 * copy": a missed one is queued by a later view.
 */
export async function isServedFromOriginOnly(remoteUrl: string): Promise<boolean> {
  try {
    const holders = await findPostMediaHolders(remoteUrl);
    if (holders.length === 0) return false;
    if (holders.some((holder) => holder.cachedFromFederation !== false)) return false;
    const authors = holders.flatMap((holder) => (holder.actorUri ? [holder.actorUri] : []));
    const unfollowed = await findUnfollowedAuthors(authors, ASKING_FOLLOWS);
    return authors.every((author) => unfollowed.has(author));
  } catch (error) {
    logger.warn('[MediaProxy] could not tell whether media stays at its origin', { error });
    return true;
  }
}
