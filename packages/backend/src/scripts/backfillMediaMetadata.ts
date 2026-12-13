/**
 * One-shot backfill: copy Oxy intrinsic media metadata onto post content.media[].
 *
 * Run after Oxy's `backfillFileMediaMetadata` so by-ids returns width/height/
 * durationSec/orientation/aspectRatio. Posts with remote URLs that were cached
 * to Oxy file ids are enriched via the same path; AP pre-cached dims remain
 * until Oxy wins on enrich.
 *
 * Runnable as a Fargate one-shot:
 *   bun packages/backend/dist/src/scripts/backfillMediaMetadata.js
 *   bun packages/backend/dist/src/scripts/backfillMediaMetadata.js --dry-run
 */

import type { MediaItem } from '@mention/shared-types';
import { parseArgs } from 'node:util';
import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import { connectPostgres, getDb } from '../db/postgres';
import { posts } from '../db/schema/posts';
import { postContentVariants, postMedia, postVariantMedia } from '../db/schema/postContent';
import { federatedMediaCache } from '../db/schema/federation';
import { findPostRecords } from '../db/posts/postRepository';
import {
  mediaMetadataChanged,
  mediaMetadataService,
  isOxyFileId,
  isRejectedHlsGeneration,
  mergeMediaItem,
  readPersistedMediaFields,
  type MediaMetadataEnrichment,
} from '../services/media/MediaMetadataService';
import { invalidate as invalidatePostDetailCache } from '../services/posts/postDetailCache';
import { logger } from '../utils/logger';
import { assertAdminMutationAllowed } from './lib/adminScriptSafety';
import { closeAdminScriptResources } from './lib/adminScriptLifecycle';
import {
  applyFileMediaMetadata,
  type FileMediaMetadataWrite,
} from '../services/media/mediaMetadataPersistence';
import {
  reconcileVideoMetadata,
  readVideoReconciliationOptions,
} from './lib/reconcileVideoMetadata';
import { sleep } from '../utils/sleep';

const DEFAULT_PAGE_SIZE = 200;

/** Exit code for "finished, but some posts could not be resolved". Mirrors `backfillFederatedPostAuthors`. */
const EXIT_INCOMPLETE = 75;

export interface BackfillMediaMetadataResult {
  scanned: number;
  updated: number;
  skipped: number;
  /**
   * Posts left un-repaired because Oxy could not answer for their assets — a
   * 429, a timeout, a 5xx. NOT the same as `skipped`, which means "nothing to
   * do": these still need the work, and the run says so rather than reporting a
   * clean sweep over a set it silently failed to resolve.
   */
  unresolved: number;
  /**
   * Media items that GAINED a fact (absent before, Oxy's now), counted per
   * fact: `dimensions` (width and height), `durationSec`, `sizeBytes`,
   * `hasAudio`, and `noAudio` of those a video Oxy found silent. On a dry run
   * these are what a write would fill. Counted over `post_media`.
   */
  filled?: MediaFactsFilled;
  /**
   * Posts with a video on a remote URL Oxy never mirrored and missing a fact:
   * no source to ask, so the sweep never visits them; counted once per run.
   */
  remoteOnly?: number;
  /**
   * When the last post the sweep looked at was created (its uuid v7 id's time),
   * ISO 8601: pass it as `--after-time` to resume. A time, not the id: the
   * logger redacts post ids, and an operator reads the cursor from the log.
   */
  resumeAfterTime?: string | null;
  /** False when the sweep stopped at its time budget before the last candidate. */
  reachedEnd?: boolean;
}

export interface MediaFactsFilled {
  dimensions: number;
  durationSec: number;
  sizeBytes: number;
  hasAudio: number;
  noAudio: number;
}

