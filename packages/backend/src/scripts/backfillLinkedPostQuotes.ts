/**
 * One-shot: turn the links to our own posts that existing posts carry into the quotes they are.
 *
 * WHY. A post that links to `https://<us>/p/<id>` (or to a post's ActivityPub object) is stored as a quote of it when
 * it is written (`services/posts/linkedPostQuote`). The posts written before that kept the link and no `quote_of`, so
 * they showed a link card instead of the quoted post. This applies the same rule to them, with the write path's own
 * resolver: the first linked post that is public, published and open to quotes; anything else stays a link.
 *
 * SELECTION. Posts with neither `quote_of` nor `repost_of` whose
 *  1. body, in any rendition, names one of our hosts: the full-text GIN index finds them by the host token Postgres
 *     makes of a URL, so this never walks the renditions; or
 *  2. declared link card (`content_link_url`, set by federated notes) is on one of our hosts.
 * That only finds candidates; `linkedPostIds` decides. A withheld post (`incomplete`) is left alone: it waits for the
 * quote its note declared (`backfillQuotedPosts`).
 *
 * WHAT IT DOES NOT DO. No notification (the quoted author would hear of old posts) and no federation or Bluesky
 * update. The body keeps its link, as on the write path. `updated_at` and the edit history are the author's: untouched.
 *
 * SAFETY: `--dry-run` defaults to true; a write run needs `--confirm=backfillLinkedPostQuotes`; each post is written
 * only while it still has no quote and is no boost; counts come from `returning`. Idempotent: a linked post leaves the
 * candidate set, so a run that stopped is simply started again.
 *
 *   bun packages/backend/dist/src/scripts/backfillLinkedPostQuotes.js
 *   bun packages/backend/dist/src/scripts/backfillLinkedPostQuotes.js --dry-run=false \
 *     --confirm=backfillLinkedPostQuotes
 */

import { and, asc, eq, ilike, isNull, ne, or, sql } from 'drizzle-orm';
import { PostVisibility } from '@mention/shared-types';
import { connectPostgres, getDb } from '../db/postgres';
import { loadPostRecords } from '../db/posts/postRepository';
import { postContentVariants } from '../db/schema/postContent';
import { posts } from '../db/schema/posts';
import { linkedPostIds, resolveLinkedPostQuote } from '../services/posts/linkedPostQuote';
import { derivePostType } from '../services/posts/PostCreationService';
import { invalidateMany } from '../services/posts/postDetailCache';
import { purgePostPages } from '../services/webshell/postPageEdgePurge';
import { logger } from '../utils/logger';
import { OWN_POST_HOSTS } from '../utils/ownPostLinks';
import { closeAdminScriptResources } from './lib/adminScriptLifecycle';
import { assertAdminMutationAllowed } from './lib/adminScriptSafety';
import { booleanArg, parseScriptArgs } from './lib/scriptArgs';

const SCRIPT_NAME = 'backfillLinkedPostQuotes';

/** Posts read and decided per batch. */
const BATCH_SIZE = 200;

/** Rest between batches of a CLI run, so the request path keeps its I/O. */
const PAUSE_MS = 100;

export interface LinkedPostQuotesResult {
  /** Posts on one of our hosts that carry no quote: what the two selections found. */
  candidates: number;
  /** Of those, the ones that link to a post (not a profile, a feed or any other page). */
  linking: number;
  /** Of those, the ones whose linked post may be quoted. */
  quotable: number;
  /** Rows Postgres reported modifying (always 0 on a dry run). */
  written: number;
}

