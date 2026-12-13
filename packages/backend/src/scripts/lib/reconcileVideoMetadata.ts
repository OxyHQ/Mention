import { sql } from 'drizzle-orm';
import { getDb, getPostgresClient } from '../../db/postgres';
import { postMedia, postVariantMedia } from '../../db/schema/postContent';
import { isOxyFileId } from '../../services/media/MediaMetadataService';
import { refreshVideoFiles } from '../../services/media/videoMetadataRefresh';
import {
  clearFeedCursor,
  readFeedCursor,
  writeFeedCursor,
} from '../../db/oxyFiles/feedCursorRepository';
import { logger } from '../../utils/logger';
import { sleep } from '../../utils/sleep';

const FILE_BATCH_SIZE = 100;
/** Where the last scheduled pass got to, so the next one goes on from there. */
export const VIDEO_RECONCILIATION_CURSOR = 'video-reconciliation';
/**
 * Pause between two batches of a pass. The hourly run (`--limit-files 100000`,
 * ~960 batches) used to send its batches back to back: 961 batches of 100
 * Oxy asset lookups in 67 s (2026-11-29 16:25:54-16:27:01), a burst that drove
 * the shared PlanetScale primary to its hourly peak through oxy-api's
 * file_variants, files and file_references reads, and ended in 334 failed
 * lookups. At 500 ms the same work spreads over ~9 minutes, well inside the
 * run's 2,670 s budget. The work and its results are unchanged.
 */
const BATCH_PAUSE_MS = 500;

export interface VideoReconciliationOptions {
  dryRun?: boolean;
  limitFiles?: number;
  afterFileId?: string;
  /**
   * Start where the last resumed run stopped, and wrap at the end: a bounded run
   * repeated covers every file, however many there are.
   */
  resume?: boolean;
  passes?: number;
  passDelaySeconds?: number;
  /** Milliseconds between two batches of a pass ({@link BATCH_PAUSE_MS}). */
  batchPauseMs?: number;
}

export interface VideoReconciliationPass {
  pass: number;
  scanned: number;
  updated: number;
  unchanged: number;
  unresolved: number;
  /** Authoritative audio assets carried by the federated video fallback. */
  excludedAudio: number;
  rowsUpdated: number;
  postsUpdated: number;
  /** End of the current scan, which is not evidence that Oxy has finished encoding. */
  reachedEnd: boolean;
  scannedThroughFileId: string | null;
  /** Never advances past an unresolved file. Null resumes from the beginning. */
  resumeAfterFileId: string | null;
}