/** Add to `filled` the facts `next` has that `previous` did not. */
export function countFilledFacts(
  filled: MediaFactsFilled,
  previous: readonly MediaItem[],
  next: readonly MediaItem[],
): void {
  next.forEach((item, index) => {
    const prev = previous[index];
    if (!prev) return;
    if ((prev.width === undefined || prev.height === undefined) && item.width && item.height) {
      filled.dimensions += 1;
    }
    if (prev.durationSec === undefined && item.durationSec !== undefined) filled.durationSec += 1;
    if (prev.sizeBytes === undefined && item.sizeBytes !== undefined) filled.sizeBytes += 1;
    if (prev.hasAudio === undefined && item.hasAudio !== undefined) {
      filled.hasAudio += 1;
      if (item.hasAudio === false) filled.noAudio += 1;
    }
  });
}

/**
 * Whether a post's media still lacks a fact Oxy can supply: only an Oxy file
 * can be asked about, so a remote URL Oxy never mirrored is never a candidate
 * (the sweep counts those posts apart, `remoteOnly`).
 */
export function mediaNeedsEnrichment(items: MediaItem[]): boolean {
  return items.some(
    (item) =>
      isOxyFileId(item.id) &&
      (item.width === undefined ||
        item.height === undefined ||
        (item.type === 'video' &&
          (item.durationSec === undefined ||
            item.hlsReadyAt === undefined ||
            item.sizeBytes === undefined ||
            item.hasAudio === undefined))),
  );
}

/** Attempts for one page's Oxy lookup, and the base of the exponential wait. */
const OXY_LOOKUP_ATTEMPTS = 4;
const OXY_LOOKUP_BACKOFF_MS = 2_000;

/**
 * One page's Oxy lookup, retried on failure with an exponential wait.
 *
 * Oxy rate-limits its service endpoints, and a sweep is exactly the traffic
 * shape that trips it: a long run of back-to-back batch requests from one
 * caller. A 429 is not a verdict about those assets, it is "ask again later" —
 * and `enrichFromOxy` cannot tell the caller which it was, it just returns the
 * items unchanged. Retrying here is what keeps a throttled page from being
 * silently recorded as a page with nothing to do.
 *
 * Bounded, and it gives up rather than blocking the sweep: the caller counts
 * those posts as `unresolved`, the run reports them, and a re-run picks them up
 * because they never left the candidate set.
 */
async function enrichWithRetry(media: MediaItem[]): Promise<MediaMetadataEnrichment> {
  // Nothing to ask Oxy about — every item is a remote URL the cache never
  // mirrored. `enrichFromOxy` returns the SAME array in that case, which is
  // also how it reports a failed lookup, so without this check a page of purely
  // federated media would be retried four times and then counted `unresolved`.
  // The two cases are told apart here rather than by the identity test below,
  // because only one of them had a question to fail at.
  if (!media.some((item) => isOxyFileId(item.id)))
    return { items: media.map((item) => ({ ...item })), rejectedHls: new Map() };

  let enriched: MediaMetadataEnrichment = { items: media, rejectedHls: new Map() };
  for (let attempt = 1; attempt <= OXY_LOOKUP_ATTEMPTS; attempt += 1) {
    enriched = await mediaMetadataService.enrichFromOxyWithRejections(media);
    if (enriched.items !== media) return enriched;
    if (attempt === OXY_LOOKUP_ATTEMPTS) break;
    const wait = OXY_LOOKUP_BACKOFF_MS * 2 ** (attempt - 1);
    logger.warn('[backfillMediaMetadata] Oxy lookup failed; retrying', {
      attempt,
      of: OXY_LOOKUP_ATTEMPTS,
      waitMs: wait,
      ids: media.length,
    });
    await sleep(wait);
  }
  return enriched;
}