/** The backfill itself. The CALLER owns the connection lifecycle, so a test runs it in-process against real rows. */
export async function backfillLinkedPostQuotes(
  opts: { dryRun?: boolean; pauseMs?: number } = {},
): Promise<LinkedPostQuotesResult> {
  const dryRun = opts.dryRun ?? true;
  const ids = await candidateIds();
  const result: LinkedPostQuotesResult = {
    candidates: ids.length,
    linking: 0,
    quotable: 0,
    written: 0,
  };

  for (let offset = 0; offset < ids.length; offset += BATCH_SIZE) {
    const written: string[] = [];
    const publicPages: string[] = [];
    for (const post of await loadPostRecords(ids.slice(offset, offset + BATCH_SIZE))) {
      if (linkedPostIds(post.content).length === 0) continue;
      result.linking += 1;
      const quoteOf = await resolveLinkedPostQuote(post.content, { exceptPostId: post.id });
      if (!quoteOf) continue;
      result.quotable += 1;
      if (dryRun) continue;
      const rows = await getDb()
        .update(posts)
        .set({
          quoteOf,
          type: derivePostType({ quoteOf, content: post.content }),
          updatedAt: sql`${posts.updatedAt}`,
        })
        .where(and(eq(posts.id, post.id), isNull(posts.quoteOf), isNull(posts.repostOf)))
        .returning({ id: posts.id });
      if (rows.length === 0) continue;
      written.push(post.id);
      if (post.status === 'published' && post.visibility === PostVisibility.PUBLIC)
        publicPages.push(post.id);
    }
    result.written += written.length;
    if (written.length > 0) {
      await invalidateMany(written);
      await purgePostPages(publicPages, 'edit', { priority: 'sweep' });
    }
    logger.info(`[${SCRIPT_NAME}] progress`, { dryRun, done: offset + BATCH_SIZE, ...result });
    if (opts.pauseMs) await new Promise((resolve) => setTimeout(resolve, opts.pauseMs));
  }
  return result;
}

async function candidateIds(): Promise<string[]> {
  const db = getDb();
  const hosts = OWN_POST_HOSTS.flatMap((host) => [host, `www.${host}`]);
  const withoutQuote = and(
    isNull(posts.quoteOf),
    isNull(posts.repostOf),
    ne(posts.status, 'incomplete'),
  );
  const query = sql.join(
    hosts.map((host) => sql`${`'${host}'`}::tsquery`),
    sql` || `,
  );
  const [inBody, inCard] = await Promise.all([
    db
      .selectDistinct({ id: posts.id })
      .from(postContentVariants)
      .innerJoin(posts, eq(posts.id, postContentVariants.postId))
      .where(and(sql`${postContentVariants.searchVector} @@ (${query})`, withoutQuote))
      .orderBy(asc(posts.id)),
    db
      .select({ id: posts.id })
      .from(posts)
      .where(
        and(
          or(
            ...hosts.flatMap((host) => [
              ilike(posts.contentLinkUrl, `https://${host}/%`),
              ilike(posts.contentLinkUrl, `http://${host}/%`),
            ]),
          ),
          withoutQuote,
        ),
      ),
  ]);
  return [...new Set([...inBody, ...inCard].map((row) => row.id))].sort();
}

async function main(): Promise<void> {
  const args = parseScriptArgs(['dry-run']);
  const dryRun = booleanArg('dry-run', args['dry-run'], true);
  assertAdminMutationAllowed({ scriptName: SCRIPT_NAME, dryRun });
  await connectPostgres();
  const startedAt = Date.now();
  logger.info(`[${SCRIPT_NAME}] starting`, { dryRun });
  const result = await backfillLinkedPostQuotes({ dryRun, pauseMs: PAUSE_MS });
  logger.info(`[${SCRIPT_NAME}] complete`, {
    dryRun,
    ...result,
    elapsedSec: Math.round((Date.now() - startedAt) / 1000),
  });
}

if (require.main === module) {
  main()
    .then(async () => {
      await closeAdminScriptResources();
      process.exit(0);
    })
    .catch(async (error) => {
      logger.error(`[${SCRIPT_NAME}] failed`, {
        reason: error instanceof Error ? error.message : 'unknown',
      });
      await closeAdminScriptResources().catch(() => undefined);
      process.exit(1);
    });
}