function boundedInteger(name: string, value: number, minimum: number, maximum: number): number {
  if (!Number.isInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${name} must be an integer from ${minimum} to ${maximum}`);
  }
  return value;
}

export function readVideoReconciliationOptions(values: {
  'limit-files'?: string;
  'after-file-id'?: string;
  passes?: string;
  'pass-delay-seconds'?: string;
}): VideoReconciliationOptions {
  return {
    limitFiles: values['limit-files'] === undefined ? undefined : Number(values['limit-files']),
    afterFileId: values['after-file-id'],
    passes: values.passes === undefined ? undefined : Number(values.passes),
    passDelaySeconds:
      values['pass-delay-seconds'] === undefined ? undefined : Number(values['pass-delay-seconds']),
  };
}

/** Both indexed arms are bounded before the union; duplicate references consume one lookup. */
async function nextFiles(afterFileId: string | undefined, limit: number): Promise<string[]> {
  const rows = await getDb().execute<{ media_id: string }>(sql`
    select media_id from (
      (select distinct ${postMedia.mediaId} as media_id from ${postMedia}
        where ${postMedia.type} = 'video'
          and btrim(${postMedia.mediaId}) <> '' and ${postMedia.mediaId} !~* '^https?://'
          and ${afterFileId ? sql`${postMedia.mediaId} > ${afterFileId}` : sql`true`}
        order by media_id limit ${limit})
      union
      (select distinct ${postVariantMedia.mediaId} as media_id from ${postVariantMedia}
        where ${postVariantMedia.type} = 'video'
          and btrim(${postVariantMedia.mediaId}) <> '' and ${postVariantMedia.mediaId} !~* '^https?://'
          and ${afterFileId ? sql`${postVariantMedia.mediaId} > ${afterFileId}` : sql`true`}
        order by media_id limit ${limit})
    ) referenced_files order by media_id limit ${limit}
  `);
  return rows.map((row) => row.media_id);
}

/**
 * Reconcile complete video metadata as well as missing fields. A bounded pass
 * may finish before Oxy's asynchronous repair does: requested passes always run,
 * and operators must run a final pass after Oxy's repair inventory settles.
 * Checkpoints are emitted after committed batches to the workflow's durable log.
 */
async function runVideoMetadataReconciliation(
  options: VideoReconciliationOptions = {},
): Promise<{ passes: VideoReconciliationPass[] }> {
  const limitFiles = boundedInteger('--limit-files', options.limitFiles ?? 1000, 1, 1_000_000);
  const passes = boundedInteger('--passes', options.passes ?? 1, 1, 10);
  const delaySeconds = boundedInteger(
    '--pass-delay-seconds',
    options.passDelaySeconds ?? 60,
    0,
    600,
  );
  const batchPauseMs = boundedInteger(
    'batchPauseMs',
    options.batchPauseMs ?? BATCH_PAUSE_MS,
    0,
    10_000,
  );
  if (
    options.afterFileId !== undefined &&
    (!isOxyFileId(options.afterFileId) || options.afterFileId !== options.afterFileId.trim())
  ) {
    throw new Error('--after-file-id must name an Oxy file');
  }
  const reports: VideoReconciliationPass[] = [];
  for (let pass = 1; pass <= passes; pass += 1) {
    const resumes = options.resume === true && !options.dryRun;
    let cursor = pass === 1 ? options.afterFileId : undefined;
    if (pass === 1 && resumes && cursor === undefined) {
      cursor = await readFeedCursor(VIDEO_RECONCILIATION_CURSOR);
    }
    let retryCursor: string | undefined;
    let retryRequired = false;
    const changedPosts = new Set<string>();
    const report: VideoReconciliationPass = {
      pass,
      scanned: 0,
      updated: 0,
      unchanged: 0,
      unresolved: 0,
      excludedAudio: 0,
      rowsUpdated: 0,
      postsUpdated: 0,
      reachedEnd: false,
      scannedThroughFileId: cursor ?? null,
      resumeAfterFileId: cursor ?? null,
    };
    while (report.scanned < limitFiles) {
      const take = Math.min(FILE_BATCH_SIZE, limitFiles - report.scanned);
      const page = await nextFiles(cursor, take + 1);
      const fileIds = page.slice(0, take);
      if (!fileIds.length) {
        report.reachedEnd = true;
        if (resumes) await clearFeedCursor(VIDEO_RECONCILIATION_CURSOR);
        break;
      }
      const result = await refreshVideoFiles(fileIds, options.dryRun ?? false);
      const firstUnresolved = fileIds.findIndex((id) => result.unresolved.has(id));
      if (!retryRequired && firstUnresolved >= 0) {
        retryRequired = true;
        retryCursor = firstUnresolved === 0 ? cursor : fileIds[firstUnresolved - 1];
      }
      cursor = fileIds[fileIds.length - 1];
      report.scanned += fileIds.length;
      report.updated += result.updatedFiles.size;
      report.unresolved += result.unresolved.size;
      report.excludedAudio += result.excludedAudio.size;
      report.unchanged += fileIds.filter(
        (id) =>
          !result.updatedFiles.has(id) &&
          !result.unresolved.has(id) &&
          !result.excludedAudio.has(id),
      ).length;
      report.rowsUpdated += result.rowsUpdated;
      for (const postId of result.postIds) changedPosts.add(postId);
      report.postsUpdated = changedPosts.size;
      report.reachedEnd = page.length <= take;
      report.scannedThroughFileId = cursor;
      report.resumeAfterFileId = retryRequired
        ? (retryCursor ?? null)
        : report.reachedEnd
          ? null
          : cursor;
      if (resumes) {
        if (report.reachedEnd) await clearFeedCursor(VIDEO_RECONCILIATION_CURSOR);
        else await writeFeedCursor(VIDEO_RECONCILIATION_CURSOR, cursor);
      }
      logger.info('[reconcileVideoMetadata] checkpoint', {
        dryRun: options.dryRun ?? false,
        ...report,
      });
      if (report.reachedEnd) break;
      if (batchPauseMs > 0 && report.scanned < limitFiles) await sleep(batchPauseMs);
    }
    reports.push(report);
    logger.info('[reconcileVideoMetadata] pass finished', {
      ...report,
      upstreamRepairCompletion: 'not inferred from a metadata scan',
    });
    if (!report.reachedEnd) break;
    if (pass < passes && delaySeconds > 0) await sleep(delaySeconds * 1000);
  }
  return { passes: reports };
}

/** A reserved session keeps manual and scheduled runs mutually exclusive. */
export async function reconcileVideoMetadata(
  options: VideoReconciliationOptions = {},
): Promise<{ passes: VideoReconciliationPass[]; alreadyRunning: boolean }> {
  const connection = await getPostgresClient().reserve();
  let locked = false;
  try {
    const [result] = await connection<{ locked: boolean }[]>`
      select pg_try_advisory_lock(hashtext('mention'), hashtext('video-metadata-reconciliation')) as locked
    `;
    locked = result.locked;
    if (!locked) {
      logger.info('[reconcileVideoMetadata] skipped: another reconciliation owns the lock');
      return { passes: [], alreadyRunning: true };
    }
    return { ...(await runVideoMetadataReconciliation(options)), alreadyRunning: false };
  } finally {
    try {
      if (locked) {
        await connection`
          select pg_advisory_unlock(hashtext('mention'), hashtext('video-metadata-reconciliation'))
        `;
      }
    } finally {
      connection.release();
    }
  }
}
