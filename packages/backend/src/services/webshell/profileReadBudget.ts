/**
 * How many profiles the public profile page (`/@handle`) may ask
 * Oxy for, across every Mention task: a token bucket refilled at
 * {@link PROFILE_READS_PER_SECOND} that holds at most
 * {@link PROFILE_READ_BURST}. A cache hit asks nothing and takes nothing; only a
 * read that goes to Oxy does (a cold page, an unknown handle, a stale entry's
 * refresh).
 *
 * WHY A BUDGET, NOT ONLY A QUEUE. Oxy limits each application's service calls
 * per surface (`rl:service:credential:`, oxy `middleware/security.ts`): 60,000
 * per 15 minutes on `api`, which every Mention call that is not federation or
 * auth shares — feeds' content-access batches, user hydration, media, profile
 * reads of every kind. Past it, Oxy answers ALL of them 429 until its window
 * turns. The profile page's own queue holds 10 reads in flight per task, up to
 * four tasks: at Oxy's usual 25-50 ms that is hundreds a second, and a crawler
 * (2026-12-01: ~12,700 profiles in 2.5 minutes) could spend the whole surface.
 *
 * THE NUMBERS, measured over 2026-11-24..12-01 without the 12-01 burst:
 *  - Everything on `api` but this page's reads: at most 52,295 in any 15
 *    minutes (oxy-api EMF for Mention, less this page's reads as replayed from
 *    the ALB logs). That is already 87% of the limit.
 *  - This page's reads (the ALB replay through this cache's TTLs): at most 264
 *    in a minute and 1,990 in 15 minutes; p99 132 a minute.
 *  - The bucket lets through at most 900 × 2.5 + 600 = 2,850 in any 15
 *    minutes: 52,295 + 2,850 = 55,145, 91.9% of 60,000.
 *  - Replaying that week through it refuses no read; the bucket never fell
 *    below 401 of its 600.
 * Past it the page answers 503 with `Retry-After`, as when Oxy is unavailable,
 * and a stale entry is served as it is.
 */
import { createRenderBudget, takeToken } from './renderBudget';

export { takeToken };

/** Profile reads the bucket gains each second, across every task. */
export const PROFILE_READS_PER_SECOND = 2.5;
/** Profile reads the bucket holds: the burst it lets through at once. */
export const PROFILE_READ_BURST = 600;

/**
 * The last reads, which only a crawler the edge verified may take (the edge's
 * verified-bot header, `config.federation.crawlerSignalHeader`, which the Bloom
 * Worker passes as `X-Bloom-Verified-Bot`), as the post pages keep theirs
 * (`POST_RENDER_VERIFIED_RESERVE`): a search engine's crawl of the ~480k remote
 * profiles the sitemaps list was answered 503 once an unverified crawl had drained
 * the bucket (4,853 503s in one burst on 2026-12-01), and remote profiles lost
 * their positions on 2026-12-09..10. Every read still draws from the one bucket,
 * so the bound above holds.
 */
export const PROFILE_READ_VERIFIED_RESERVE = 150;

/**
 * The share one process takes when Redis cannot count for every task. Half:
 * the service runs two tasks, so they keep the whole budget between them, and
 * at its most (four) twice that, 5,700 in 15 minutes, still under the limit.
 * A Redis outage is also when every page misses the cache.
 */
export const PROFILE_READ_SHARE_WITHOUT_REDIS = 0.5;

/** The budget is spent for now: the read was not sent. */
export class ProfileReadBudgetSpentError extends Error {
  constructor() {
    super('Profile read budget spent');
    this.name = 'ProfileReadBudgetSpentError';
  }
}

const budget = createRenderBudget({
  key: 'webshell:profile-read-bucket:v1',
  perSecond: PROFILE_READS_PER_SECOND,
  burst: PROFILE_READ_BURST,
  shareWithoutRedis: PROFILE_READ_SHARE_WITHOUT_REDIS,
  reserve: PROFILE_READ_VERIFIED_RESERVE,
});

/**
 * Take one read from the budget. True when it may be sent. Never throws:
 * without a Redis answer the process keeps to its own share. `verifiedCrawler`
 * (the edge's verified-bot header, never the User-Agent, which anyone can send)
 * may also take the reserve.
 */
export function drawProfileRead(
  now: number = Date.now(),
  options: { verifiedCrawler?: boolean } = {},
): Promise<boolean> {
  return budget.draw(now, { reserved: options.verifiedCrawler === true });
}

/** Test seam: refill the process's own bucket. */
export function resetProfileReadBudgetForTests(): void {
  budget.resetForTests();
}
