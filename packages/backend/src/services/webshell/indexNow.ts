/**
 * IndexNow: tell Bing, Yandex, Naver, Seznam and the other IndexNow engines
 * which public URLs changed, instead of waiting for them to re-crawl the
 * sitemaps. One endpoint shares a submission with every participating engine.
 *
 * The URLs come from the sitemap build (`seoSitemap.ts`, every six hours): a URL
 * is submitted when it is new in this build or its `<lastmod>` moved since the
 * sitemaps it replaces. The first build with a key submits every listed URL
 * once ({@link INDEXNOW_BASELINE_KEY}), so the URLs listed before IndexNow
 * existed are not left out forever.
 *
 * The key is PUBLIC by design: IndexNow fetches `<web origin>/<key>.txt` to check
 * a submission is ours (`webShell.routes.ts`). No key, no submissions.
 *
 * Never on the build's critical path: it runs after the catalog is written,
 * every failure is logged and swallowed, each request has a timeout, a batch is
 * tried at most {@link INDEXNOW_MAX_ATTEMPTS} times, and the whole submission has
 * a deadline. A build whose submission failed does not retry it: the next build
 * compares against the sitemaps this one wrote, so those changes are left to
 * the engines' own crawl of the sitemaps.
 */

/** IndexNow's shared endpoint; it forwards to every participating engine. */
export const INDEXNOW_ENDPOINT = 'https://api.indexnow.org/indexnow';
/** The protocol's limit of URLs in one POST. */
export const INDEXNOW_BATCH_LIMIT = 10_000;
/** One batch's attempts: the first try and two retries. */
export const INDEXNOW_MAX_ATTEMPTS = 3;
/** One request's budget. */
const INDEXNOW_REQUEST_TIMEOUT_MS = 15_000;
/** The longest wait a `Retry-After` may ask for between attempts. */
const INDEXNOW_MAX_BACKOFF_MS = 30_000;
/** The whole submission's budget, so a slow endpoint cannot hold the job. */
const INDEXNOW_DEADLINE_MS = 5 * 60_000;
/** Set once a build has submitted every listed URL (see the module comment). */
export const INDEXNOW_BASELINE_KEY = 'seo:indexnow:v1:baseline';

/** A listed URL and its `<lastmod>`, as a sitemap states it. */
export type ListedUrls = ReadonlyMap<string, string | undefined>;

/**
 * The URLs to submit: those new in `current`, or whose `<lastmod>` is not the
 * one `previous` listed. A URL that left the sitemaps is not submitted: it is
 * gone from the index's point of view only once its page says so, and the
 * engines learn that from the page.
 */
export function changedUrls(previous: ListedUrls, current: ListedUrls): string[] {
  const changed: string[] = [];
  for (const [url, lastmod] of current) {
    if (!previous.has(url) || previous.get(url) !== lastmod) changed.push(url);
  }
  return changed;
}

/** `urls` in batches of at most `size`, in order. */
export function indexNowBatches(urls: readonly string[], size = INDEXNOW_BATCH_LIMIT): string[][] {
  const batches: string[][] = [];
  for (let start = 0; start < urls.length; start += size) {
    batches.push(urls.slice(start, start + size));
  }
  return batches;
}

/** The `<loc>` → `<lastmod>` of a `<urlset>` document. */
export function parseUrlSet(xml: string, into = new Map<string, string | undefined>()) {
  for (const match of xml.matchAll(/<url><loc>([^<]*)<\/loc>(?:<lastmod>([^<]*)<\/lastmod>)?/g)) {
    into.set(unescapeXml(match[1]), match[2]);
  }
  return into;
}

function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, '&');
}

export interface IndexNowTarget {
  key: string;
  /** The web origin every submitted URL is on (`https://mention.org`). */
  origin: string;
  /** Injected by tests; the global `fetch` otherwise. */
  fetchImpl?: typeof fetch;
  /** Injected by tests; a real wait otherwise. */
  sleep?: (ms: number) => Promise<void>;
  /** Injected by tests. */
  now?: () => number;
}

export interface IndexNowReport {
  /** URLs the endpoint accepted. */
  submitted: number;
  /** URLs in batches that failed every attempt, or that the deadline cut. */
  failed: number;
  batches: number;
  /** The HTTP status of each batch's last attempt, or 0 for a network failure. */
  statuses: number[];
}

/** 429 and 5xx (and a network failure) may pass on the next attempt; any other answer will not. */
function isRetryable(status: number): boolean {
  return status === 0 || status === 429 || status >= 500;
}

function backoffMs(attempt: number, retryAfter: string | null): number {
  const seconds = retryAfter === null ? Number.NaN : Number(retryAfter);
  const asked = Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : 2 ** attempt * 1000;
  return Math.min(asked, INDEXNOW_MAX_BACKOFF_MS);
}

/**
 * Submit `urls` to IndexNow in batches. Never throws: what went wrong is in the
 * report, and the caller logs it.
 */
export async function submitToIndexNow(
  urls: readonly string[],
  target: IndexNowTarget,
): Promise<IndexNowReport> {
  const fetchImpl = target.fetchImpl ?? fetch;
  const sleep = target.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const now = target.now ?? Date.now;
  const deadline = now() + INDEXNOW_DEADLINE_MS;
  const host = new URL(target.origin).host;
  const report: IndexNowReport = { submitted: 0, failed: 0, batches: 0, statuses: [] };

  for (const batch of indexNowBatches(urls)) {
    report.batches += 1;
    let status = 0;
    for (let attempt = 1; attempt <= INDEXNOW_MAX_ATTEMPTS && now() < deadline; attempt += 1) {
      let retryAfter: string | null = null;
      try {
        const response = await fetchImpl(INDEXNOW_ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json; charset=utf-8' },
          body: JSON.stringify({
            host,
            key: target.key,
            keyLocation: `${target.origin}/${target.key}.txt`,
            urlList: batch,
          }),
          signal: AbortSignal.timeout(INDEXNOW_REQUEST_TIMEOUT_MS),
        });
        status = response.status;
        retryAfter = response.headers.get('retry-after');
        await response.body?.cancel().catch(() => undefined);
      } catch {
        status = 0;
      }
      if (status === 200 || status === 202 || !isRetryable(status)) break;
      if (attempt < INDEXNOW_MAX_ATTEMPTS) await sleep(backoffMs(attempt, retryAfter));
    }
    report.statuses.push(status);
    if (status === 200 || status === 202) report.submitted += batch.length;
    else report.failed += batch.length;
  }
  return report;
}