/** Refresh valid but stale metadata after Oxy replaces a video's encoding profile. */
async function refreshFileMediaMetadata(
  fileId: string,
  pageSize: number,
  dryRun: boolean,
): Promise<BackfillMediaMetadataResult> {
  const db = getDb();
  const result: BackfillMediaMetadataResult = { scanned: 0, updated: 0, skipped: 0, unresolved: 0 };
  let lastId: string | undefined;
  for (;;) {
    // Both arms start at the media_id index; a targeted repair never scans or
    // hydrates every post to find the few references to one file.
    const page = await db.execute<{ id: string }>(sql`
      select id from (
        select ${postMedia.postId} as id from ${postMedia}
          where ${postMedia.mediaId} = ${fileId} and ${postMedia.type} = 'video'
        union
        select ${postContentVariants.postId} as id from ${postVariantMedia}
          join ${postContentVariants} on ${postContentVariants.id} = ${postVariantMedia.variantId}
          where ${postVariantMedia.mediaId} = ${fileId} and ${postVariantMedia.type} = 'video'
      ) references_file
      where ${lastId ? sql`id > ${lastId}` : sql`true`}
      order by id limit ${pageSize}
    `);
    if (page.length === 0) break;
    const postIds = page.map((row) => row.id);
    lastId = postIds[postIds.length - 1];
    result.scanned += page.length;
    const [sharedRows, variantRows] = await Promise.all([
      db
        .select({ media: postMedia, postId: postMedia.postId })
        .from(postMedia)
        .where(
          and(
            inArray(postMedia.postId, postIds),
            eq(postMedia.mediaId, fileId),
            eq(postMedia.type, 'video'),
          ),
        ),
      db
        .select({ media: postVariantMedia, postId: postContentVariants.postId })
        .from(postVariantMedia)
        .innerJoin(postContentVariants, eq(postContentVariants.id, postVariantMedia.variantId))
        .where(
          and(
            inArray(postContentVariants.postId, postIds),
            eq(postVariantMedia.mediaId, fileId),
            eq(postVariantMedia.type, 'video'),
          ),
        ),
    ]);
    const rows = [...sharedRows, ...variantRows];
    const current: MediaItem[] = rows.map(({ media }) => ({
      id: media.mediaId,
      type: 'video',
      ...readPersistedMediaFields({ ...media, hlsReadyAt: media.hlsReadyAt?.toISOString() }),
    }));
    const lookup: MediaItem[] = [{ id: fileId, type: 'video' }];
    const resolution = await enrichWithRetry(lookup);
    const [resolved] = resolution.items;
    const rejectedHlsReadyAt = resolution.rejectedHls.get(fileId);
    const metadata = resolved ? readPersistedMediaFields({ ...resolved }) : {};
    // Start the lookup without old values, so a missing or not-yet-repaired
    // asset cannot borrow its old dimensions or ladder stamp and look complete.
    if (
      !rejectedHlsReadyAt &&
      (!metadata.width ||
        !metadata.height ||
        !metadata.durationSec ||
        !metadata.orientation ||
        !metadata.aspectRatio ||
        !metadata.hlsReadyAt)
    ) {
      result.unresolved += page.length;
    } else {
      const sharedWrites: FileMediaMetadataWrite[] = [];
      const variantWrites: FileMediaMetadataWrite[] = [];
      rows.forEach((row, index) => {
        const previous = current[index];
        if (!previous) return;
        const item = mergeMediaItem(previous, metadata);
        if (rejectedHlsReadyAt) {
          if (!isRejectedHlsGeneration(previous.hlsReadyAt, rejectedHlsReadyAt)) return;
          delete item.hlsReadyAt;
        }
        if (!mediaMetadataChanged([previous], [item])) return;
        const writes = index < sharedRows.length ? sharedWrites : variantWrites;
        writes.push({
          rowId: row.media.id,
          postId: row.postId,
          item,
          previousHlsReadyAt: previous.hlsReadyAt ?? null,
          rejectedHlsReadyAt,
        });
      });
      const writes = [...sharedWrites, ...variantWrites];
      let changed = writes;
      if (!dryRun) {
        changed = await db.transaction(async (tx) => {
          const sharedUpdated = await applyFileMediaMetadata(postMedia, sharedWrites, tx);
          const variantUpdated = await applyFileMediaMetadata(postVariantMedia, variantWrites, tx);
          return [
            ...sharedWrites.filter((write) => sharedUpdated.has(write.rowId)),
            ...variantWrites.filter((write) => variantUpdated.has(write.rowId)),
          ];
        });
      }
      const changedPosts = new Set(changed.map((write) => write.postId));
      if (!dryRun) for (const postId of changedPosts) await invalidatePostDetailCache(postId);
      const updated = changedPosts.size;
      result.updated += updated;
      result.skipped += page.length - updated;
    }
    logger.info('[backfillMediaMetadata] progress', { dryRun, fileId, ...result });
    if (page.length < pageSize) break;
  }
  return result;
}

