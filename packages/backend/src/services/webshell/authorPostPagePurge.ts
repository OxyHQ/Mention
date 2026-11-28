/**
 * Sweep an author's public post pages off the edge when Mention stops showing
 * the author: suspended, archived or restricted in Oxy, or a profile made
 * private or followers-only on Mention. The post rows do not change, so no
 * per-post write purges them; the page hides them because of the AUTHOR
 * (`postPageAuthorPolicy.authorSeoPolicy`), and this asks the same question.
 *
 * Re-checked here rather than trusted from the trigger. An Oxy invalidation
 * says only "this account changed" (`@oxy.so/contracts` `userInvalidation`), and
 * nearly every change is a name or an avatar: sweeping on each would purge a
 * public author's pages for nothing. A trigger that has already been undone by
 * the time the job runs (private, then public again) sweeps nothing either.
 *
 * In keyset batches over the author's public, published posts. Every batch goes
 * to the purge queue at sweep priority, which the rate limiter spreads out; the
 * queue adds each batch's dependent pages itself (boosts, quotes, parents,
 * bounded by `postPageDependents.DEPENDENT_PAGE_LIMIT`). The sweep used to read
 * every boost of a batch with no limit, so one batch of a widely boosted author
 * was 15,000 to 21,000 pages (production, 2026-11-28).
 *
 * ONCE PER HIDING. A sweep that finished while the author was hidden is
 * remembered ({@link SWEPT_WHILE_HIDDEN_TTL_SECONDS}): every page served since
 * then already says the author is unavailable, so a later event for an author
 * who is STILL hidden has nothing to purge. Production re-swept the same large
 * hidden accounts on every Oxy invalidation, several times an hour. A check
 * that finds the author shown again forgets the sweep, so hiding them again
 * sweeps again. Losing the marker costs one redundant sweep, never a missed one.
 */
import { and, eq, gt, type SQL } from 'drizzle-orm';
import { getDb } from '../../db/postgres';
import { posts } from '../../db/schema/posts';
import { authorSeoPolicy } from './postPageAuthorPolicy';
import { purgePostPages } from './postPageEdgePurge';
import { createCache } from '../../utils/cache';

/** Posts read per batch; each batch becomes ceil(n / 30) purge jobs, plus its dependents'. */
export const AUTHOR_SWEEP_BATCH = 500;

/**
 * How long a finished sweep of a hidden author is remembered. Longer than any
 * page can live at the edge (`s-maxage` 300 s plus `stale-while-revalidate`
 * 3600 s), so nothing purged by the sweep can come back from a stale copy.
 */
export const SWEPT_WHILE_HIDDEN_TTL_SECONDS = 6 * 60 * 60;

const sweptWhileHidden = createCache({
  name: 'AuthorPostPageSweep',
  ttlSeconds: SWEPT_WHILE_HIDDEN_TTL_SECONDS,
});

function sweptKey(oxyUserId: string): string {
  return `edgepurge:author-swept-hidden:v1:${oxyUserId}`;
}

function publicPages(where: SQL): SQL | undefined {
  return and(where, eq(posts.visibility, 'public'), eq(posts.status, 'published'));
}

/**
 * Purge every public page of `oxyUserId`'s if the page would no longer show
 * them. Returns how many posts were queued. Throws on a failed read (the job
 * retries); the purges themselves never throw.
 */
export async function runAuthorPostPagePurge(oxyUserId: string): Promise<{ swept: number }> {
  const db = getDb();
  const own = (after: string | null): SQL | undefined =>
    publicPages(
      after === null
        ? eq(posts.oxyUserId, oxyUserId)
        : (and(eq(posts.oxyUserId, oxyUserId), gt(posts.id, after)) as SQL),
    );

  // Nothing of theirs can be on the edge: no reason to ask Oxy anything.
  const [any] = await db.select({ id: posts.id }).from(posts).where(own(null)).limit(1);
  if (!any) return { swept: 0 };

  const policy = await authorSeoPolicy(oxyUserId);
  if (policy.visible) {
    await sweptWhileHidden.delete([sweptKey(oxyUserId)]);
    return { swept: 0 };
  }
  if (await sweptWhileHidden.has(sweptKey(oxyUserId))) return { swept: 0 };

  let swept = 0;
  let after: string | null = null;
  for (;;) {
    const rows: Array<{ id: string }> = await db
      .select({ id: posts.id })
      .from(posts)
      .where(own(after))
      .orderBy(posts.id)
      .limit(AUTHOR_SWEEP_BATCH);
    if (rows.length === 0) break;
    after = rows[rows.length - 1].id;

    const ids = rows.map((row) => row.id);
    await purgePostPages(ids, 'author_hidden', { priority: 'sweep' });
    swept += ids.length;
    if (rows.length < AUTHOR_SWEEP_BATCH) break;
  }
  await sweptWhileHidden.set(sweptKey(oxyUserId), true);
  return { swept };
}
