/**
 * How many post pages (`/p/:id`) may be rendered without their card in the
 * cache, across every Mention task: a token bucket (`renderBudget.ts`) refilled
 * at {@link POST_RENDERS_PER_SECOND} that holds at most {@link POST_RENDER_BURST}.
 * A page whose card is cached takes nothing; a cold one takes a token before it
 * asks Oxy anything, and a stale card's refresh takes one too (refused, the
 * stale card is served as it is).
 *
 * WHY. A cold post page is ~3.7 Oxy calls (2026-11-24..12-01: 7.22M Oxy calls
 * over 1.84M `/p/:id` requests), on the `api` budget Oxy gives each application:
 * 60,000 per 15 minutes, which every Mention call that is not federation or auth
 * shares. In that week crawlers made 99% of the post pages Mention rendered, 99%
 * of them cold (distinct posts), and the `api` surface reached 88% of the limit.
 * Nothing bounded how fast a crawler could spend it.
 *
 * THE NUMBERS (2026-11-24..12-01, the 12-01 profile crawl excluded):
 *  - Everything on `api` but profile lookups (their own surface, oxy#2450) and
 *    this page's calls: at most 24,184 in any 15 minutes. It still holds what a
 *    crawler that runs the app asks after the page (`/feed/item`, replies,
 *    ancestors), which this budget does not bound.
 *  - At most 900 × 7.5 + 1,600 = 8,350 cold renders in any 15 minutes, at 3.7
 *    calls each 30,895: 24,184 + 30,895 = 55,079, 91.8% of 60,000.
 *  - The week's 1.84M origin requests replayed through the card cache's TTLs
 *    (fresh 5 minutes, kept an hour) and this bucket: no request from a browser
 *    is refused. 665 are, all in one hour (2026-11-28 03:00Z): 569 from declared
 *    crawlers and 94 from the two headless Chrome crawlers that made 1.0M of
 *    the week's requests. Without those two, the bucket never fell below 399.
 *  - Until oxy#2450 is live, the profile page's bucket (2,850 in 15 minutes) is
 *    on `api` too: both full, 57,929, 96.5%, still under the limit.
 * Past it the page answers 503 with `Retry-After`, as when Oxy is unavailable.
 */
import { createRenderBudget } from './renderBudget';

/** Cold post renders the bucket gains each second, across every task. */
export const POST_RENDERS_PER_SECOND = 7.5;
/** Cold post renders the bucket holds: the burst it lets through at once. */
export const POST_RENDER_BURST = 1600;

/**
 * The share one process keeps when Redis cannot count for every task. Half:
 * the service's two tasks keep the whole budget between them. A quarter (safe
 * for Oxy at four tasks) would have refused 2,160 browser requests in the
 * replayed week; a Redis outage is also when every card misses the cache. The
 * cost: at four tasks with Redis down and a crawler saturating every one, this
 * page alone could reach Oxy's limit.
 */
export const POST_RENDER_SHARE_WITHOUT_REDIS = 0.5;

/** The budget is spent for now: the page was not rendered. */
export class PostRenderBudgetSpentError extends Error {
  constructor() {
    super('Post render budget spent');
    this.name = 'PostRenderBudgetSpentError';
  }
}

/**
 * The last tokens, which only a crawler Cloudflare verified may take (the edge's
 * verified-bot header, `config.federation.crawlerSignalHeader`): search engines
 * and link unfurlers keep rendering while an unverified crawl has drained the
 * rest. Every render still draws from the one bucket, so the bound above holds.
 *
 * Replayed (2026-11-24..12-01, crawlers named by their User-Agent standing in
 * for the edge's verdict): with no reserve, the one hour that ran the bucket dry
 * refused 23 of Googlebot's, Yandex's and Meta's renders; with 300, none, and
 * still no browser request. The unverified crawlers then lose 965 renders in
 * that hour instead of 642.
 */
export const POST_RENDER_VERIFIED_RESERVE = 300;

const budget = createRenderBudget({
  key: 'webshell:post-render-bucket:v1',
  perSecond: POST_RENDERS_PER_SECOND,
  burst: POST_RENDER_BURST,
  shareWithoutRedis: POST_RENDER_SHARE_WITHOUT_REDIS,
  reserve: POST_RENDER_VERIFIED_RESERVE,
});

/**
 * Take one cold render from the budget. True when it may go ahead. Never
 * throws. `verifiedCrawler` (the edge's verified-bot header, never the
 * User-Agent, which anyone can send) may also take the reserve.
 */
export function drawPostRender(
  now: number = Date.now(),
  options: { verifiedCrawler?: boolean } = {},
): Promise<boolean> {
  return budget.draw(now, { reserved: options.verifiedCrawler === true });
}

/** Test seam: refill the process's own bucket. */
export function resetPostRenderBudgetForTests(): void {
  budget.resetForTests();
}
