/**
 * One-shot backfill: every synced post that still shows media by its remote URL
 * gets that media copied into Oxy and points at the files, like a post written
 * here (`services/media/remotePostMedia.ts`). An expired signed URL (Threads,
 * Instagram) is refetched from the post's origin object.
 *
 * Bounded and resumable: it walks the remote items in `post_media.media_id`
 * order for at most `--max-seconds`, `--concurrency` posts at a time, waits out
 * Oxy's write-budget cooldown, and prints `resumeAfter` (an opaque cursor) for
 * the next run. A copied item leaves the set; one that could not be copied stays
 * and a fresh pass (no cursor) tries it again.
 *
 *   bun packages/backend/dist/src/scripts/copyRemotePostMedia.js --dry-run
 *   bun packages/backend/dist/src/scripts/copyRemotePostMedia.js --dry-run --post <id>
 *   bun packages/backend/dist/src/scripts/copyRemotePostMedia.js --confirm=copyRemotePostMedia \
 *     --max-seconds 3000 --concurrency 6 [--expiring-only] [--after <resumeAfter>]
 *
 * The dry run reads only: posts and items by where their bytes would come from
 * (the cache's copy, the live URL, the origin for an expired URL), the hosts,
 * and the bytes Oxy would store (the cache's sizes, else the mean size of a
 * cached item of that type).
 */

import { parseArgs } from 'node:util';
import { and, eq, inArray, isNotNull, sql } from 'drizzle-orm';
import { getRemoteHost } from '../connectors/shared/url';
import { urlExpiresAt } from '../connectors/shared/urlExpiry';
import { connectPostgres, getDb } from '../db/postgres';
import { loadPostRecords } from '../db/posts/postRepository';
import { findRemoteMediaOwner, pageRemotePostMedia } from '../db/posts/remotePostMediaRepository';
import { federatedMediaCache } from '../db/schema/federation';
import { copyPostMediaToOxy, remoteItemsOf } from '../connectors/shared/remotePostMedia';
import { mapWithConcurrency } from '../utils/concurrency';
import { logger } from '../utils/logger';
import { sleep } from '../utils/sleep';
import { assertAdminMutationAllowed } from './lib/adminScriptSafety';
import { closeAdminScriptResources } from './lib/adminScriptLifecycle';

const SCRIPT = 'copyRemotePostMedia';
const PAGE_SIZE = 500;
const DEFAULT_CONCURRENCY = 4;
const MAX_CONCURRENCY = 32;
/** Exit code for "stopped before the end, or left items to retry": run again. */
const EXIT_INCOMPLETE = 75;
const TOP_HOSTS = 15;

