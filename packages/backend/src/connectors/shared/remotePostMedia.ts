/**
 * MAKING A SYNCED POST'S MEDIA NATIVE: every item it still shows by a remote URL
 * is copied into an Oxy file owned by its federated author, and the post points
 * at that file like a post written here (`replaceRemoteMediaWithDurableFile`).
 * The same copy ingestion makes (`persistRemoteMediaForFederatedOwnerDetailed`);
 * this is the path for an item ingestion could not copy then.
 *
 * Where the bytes come from, first that works:
 *  1. The media cache's copy, when it holds one: no request to the origin.
 *  2. The remote URL, unless it says it has expired (`urlExpiresAt`).
 *  3. The URL the origin gives now: an ActivityPub post's object is read again
 *     from its server (Threads, Mastodon…), whose signed media URLs are fresh.
 *     A stored item is matched to the new one by its file name (Meta keeps it
 *     across signatures), else by position when the counts agree.
 */

import type { MediaItem } from '@mention/shared-types';
import { extractApMedia } from '../activitypub/helpers';
import { fittingBridgedXVideo } from '../activitypub/xVideo';
import { fetchActivityPubDocument } from '../originEngagement/fetch';
import { getRemoteHost, isAbsoluteHttpUrl } from './url';
import { hasUrlExpired } from './urlExpiry';
import { lookupMediaCacheRow } from '../../db/federation/mediaCacheRepository';
import { enqueueFederatedMediaDeletions } from '../../db/federation/mediaDeletionRepository';
import type { PostRecord } from '../../db/posts/postRecord';
import { loadPostRecord } from '../../db/posts/postRepository';
import {
  findPostsShowingRemoteMedia,
  findRemoteMediaOwner,
  postMediaItems,
  type RemoteMediaOwner,
  replaceRemoteMediaWithDurableFile,
  stillOwnedBy,
} from '../../db/posts/remotePostMediaRepository';
import { mapWithConcurrency } from '../../utils/concurrency';
import { logger } from '../../utils/logger';
import { enqueueMediaMetadataEnrich } from '../../services/media/mediaMetadataEnrichJob';
import {
  type PersistFederatedMediaResult,
  persistRemoteMediaForFederatedOwnerDetailed,
} from '../../services/media/mediaCache/cacheWorker';
import { cachedMediaCdnUrl } from '../../services/media/mediaCache/oxyMediaStore';

/** What became of one remote item. */
export type RemoteItemOutcome =
  /** The post now points at an Oxy file. */
  | 'copied'
  /** No source gave the bytes: the URL is gone and the origin has no fresh one. */
  | 'unavailable'
  /** Something that may pass (the origin, Oxy, a race with an edit): try again later. */
  | 'deferred';

/** What became of one post. */
export type RemotePostOutcome =
  | { kind: 'done'; items: RemoteItemOutcome[]; refreshed: boolean }
  /** Not a synced post whose author has an Oxy account: nothing to copy for. */
  | { kind: 'not-synced' }
  /** Oxy's media-write budget is spent; nothing more is worth sending before `retryAfterMs`. */
  | { kind: 'budget-spent'; items: RemoteItemOutcome[]; retryAfterMs: number };

const ITEM_CONCURRENCY = 3;