/** The creation time a uuid v7 id carries (its first 48 bits, ms), ISO 8601; null for any other id. */
export function uuidV7Time(id: string | null): string | null {
  if (!id || !/^[0-9a-f]{8}-[0-9a-f]{4}-7/i.test(id)) return null;
  const ms = Number.parseInt(id.slice(0, 8) + id.slice(9, 13), 16);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** The smallest uuid v7 of an instant: every post created at or after it sorts after it. */
export function uuidV7Floor(time: string): string {
  const ms = Date.parse(time);
  if (!Number.isFinite(ms) || ms < 0) throw new Error('--after-time must be an ISO 8601 time');
  const hex = Math.trunc(ms).toString(16).padStart(12, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-7000-8000-000000000000`;
}

export async function backfillMediaMetadata(
  opts: {
    batchSize?: number;
    dryRun?: boolean;
    fileId?: string;
    /** Resume with the posts created at or after this time (`resumeAfterTime` of an earlier run). */
    afterTime?: string;
    /** Stop after the page that crosses this many seconds, with a resume cursor. */
    maxSeconds?: number;
    /** Test seam: the clock, in ms. */
    now?: () => number;
  } = {},
): Promise<BackfillMediaMetadataResult> {
  const pageSize = opts.batchSize ?? DEFAULT_PAGE_SIZE;
  const dryRun = opts.dryRun ?? false;
  if (opts.fileId !== undefined) {
    if (!isOxyFileId(opts.fileId) || opts.fileId !== opts.fileId.trim()) {
      throw new Error('--file-id must name one Oxy file, not a remote URL');
    }
    return refreshFileMediaMetadata(opts.fileId, pageSize, dryRun);
  }

  // "Has at least one media row that still NEEDS enriching", as an EXISTS over
  // the child table. It replaces a plain "has any media row" probe, and the
  // difference is not an optimization — it is what makes the sweep finishable.
  //
  // The old filter hydrated the full content graph of EVERY post carrying media
  // and then discarded most of them in {@link mediaNeedsEnrichment}. With the
  // whole corpus in that set and no persisted cursor, a run stopped by its
  // container timeout restarts from `posts.id` order at the top and re-hydrates
  // the same already-enriched prefix, so the backlog at the far end is never
  // reached. Filtering here means a repaired post LEAVES the candidate set, and
  // a re-run resumes over what is left.
  //
  // The predicate mirrors {@link mediaNeedsEnrichment} exactly, with the same
  // discriminator: an id that is not an `http(s)` URL is an Oxy file id we can
  // ask Oxy about. A remote URL Oxy never mirrored has no source, so it is no
  // candidate: visited, it was re-read on every run from the top, and a sweep
  // over a large federated corpus spent its whole time bound there.
  // `mediaNeedsEnrichment` remains the authority — this only narrows what is
  // hydrated — but a NARROWER predicate here would silently skip rows the
  // authority would have repaired, so `backfillMediaMetadata.test.ts` seeds one
  // post per arm and asserts the two agree.
  const baseFilter = sql`exists (
    select 1 from ${postMedia}
    where ${postMedia.postId} = ${posts.id}
      and ${postMedia.mediaId} !~* '^https?://'
      and (${postMedia.width} is null
        or ${postMedia.height} is null
        or (${postMedia.type} = 'video'
          and (${postMedia.durationSec} is null or ${postMedia.hlsReadyAt} is null
            or coalesce(${postMedia.sizeBytes}, ${postMedia.legacySizeBytes}) is null
            or ${postMedia.hasAudio} is null)))
  )`;
  const now = opts.now ?? Date.now;
  const startedAt = now();
  const [remote] = await getDb().execute<{ posts: number | string }>(sql`
    select count(distinct ${postMedia.postId}) as posts from ${postMedia}
    where ${postMedia.type} = 'video' and ${postMedia.mediaId} ~* '^https?://'
      and (${postMedia.orientation} is null or ${postMedia.durationSec} is null)
  `);
  const remoteOnly = Number(remote?.posts ?? 0);
  let reachedEnd = false;

  let scanned = 0;
  let updated = 0;
  let skipped = 0;
  let unresolved = 0;
  const filled: MediaFactsFilled = {
    dimensions: 0,
    durationSec: 0,
    sizeBytes: 0,
    hasAudio: 0,
    noAudio: 0,
  };
  let lastId: string | null = opts.afterTime === undefined ? null : uuidV7Floor(opts.afterTime);
  /** The page's identity-guarded intrinsic writes, applied together. */
  const pendingWrites: FileMediaMetadataWrite[] = [];

  for (;;) {
    const rows = await findPostRecords(
      lastId ? and(baseFilter, gt(posts.id, lastId)) : baseFilter,
      { orderBy: [asc(posts.id)], limit: pageSize },
    );

    if (rows.length === 0) {
      reachedEnd = true;
      break;
    }

    /**
     * ONE Oxy lookup per page, not per post.
     *
     * `enrichFromOxy` was called inside the row loop, so a page of 200 posts
     * was 200 round trips to `/assets/service/by-ids` carrying one to four ids
     * each — and Oxy rate-limits its service endpoints. Measured on the first
     * production run: a wall of `status 429`, each one leaving that post
     * un-enriched while the sweep counted it as "nothing to do". The SDK
     * already chunks at 100 ids per request, so handing it the whole page's
     * media turns those 200 requests into a handful.
     *
     * The concatenation is order-preserving and `enrichFromOxy` returns one
     * item per input item, so each post's slice comes back at the same offset.
     * That is the contract this relies on, and `mediaMetadataService.test.ts`
     * pins it.
     */
    const mediaRows = await getDb()
      .select()
      .from(postMedia)
      .where(
        inArray(
          postMedia.postId,
          rows.map((row) => row.id),
        ),
      )
      .orderBy(postMedia.position);
    const mediaByPost = new Map<string, typeof mediaRows>();
    for (const media of mediaRows) {
      const group = mediaByPost.get(media.postId) ?? [];
      group.push(media);
      mediaByPost.set(media.postId, group);
    }
    const pageCandidates = rows.map((row) => {
      const media = mediaByPost.get(row.id)?.map((entry) => ({
        id: entry.mediaId,
        type: entry.type,
        ...readPersistedMediaFields({ ...entry, hlsReadyAt: entry.hlsReadyAt?.toISOString() }),
      }));
      return Array.isArray(media) && media.length > 0 && mediaNeedsEnrichment(media) ? media : null;
    });
    const flatMedia = pageCandidates.flatMap((media) => media ?? []);
    let enrichedFlat = flatMedia;
    let rejectedHls: ReadonlyMap<string, string> = new Map();
    let pageResolved = true;
    if (flatMedia.length > 0) {
      const resolution = await enrichWithRetry(flatMedia);
      enrichedFlat = resolution.items;
      rejectedHls = resolution.rejectedHls;
      // `enrichFromOxy` returns the items UNCHANGED when the lookup failed, and
      // an unchanged item is indistinguishable from "Oxy has nothing to add".
      // Identity is the only signal available, and it is the honest one: it is
      // the same array object only on the failure path.
      pageResolved = enrichedFlat !== flatMedia;
    }

    let offset = 0;
    for (let index = 0; index < rows.length; index += 1) {
      const row = rows[index];
      scanned += 1;
      lastId = row.id;
      const current = pageCandidates[index];
      if (!current) {
        skipped += 1;
        continue;
      }

      const enriched = enrichedFlat.slice(offset, offset + current.length);
      offset += current.length;

      if (!pageResolved) {
        unresolved += 1;
        continue;
      }

      if (!mediaMetadataChanged(current, enriched)) {
        skipped += 1;
        continue;
      }

      countFilledFacts(filled, current, enriched);

      if (dryRun) {
        updated += 1;
        continue;
      }

      const captured = mediaByPost.get(row.id) ?? [];
      enriched.forEach((item, index) => {
        const previous = captured[index];
        if (!previous || previous.mediaId !== item.id) return;
        pendingWrites.push({
          rowId: previous.id,
          postId: row.id,
          item,
          previousHlsReadyAt: previous.hlsReadyAt?.toISOString() ?? null,
          rejectedHlsReadyAt: rejectedHls.get(item.id),
        });
      });
    }

    if (pendingWrites.length > 0) {
      const changed = await applyFileMediaMetadata(postMedia, pendingWrites);
      const changedPosts = new Set(
        pendingWrites.filter((write) => changed.has(write.rowId)).map((write) => write.postId),
      );
      updated += changedPosts.size;
      skipped += new Set(pendingWrites.map((write) => write.postId)).size - changedPosts.size;
      for (const postId of changedPosts) await invalidatePostDetailCache(postId);
      pendingWrites.length = 0;
    }

    // A progress line per page, at INFO.
    //
    // The run is bounded by its container's `timeout` (3300s in
    // `run-media-metadata-backfill.yml`) and holds no cursor, so a sweep that
    // outlives the bound is SIGTERMed — and the summary below never runs. On a
    // write run that costs only the total, since the writes are committed and a
    // repaired post leaves the candidate set. On a DRY run it costs everything:
    // the whole point of the preview is the number, and a killed preview
    // reported nothing at all. Per page, the number survives in the log
    // whatever happens to the process.
    logger.info('[backfillMediaMetadata] progress', {
      dryRun,
      scanned,
      updated,
      skipped,
      unresolved,
      remoteOnly,
      filled,
      resumeAfterTime: uuidV7Time(lastId),
    });

    if (rows.length < pageSize) {
      reachedEnd = true;
      break;
    }
    // Stop cleanly inside the container's bound, so the summary (and the cursor
    // to resume from) is always printed: a run killed by its timeout reported
    // nothing at all.
    if (opts.maxSeconds !== undefined && now() - startedAt >= opts.maxSeconds * 1000) break;
  }

  return {
    scanned,
    updated,
    skipped,
    unresolved,
    remoteOnly,
    filled,
    resumeAfterTime: uuidV7Time(lastId),
    reachedEnd,
  };
}

/** What {@link backfillRemoteFromCache} did. */
export interface RemoteFromCacheResult {
  scanned: number;
  updated: number;
  unresolved: number;
  filled: MediaFactsFilled;
  resumeAfterTime: string | null;
  reachedEnd: boolean;
}

const REMOTE_PAGE_SIZE = 100;

/**
 * Remote videos whose bytes the media cache already holds. A post's video on a
 * remote URL keeps that URL as its id, but the proxy's cache-on-access
 * (`recordAccessAndMaybeEnqueue`) may have copied the bytes to an Oxy file
 * (`federated_media_cache`, state `cached`), and Oxy probed that copy: its
 * width, height, duration, size and audio track describe the remote video. This
 * copies them onto the row (the id stays the remote URL), so no remote server is
 * ever fetched. Keyset over the cache's ids, resumable by time like the sweep.
 */
export async function backfillRemoteFromCache(
  opts: { dryRun?: boolean; afterTime?: string; maxSeconds?: number; now?: () => number } = {},
): Promise<RemoteFromCacheResult> {
  const dryRun = opts.dryRun ?? false;
  const now = opts.now ?? Date.now;
  const startedAt = now();
  const db = getDb();
  const filled: MediaFactsFilled = {
    dimensions: 0,
    durationSec: 0,
    sizeBytes: 0,
    hasAudio: 0,
    noAudio: 0,
  };
  let scanned = 0;
  let updated = 0;
  let unresolved = 0;
  let reachedEnd = false;
  let lastId: string | null = opts.afterTime === undefined ? null : uuidV7Floor(opts.afterTime);
  for (;;) {
    // Driven from the cache (its state index, then post_media's media_id index):
    // a page is the next cached copies that a video row still lacking a fact
    // names, then every such row of theirs.
    const missing = sql`(${postMedia.width} is null or ${postMedia.height} is null
      or ${postMedia.durationSec} is null
      or coalesce(${postMedia.sizeBytes}, ${postMedia.legacySizeBytes}) is null
      or ${postMedia.hasAudio} is null)`;
    const entries = await db
      .select({
        id: federatedMediaCache.id,
        remoteUrl: federatedMediaCache.remoteUrl,
        fileId: federatedMediaCache.oxyFileId,
      })
      .from(federatedMediaCache)
      .where(
        and(
          eq(federatedMediaCache.state, 'cached'),
          sql`${federatedMediaCache.oxyFileId} is not null`,
          lastId ? gt(federatedMediaCache.id, lastId) : undefined,
          sql`exists (select 1 from ${postMedia} where ${postMedia.mediaId} = ${federatedMediaCache.remoteUrl}
            and ${postMedia.type} = 'video' and ${missing})`,
        ),
      )
      .orderBy(asc(federatedMediaCache.id))
      .limit(REMOTE_PAGE_SIZE);
    if (entries.length === 0) {
      reachedEnd = true;
      break;
    }
    lastId = entries[entries.length - 1].id;
    const fileByUrl = new Map(entries.map((entry) => [entry.remoteUrl, entry.fileId]));
    const rows = (
      await db
        .select({ media: postMedia })
        .from(postMedia)
        .where(
          and(
            inArray(postMedia.mediaId, [...fileByUrl.keys()]),
            eq(postMedia.type, 'video'),
            missing,
          ),
        )
    ).map(({ media }) => ({ media, fileId: fileByUrl.get(media.mediaId) ?? null }));
    scanned += rows.length;
    let assets: Awaited<ReturnType<typeof mediaMetadataService.resolveOxyAssets>>;
    try {
      assets = await mediaMetadataService.resolveOxyAssets(
        rows.map((row) => row.fileId).filter((id): id is string => Boolean(id)),
      );
    } catch (error) {
      logger.warn('[backfillMediaMetadata] cache lookup failed', {
        error: error instanceof Error ? error.message : String(error),
      });
      unresolved += rows.length;
      continue;
    }
    const writes: FileMediaMetadataWrite[] = [];
    for (const { media, fileId } of rows) {
      const asset = fileId ? assets.get(fileId) : undefined;
      if (!asset) {
        unresolved += 1;
        continue;
      }
      const previous: MediaItem = {
        id: media.mediaId,
        type: 'video',
        ...readPersistedMediaFields({ ...media, hlsReadyAt: media.hlsReadyAt?.toISOString() }),
      };
      // The copy's intrinsic facts only: its HLS stamp and poster name the Oxy
      // file, which this row (still the remote URL) does not play.
      const facts = readPersistedMediaFields({ ...asset, sizeBytes: asset.size });
      delete facts.hlsReadyAt;
      delete facts.posterRevision;
      delete facts.mime;
      const item = mergeMediaItem(previous, facts);
      if (!mediaMetadataChanged([previous], [item])) continue;
      countFilledFacts(filled, [previous], [item]);
      writes.push({
        rowId: media.id,
        postId: media.postId,
        item,
        previousHlsReadyAt: previous.hlsReadyAt ?? null,
      });
    }
    if (writes.length > 0) {
      if (dryRun) {
        updated += writes.length;
      } else {
        const changed = await applyFileMediaMetadata(postMedia, writes);
        updated += changed.size;
        for (const postId of new Set(
          writes.filter((w) => changed.has(w.rowId)).map((w) => w.postId),
        )) {
          await invalidatePostDetailCache(postId);
        }
      }
    }
    logger.info('[backfillMediaMetadata] remote-from-cache progress', {
      dryRun,
      scanned,
      updated,
      unresolved,
      filled,
      resumeAfterTime: uuidV7Time(lastId),
    });
    if (entries.length < REMOTE_PAGE_SIZE) {
      reachedEnd = true;
      break;
    }
    if (opts.maxSeconds !== undefined && now() - startedAt >= opts.maxSeconds * 1000) break;
  }
  return { scanned, updated, unresolved, filled, resumeAfterTime: uuidV7Time(lastId), reachedEnd };
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      'dry-run': { type: 'boolean', default: false },
      // Read by `assertAdminMutationAllowed`; `parseArgs` refuses what it is not told.
      confirm: { type: 'string' },
      'file-id': { type: 'string' },
      'refresh-videos': { type: 'boolean', default: false },
      'remote-from-cache': { type: 'boolean', default: false },
      'limit-files': { type: 'string' },
      'after-file-id': { type: 'string' },
      passes: { type: 'string' },
      'pass-delay-seconds': { type: 'string' },
      'after-time': { type: 'string' },
      'max-seconds': { type: 'string' },
    },
  });
  const dryRun = values['dry-run'];
  const fileId = values['file-id'];
  const refreshVideos = values['refresh-videos'];
  if (refreshVideos && fileId !== undefined) {
    throw new Error('--refresh-videos and --file-id are mutually exclusive');
  }
  if (
    !refreshVideos &&
    ['limit-files', 'after-file-id', 'passes', 'pass-delay-seconds'].some(
      (key) => values[key as keyof typeof values] !== undefined,
    )
  ) {
    throw new Error('Reconciliation limits/cursors require --refresh-videos');
  }

  try {
    assertAdminMutationAllowed({
      scriptName: 'backfillMediaMetadata',
      dryRun,
    });
    await connectPostgres();
    if (refreshVideos) {
      const options = readVideoReconciliationOptions(values);
      // Without an explicit start, a run goes on where the last one stopped.
      const result = await reconcileVideoMetadata({
        dryRun,
        resume: options.afterFileId === undefined,
        ...options,
      });
      logger.info('[backfillMediaMetadata] video reconciliation finished', { dryRun, ...result });
      if (result.alreadyRunning) return;
      const last = result.passes[result.passes.length - 1];
      if (!last?.reachedEnd || last.unresolved > 0) process.exitCode = EXIT_INCOMPLETE;
      return;
    }
    const maxSeconds =
      values['max-seconds'] === undefined ? undefined : Number(values['max-seconds']);
    if (maxSeconds !== undefined && !(Number.isInteger(maxSeconds) && maxSeconds > 0)) {
      throw new Error('--max-seconds must be a positive whole number');
    }
    if (values['remote-from-cache']) {
      const result = await backfillRemoteFromCache({
        dryRun,
        afterTime: values['after-time'],
        maxSeconds,
      });
      logger.info('[backfillMediaMetadata] remote-from-cache complete', { dryRun, ...result });
      if (!result.reachedEnd || result.unresolved > 0) process.exitCode = EXIT_INCOMPLETE;
      return;
    }
    const result = await backfillMediaMetadata({
      dryRun,
      fileId,
      afterTime: values['after-time'],
      maxSeconds,
    });
    logger.info('[backfillMediaMetadata] complete', { dryRun, fileId, ...result });
    if (result.reachedEnd === false) process.exitCode = EXIT_INCOMPLETE;
    // A sweep that could not resolve some posts is INCOMPLETE, not failed:
    // everything it did write is committed, and the posts it missed never left
    // the candidate set, so a re-run picks them up. Saying so with a distinct
    // exit code is what lets the workflow tell "re-run me" apart from "the
    // script threw" — the same split `backfillFederatedPostAuthors` uses.
    if (result.unresolved > 0) process.exitCode = EXIT_INCOMPLETE;
  } finally {
    await closeAdminScriptResources();
  }
}

if (require.main === module) {
  main()
    // `process.exitCode` and not `exit(0)`: `main` sets EXIT_INCOMPLETE when the
    // sweep left posts unresolved, and exiting zero here would erase it.
    .then(() => process.exit(process.exitCode ?? 0))
    .catch((error) => {
      logger.error('[backfillMediaMetadata] failed', error);
      process.exit(1);
    });
}