function encodeCursor(mediaId: string): string {
  return Buffer.from(mediaId, 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): string {
  const mediaId = Buffer.from(cursor, 'base64url').toString('utf8');
  if (!mediaId.startsWith('http')) throw new Error('--after is not a cursor this script printed');
  return mediaId;
}

interface CacheFacts {
  state: string;
  sizeBytes: number | null;
  failCount: number;
  cachedAt: Date | null;
  lastAccessedAt: Date;
  nextAttemptAt: Date | null;
}

async function cacheFacts(urls: readonly string[]): Promise<Map<string, CacheFacts>> {
  if (urls.length === 0) return new Map();
  const rows = await getDb()
    .select({
      remoteUrl: federatedMediaCache.remoteUrl,
      state: federatedMediaCache.state,
      oxyFileId: federatedMediaCache.oxyFileId,
      sizeBytes: federatedMediaCache.sizeBytes,
      failCount: federatedMediaCache.failCount,
      cachedAt: federatedMediaCache.cachedAt,
      lastAccessedAt: federatedMediaCache.lastAccessedAt,
      nextAttemptAt: federatedMediaCache.nextAttemptAt,
    })
    .from(federatedMediaCache)
    .where(inArray(federatedMediaCache.remoteUrl, [...urls]));
  return new Map(
    rows.map((row) => [
      row.remoteUrl,
      { ...row, state: row.state === 'cached' && !row.oxyFileId ? 'cached-empty' : row.state },
    ]),
  );
}

/** The mean size of a cached image and of a cached video: the estimate for an item with no copy. */
async function meanCachedBytes(): Promise<{ image: number; video: number }> {
  const rows = await getDb()
    .select({
      video: sql<boolean>`${federatedMediaCache.contentType} like 'video/%'`,
      mean: sql<number>`avg(${federatedMediaCache.sizeBytes})::float8`,
    })
    .from(federatedMediaCache)
    .where(and(eq(federatedMediaCache.state, 'cached'), isNotNull(federatedMediaCache.sizeBytes)))
    .groupBy(sql`1`);
  const mean = (video: boolean) => Math.round(rows.find((row) => row.video === video)?.mean ?? 0);
  return { image: mean(false), video: mean(true) };
}

function increment(counts: Record<string, number>, key: string, by = 1): void {
  counts[key] = (counts[key] ?? 0) + by;
}

function topHosts(hosts: Record<string, number>): Record<string, number> {
  return Object.fromEntries(
    Object.entries(hosts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, TOP_HOSTS),
  );
}

/** What a run did, or on a dry run would do. */
export interface CopyRemoteMediaSummary {
  dryRun: boolean;
  posts: number;
  items: number;
  /** Dry run: items by source (`cache`, `live`, `expired`), and posts not synced. Run: outcomes. */
  byOutcome: Record<string, number>;
  byType: Record<string, number>;
  /** Cache rows of items with no usable copy, by state (`none` when there is no row). */
  byCacheState: Record<string, number>;
  hosts: Record<string, number>;
  estimatedBytes: number;
  budgetWaits: number;
  reachedEnd: boolean;
  resumeAfter: string | null;
}

interface RunOptions {
  dryRun: boolean;
  /** Only posts with an item whose URL states an expiry (Meta's `oe`, signed S3/GCS…): the first pass, before those URLs lapse. */
  expiringOnly?: boolean;
  after?: string;
  maxSeconds: number;
  concurrency: number;
}

export async function copyRemotePostMedia(options: RunOptions): Promise<CopyRemoteMediaSummary> {
  const startedAt = Date.now();
  const summary: CopyRemoteMediaSummary = {
    dryRun: options.dryRun,
    posts: 0,
    items: 0,
    byOutcome: {},
    byType: {},
    byCacheState: {},
    hosts: {},
    estimatedBytes: 0,
    budgetWaits: 0,
    reachedEnd: false,
    resumeAfter: null,
  };
  const means = options.dryRun ? await meanCachedBytes() : { image: 0, video: 0 };
  const seenPosts = new Set<string>();
  let cursor = options.after === undefined ? undefined : decodeCursor(options.after);

  for (;;) {
    if (Date.now() - startedAt >= options.maxSeconds * 1000) break;
    const page = await pageRemotePostMedia(cursor, PAGE_SIZE);
    if (page.length === 0) {
      summary.reachedEnd = true;
      break;
    }
    cursor = page[page.length - 1].mediaId;
    const rows = options.expiringOnly
      ? page.filter((row) => urlExpiresAt(row.mediaId) !== undefined)
      : page;
    const postIds = [...new Set(rows.map((row) => row.postId))].filter((id) => !seenPosts.has(id));
    for (const id of postIds) seenPosts.add(id);

    if (options.dryRun) {
      await describePosts(postIds, summary, means);
    } else {
      await copyPosts(postIds, options.concurrency, summary);
    }
    logger.info(`[${SCRIPT}] page`, {
      posts: summary.posts,
      items: summary.items,
      byOutcome: summary.byOutcome,
      resumeAfter: encodeCursor(cursor),
    });
  }
  summary.resumeAfter = summary.reachedEnd || cursor === undefined ? null : encodeCursor(cursor);
  summary.hosts = topHosts(summary.hosts);
  return summary;
}

async function describePosts(
  postIds: readonly string[],
  summary: CopyRemoteMediaSummary,
  means: { image: number; video: number },
): Promise<void> {
  const records = await loadPostRecords(postIds);
  const now = Date.now();
  for (const post of records) {
    const items = remoteItemsOf(post);
    if (items.length === 0) continue;
    summary.posts += 1;
    if (!(await findRemoteMediaOwner(post))) {
      increment(summary.byOutcome, 'post-not-synced');
      continue;
    }
    const facts = await cacheFacts(items.map((item) => item.id));
    for (const item of items) {
      summary.items += 1;
      increment(summary.byType, item.type);
      increment(summary.hosts, getRemoteHost(item.id) ?? 'unknown');
      const cached = facts.get(item.id);
      const expiresAt = urlExpiresAt(item.id);
      if (expiresAt) increment(summary.byOutcome, 'signed-url');
      if (cached?.state === 'cached') {
        increment(summary.byOutcome, 'from-cache');
        summary.estimatedBytes += cached.sizeBytes ?? 0;
        continue;
      }
      increment(summary.byCacheState, cached?.state ?? 'none');
      increment(
        summary.byOutcome,
        expiresAt && expiresAt.getTime() <= now ? 'expired-refetch-origin' : 'from-url',
      );
      summary.estimatedBytes += item.type === 'video' ? means.video : means.image;
    }
  }
}

async function copyPosts(
  postIds: readonly string[],
  concurrency: number,
  summary: CopyRemoteMediaSummary,
): Promise<void> {
  let pending = [...postIds];
  while (pending.length > 0) {
    let waitMs = 0;
    const retry: string[] = [];
    const settled = await mapWithConcurrency(pending, concurrency, async (postId) => {
      const outcome = await copyPostMediaToOxy(postId);
      if (outcome.kind === 'not-synced') {
        increment(summary.byOutcome, 'post-not-synced');
        return;
      }
      summary.posts += 1;
      for (const item of outcome.items) {
        summary.items += 1;
        increment(summary.byOutcome, item);
      }
      if (outcome.kind === 'budget-spent') {
        retry.push(postId);
        waitMs = Math.max(waitMs, outcome.retryAfterMs);
      }
    });
    for (const result of settled) {
      if (result.status === 'rejected') {
        increment(summary.byOutcome, 'error');
        logger.warn(`[${SCRIPT}] a post failed`, {
          reason: result.reason instanceof Error ? result.reason.message : 'unknown',
        });
      }
    }
    if (retry.length === 0) return;
    summary.budgetWaits += 1;
    logger.info(`[${SCRIPT}] Oxy's write budget is spent; waiting`, { waitMs });
    await sleep(waitMs);
    pending = retry;
  }
}

/** Read-only: where each remote item of one post stands. */
async function describeOnePost(postId: string): Promise<void> {
  const [post] = await loadPostRecords([postId]);
  if (!post) {
    logger.info(`[${SCRIPT}] no such post`);
    return;
  }
  const owner = await findRemoteMediaOwner(post);
  const items = remoteItemsOf(post);
  const facts = await cacheFacts(items.map((item) => item.id));
  logger.info(`[${SCRIPT}] post`, {
    synced: owner !== undefined,
    protocol: owner?.protocol,
    remoteItems: items.length,
    items: items.map((item, index) => {
      const cached = facts.get(item.id);
      return {
        index,
        type: item.type,
        host: getRemoteHost(item.id),
        expiresAt: urlExpiresAt(item.id)?.toISOString(),
        cache: cached
          ? {
              state: cached.state,
              failCount: cached.failCount,
              sizeBytes: cached.sizeBytes,
              cachedAt: cached.cachedAt?.toISOString(),
              lastAccessedAt: cached.lastAccessedAt.toISOString(),
              nextAttemptAt: cached.nextAttemptAt?.toISOString(),
            }
          : 'none',
      };
    }),
  });
}

function wholeNumber(value: string | undefined, name: string, fallback: number, max: number) {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > max) {
    throw new Error(`--${name} must be a whole number from 1 to ${max}`);
  }
  return parsed;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      'dry-run': { type: 'boolean', default: false },
      // Read by `assertAdminMutationAllowed`; `parseArgs` refuses what it is not told.
      confirm: { type: 'string' },
      post: { type: 'string' },
      after: { type: 'string' },
      'max-seconds': { type: 'string' },
      concurrency: { type: 'string' },
      'expiring-only': { type: 'boolean', default: false },
    },
  });
  const dryRun = values['dry-run'];
  try {
    assertAdminMutationAllowed({ scriptName: SCRIPT, dryRun });
    await connectPostgres();
    if (values.post !== undefined) {
      if (dryRun) {
        await describeOnePost(values.post);
      } else {
        const outcome = await copyPostMediaToOxy(values.post);
        logger.info(`[${SCRIPT}] post copied`, { outcome });
        if (outcome.kind !== 'done' || outcome.items.some((item) => item !== 'copied')) {
          process.exitCode = EXIT_INCOMPLETE;
        }
      }
      return;
    }
    const summary = await copyRemotePostMedia({
      dryRun,
      expiringOnly: values['expiring-only'],
      after: values.after,
      maxSeconds: wholeNumber(values['max-seconds'], 'max-seconds', 3000, 86_400),
      concurrency: wholeNumber(
        values.concurrency,
        'concurrency',
        DEFAULT_CONCURRENCY,
        MAX_CONCURRENCY,
      ),
    });
    // Printed whole, not through the logger: the operator (and the chained
    // workflow run) reads the counts, the hosts and the cursor back from it.
    console.log(JSON.stringify({ msg: `[${SCRIPT}] complete`, ...summary }));
    if (summary.resumeAfter) console.log(`RESUME_AFTER=${summary.resumeAfter}`);
    if (!summary.reachedEnd) process.exitCode = EXIT_INCOMPLETE;
  } finally {
    await closeAdminScriptResources();
  }
}

if (require.main === module) {
  main()
    .then(() => process.exit(process.exitCode ?? 0))
    .catch((error) => {
      logger.error(`[${SCRIPT}] failed`, error);
      process.exit(1);
    });
}