/** The items of a post still shown by a remote URL, each once, in display order. */
export function remoteItemsOf(post: Pick<PostRecord, 'content'>): MediaItem[] {
  const seen = new Set<string>();
  return postMediaItems(post).filter((item) => {
    if (!isAbsoluteHttpUrl(item.id) || item.withheld || seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
}

function fileName(url: string): string | undefined {
  try {
    return new URL(url).pathname.split('/').filter(Boolean).pop();
  } catch {
    return undefined;
  }
}

/**
 * The URL the origin gives now for a stored item: the one with its file name,
 * else the one at its position when the origin lists as many items.
 */
export function freshUrlFor(
  staleUrl: string,
  staleIndex: number,
  staleCount: number,
  fresh: readonly MediaItem[],
): string | undefined {
  const name = fileName(staleUrl);
  const named = name ? fresh.filter((item) => fileName(item.id) === name) : [];
  if (named.length === 1) return named[0].id;
  if (named.length === 0 && fresh.length === staleCount) return fresh[staleIndex]?.id;
  return undefined;
}

/** A failure the origin's fresh URL may answer: the stored one was refused or is gone. */
function originRefused(result: PersistFederatedMediaResult): boolean {
  return (
    !result.ok &&
    result.reason === 'upstream-error' &&
    result.status !== undefined &&
    result.status >= 400 &&
    result.status < 500 &&
    result.status !== 429
  );
}

class BudgetSpent extends Error {
  constructor(readonly retryAfterMs: number) {
    super('media-write budget spent');
  }
}

/**
 * Copy every remote item of `postId` into Oxy and point the post at the files.
 * Never throws for a single item; throws only when the database does.
 */
export async function copyPostMediaToOxy(
  postId: string,
  now: () => Date = () => new Date(),
): Promise<RemotePostOutcome> {
  const post = await loadPostRecord(postId);
  if (!post) return { kind: 'not-synced' };
  const owner = await findRemoteMediaOwner(post);
  if (!owner) return { kind: 'not-synced' };
  const items = remoteItemsOf(post);
  if (items.length === 0) return { kind: 'done', items: [], refreshed: false };

  let origin: Promise<OriginMedia> | undefined;
  const readOrigin = () => {
    origin ??= readOriginMedia(owner);
    return origin;
  };
  const primary = post.content.media ?? [];

  const persist = (url: string, item: MediaItem) =>
    persistRemoteMediaForFederatedOwnerDetailed(url, owner.ownerOxyUserId, {
      remoteHost: getRemoteHost(item.id),
      activityId: owner.activityId,
      actorUri: owner.actorUri,
      mediaType: item.type === 'video' ? 'video' : 'image',
    });

  /** The bytes from the first source that gives them, or why none did. */
  const fetchItem = async (
    item: MediaItem,
  ): Promise<PersistFederatedMediaResult | RemoteItemOutcome> => {
    const cached = await lookupMediaCacheRow(item.id);
    let result: PersistFederatedMediaResult | undefined;
    if (cached?.state === 'cached' && cached.oxyFileId) {
      result = await persist(cachedMediaCdnUrl(cached.oxyFileId), item);
      if (result.ok || result.reason === 'budget-spent') return result;
    }
    const expired = hasUrlExpired(item.id, now());
    if (!expired) {
      result = await persist(item.id, item);
      if (!result.ok && result.reason === 'too-large') {
        // A bridged tweet's X video over the copy's cap: X's best rendition that fits.
        const smaller = await fittingBridgedXVideo(owner.activityId, item.id);
        if (smaller) return persist(smaller, item);
      }
      if (result.ok || result.reason === 'budget-spent' || !originRefused(result)) return result;
    }
    const fresh = await readOrigin();
    if (fresh.kind === 'unreadable') return 'deferred';
    const freshUrl =
      fresh.kind === 'ok'
        ? freshUrlFor(
            item.id,
            primary.findIndex((entry) => entry.id === item.id),
            primary.length,
            fresh.media,
          )
        : undefined;
    if (!freshUrl || freshUrl === item.id) return 'unavailable';
    return persist(freshUrl, item);
  };

  const copyItem = async (item: MediaItem): Promise<RemoteItemOutcome> => {
    const result = await fetchItem(item);
    if (typeof result === 'string') return result;
    if (!result.ok) {
      if (result.reason === 'budget-spent') throw new BudgetSpent(result.retryAfterMs ?? 60_000);
      return result.permanent ? 'unavailable' : 'deferred';
    }
    let replaced = false;
    try {
      replaced = await replaceRemoteMediaWithDurableFile(
        post.id,
        item.id,
        result.media,
        stillOwnedBy(post.id, owner),
      );
    } finally {
      // An edit or a deletion may have won the race; the drain deletes the
      // file only if nothing else holds it (Oxy dedupes by content).
      if (!replaced) await enqueueFederatedMediaDeletions([result.media.oxyFileId]);
    }
    return replaced ? 'copied' : 'deferred';
  };

  const settled = await mapWithConcurrency(items, ITEM_CONCURRENCY, copyItem);
  const outcomes: RemoteItemOutcome[] = [];
  let budget: BudgetSpent | undefined;
  for (const result of settled) {
    if (result.status === 'fulfilled') outcomes.push(result.value);
    else if (result.reason instanceof BudgetSpent) budget = result.reason;
    else throw result.reason;
  }
  if (outcomes.includes('copied')) {
    await enqueueMediaMetadataEnrich(post.id).catch((error: unknown) => {
      logger.warn('[RemoteMedia] could not queue metadata for a copied post', {
        reason: error instanceof Error ? error.message : 'unknown',
      });
    });
  }
  if (budget) return { kind: 'budget-spent', items: outcomes, retryAfterMs: budget.retryAfterMs };
  return { kind: 'done', items: outcomes, refreshed: origin !== undefined };
}

/**
 * The media the origin lists for the post now. `gone` when there is no fresh
 * URL to be had (the object answers 404/410, or the post is not ActivityPub);
 * `unreadable` when it may answer later.
 */
type OriginMedia = { kind: 'ok'; media: MediaItem[] } | { kind: 'gone' } | { kind: 'unreadable' };

async function readOriginMedia(owner: RemoteMediaOwner): Promise<OriginMedia> {
  const uri = owner.activityId;
  if (owner.protocol !== 'activitypub' || !uri || !isAbsoluteHttpUrl(uri)) return { kind: 'gone' };
  const answer = await fetchActivityPubDocument(uri);
  if (answer.kind === 'ok') return { kind: 'ok', media: extractApMedia(answer.document).media };
  logger.info('[RemoteMedia] origin object unreadable', {
    host: getRemoteHost(uri),
    kind: answer.kind,
    status: answer.kind === 'status' ? answer.status : undefined,
  });
  return answer.kind === 'status' && (answer.status === 404 || answer.status === 410)
    ? { kind: 'gone' }
    : { kind: 'unreadable' };
}

/** Posts copied per cached URL: one URL is almost always one post. */
const POSTS_PER_CACHED_URL = 5;

/**
 * Copy the posts that show media the media cache just cached: an item ingestion
 * could not copy is queued to the cache, and once the cache holds it the post
 * becomes native from that copy. Never throws; a post left out is copied by the
 * next pass of `copyRemotePostMedia`.
 */
export async function copyPostsShowing(cachedUrls: readonly string[]): Promise<void> {
  for (const url of cachedUrls) {
    try {
      const postIds = await findPostsShowingRemoteMedia(url, POSTS_PER_CACHED_URL);
      for (const postId of postIds) {
        const outcome = await copyPostMediaToOxy(postId);
        if (outcome.kind === 'budget-spent') return;
      }
    } catch (error) {
      logger.warn('[RemoteMedia] could not copy the posts of a cached item', {
        reason: error instanceof Error ? error.message : 'unknown',
      });
    }
  }
}
