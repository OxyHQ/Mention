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
 * In keyset batches over the author's public, published posts, each batch with
 * the public boosts of those posts (a boost's page shows the original, so it is
 * hidden with the original's author). Every batch goes to the purge queue at
 * sweep priority, which the rate limiter spreads out.
 *
 * ## Only on the CHANGE to hidden
 *
 * An author who stays hidden keeps receiving invalidations (every Oxy profile
 * change, every federated refresh of their account), and each one used to sweep
 * all their posts again: 1,067 sweeps in the release's first two hours, 44 of
 * them failing the alarm at enqueue, for authors whose pages had already left
 * the edge. Nothing new can be on the edge for such an author — while they are
 * hidden the origin renders every page of theirs unavailable, and that is what
 * the edge caches — so a second sweep purges nothing a first one did not.
 *
 * {@link hiddenSweeps} remembers, per author, that a sweep completed while they
 * were hidden; the next check that finds them hidden again skips the walk. The
 * mark is cleared whenever a check finds them visible (the only way their pages
 * can be cached as visible again), so the next change to hidden sweeps afresh.
 * It is a cache, and fails OPEN: a lost or unreadable mark sweeps, exactly as
 * before. It also expires ({@link HIDDEN_SWEEP_TTL_SECONDS}), bounding any mark
 * a missed visibility event left behind.
 */
import { and, eq, gt, inArray, type SQL } from 'drizzle-orm';
import { getDb } from '../../db/postgres';
import { posts } from '../../db/schema/posts';
import { createCache } from '../../utils/cache';
import { metrics } from '../../utils/metrics';
import { authorSeoPolicy } from './postPageAuthorPolicy';
import { purgePostPages } from './postPageEdgePurge';

/** Outcomes of an author check. Labelled by `result`. */
export const AUTHOR_SWEEP_METRIC = 'post_page_author_sweep_total';

/** How long a completed hidden sweep is remembered (a missed "visible again" heals by then). */
export const HIDDEN_SWEEP_TTL_SECONDS = 7 * 24 * 60 * 60;

const hiddenSweeps = createCache({
  name: 'AuthorHiddenSweepCache',
  ttlSeconds: HIDDEN_SWEEP_TTL_SECONDS,
});

function hiddenSweepKey(oxyUserId: string): string {
  return `edgepurge:author-hidden-swept:v1:${oxyUserId}`;
}

/** Whether a sweep already completed while this author was hidden. Fails open (false). */
async function alreadySweptWhileHidden(oxyUserId: string): Promise<boolean> {
  try {
    return (await hiddenSweeps.get<number>(hiddenSweepKey(oxyUserId))) !== undefined;
  } catch {
    return false;
  }
}

async function rememberHiddenSweep(oxyUserId: string): Promise<void> {
  try {
    await hiddenSweeps.set(hiddenSweepKey(oxyUserId), Date.now());
  } catch {
    // Fail open: the next check sweeps again, as it always did.
  }
}

async function forgetHiddenSweep(oxyUserId: string): Promise<void> {
  try {
    await hiddenSweeps.delete([hiddenSweepKey(oxyUserId)]);
  } catch {
    // A mark that could not be cleared expires on its own.
  }
}

function countSweep(result: 'no_public_posts' | 'visible' | 'unchanged' | 'swept'): void {
  try {
    metrics.incrementCounter(AUTHOR_SWEEP_METRIC, 1, { result });
  } catch {
    // Metrics never fail a sweep.
  }
}

/** Posts read per batch; each batch becomes ceil(n / 15) purge jobs. */
export const AUTHOR_SWEEP_BATCH = 500;

function publicPages(where: SQL): SQL | undefined {
  return and(where, eq(posts.visibility, 'public'), eq(posts.status, 'published'));
}

/**
 * Purge every public page of `oxyUserId`'s if the page would no longer show
 * them. Returns how many posts were queued. Throws on a failed read (the job
 * retries); the purges themselves never throw.
 */
export async function runAuthorPostPagePurge(
  oxyUserId: string,
): Promise<{ swept: number; unchanged?: true }> {
  const db = getDb();
  const own = (after: string | null): SQL | undefined =>
    publicPages(
      after === null
        ? eq(posts.oxyUserId, oxyUserId)
        : (and(eq(posts.oxyUserId, oxyUserId), gt(posts.id, after)) as SQL),
    );

  // Nothing of theirs can be on the edge: no reason to ask Oxy anything.
  const [any] = await db.select({ id: posts.id }).from(posts).where(own(null)).limit(1);
  if (!any) {
    countSweep('no_public_posts');
    return { swept: 0 };
  }

  const policy = await authorSeoPolicy(oxyUserId);
  if (policy.visible) {
    // Their pages may be cached as visible from now on, so the next change to
    // hidden must sweep again.
    await forgetHiddenSweep(oxyUserId);
    countSweep('visible');
    return { swept: 0 };
  }
  if (await alreadySweptWhileHidden(oxyUserId)) {
    countSweep('unchanged');
    return { swept: 0, unchanged: true };
  }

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
    const boosts = await db
      .select({ id: posts.id })
      .from(posts)
      .where(publicPages(inArray(posts.repostOf, ids) as SQL));
    const batch = [...ids, ...boosts.map((row) => row.id)];
    await purgePostPages(batch, 'author_hidden', { priority: 'sweep' });
    swept += batch.length;
    if (rows.length < AUTHOR_SWEEP_BATCH) break;
  }
  await rememberHiddenSweep(oxyUserId);
  countSweep('swept');
  return { swept };
}
