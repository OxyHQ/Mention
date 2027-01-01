/**
 * Build every SEO sitemap when the cached catalog is due (`services/webshell/seoSitemap.ts`).
 *
 * Run as a scheduled one-shot ECS task from the live `mention` task definition
 * with this command (oxy-infra `app-mention-sitemaps.tf`), never inside a task
 * serving requests: the build streams every eligible post and gzips 64 shards,
 * and on the scheduler leader it pinned a 0.5 vCPU serving task at 100% CPU
 * (that task died during the 07:42Z build on 2026-10-19). The schedule fires
 * more often than the six-hour refresh,
 * and due-ness is read from the catalog in Redis, so a missed or failed run is
 * retried by the next one and a flushed cache is rebuilt within one interval.
 * A failure exits non-zero and leaves the previous sitemaps serving.
 *
 * The cache is fail-open — an unready client reads as a miss and drops writes —
 * which suits a request and would make this task build everything and persist
 * nothing, then exit 0. So it waits for Redis before reading the catalog, and
 * reads the catalog back after writing it.
 *
 *   bun packages/backend/dist/src/scripts/buildSitemaps.js   (production image)
 *   bun run sitemaps:build                                  (packages/backend, local)
 *
 * `--remote-seed=<file>` hands the remote shard (`buildRemoteSitemaps`) a list of
 * accounts and posts to consider first: a remote handle (`@user@host`), a profile
 * or post URL (the ones Search Console still lists from the old domain, say) or a
 * post id per line. The list is remembered for every later build, replaces any
 * earlier one, and the sitemaps are built at once. It only names candidates: each
 * still passes every check a remote page's robots read, and the same cap applies.
 */

import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { connectPostgres } from '../db/postgres';
import {
  parseRemoteSitemapSeeds,
  saveRemoteSitemapSeeds,
} from '../services/webshell/remoteSitemapSeeds';
import {
  buildAllSitemaps,
  buildSitemapsIfDue,
  sitemapsAreDue,
  type SitemapBuildReport,
} from '../services/webshell/seoSitemap';
import { logger } from '../utils/logger';
import { getRedisClient } from '../utils/redis';
import { closeAdminScriptResources } from './lib/adminScriptLifecycle';

const SCRIPT_NAME = 'buildSitemaps';
const REDIS_READY_TIMEOUT_MS = 30_000;

const SEED_FLAG = '--remote-seed=';

/** Remember the seed list the command line names, and build now; otherwise build when due. */
async function build(): Promise<SitemapBuildReport | null> {
  const flag = process.argv.find((argument) => argument.startsWith(SEED_FLAG));
  if (!flag) return buildSitemapsIfDue();
  const seeds = parseRemoteSitemapSeeds(readFileSync(flag.slice(SEED_FLAG.length), 'utf8'));
  if (seeds.handles.length + seeds.postIds.length === 0) {
    throw new Error('the seed file names no remote handle and no post id');
  }
  await saveRemoteSitemapSeeds(seeds);
  logger.info(`[${SCRIPT_NAME}] remembered the remote seed list`, {
    handles: seeds.handles.length,
    postIds: seeds.postIds.length,
  });
  return buildAllSitemaps();
}

async function main(): Promise<void> {
  await connectPostgres();
  const redis = getRedisClient();
  if (!redis.isReady) {
    await once(redis, 'ready', { signal: AbortSignal.timeout(REDIS_READY_TIMEOUT_MS) });
  }
  const report = await build();
  if (!report) {
    logger.info(`[${SCRIPT_NAME}] sitemaps are fresh; nothing to build`);
    return;
  }
  if (await sitemapsAreDue()) {
    throw new Error('the built catalog did not persist to Redis');
  }
  logger.info(`[${SCRIPT_NAME}] built every sitemap`, { ...report });
}

if (require.main === module) {
  main()
    .then(async () => {
      await closeAdminScriptResources();
      process.exit(0);
    })
    .catch(async (error) => {
      logger.error(`[${SCRIPT_NAME}] failed; the previous sitemaps keep serving`, {
        reason: error instanceof Error ? error.message : 'unknown',
      });
      await closeAdminScriptResources().catch(() => undefined);
      process.exit(1);
    });
}
