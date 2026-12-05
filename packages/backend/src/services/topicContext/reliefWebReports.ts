/**
 * The reports listed under a stat: items of the official ReliefWeb RSS feeds
 * its configuration names.
 *
 * Only the title, the date and the link of each item are read, and only those
 * are ever served: no description, no text, no image. A reader follows the link
 * to ReliefWeb for the report itself.
 *
 * Feeds are fetched by the server and kept for {@link REPORTS_TTL_MS}. When a
 * refresh fails the last good copy is served instead, so a ReliefWeb outage
 * leaves the screen as it was rather than failing it.
 */

import type { TopicContextReport } from '@mention/shared-types';
import { logger } from '../../utils/logger';
import { httpsUrl } from './topicSchema';

const REPORTS_TTL_MS = 30 * 60 * 1000;
/** A failing feed is not asked again for this long, so an outage is not hammered. */
const FAILURE_BACKOFF_MS = 2 * 60 * 1000;
const FETCH_TIMEOUT_MS = 8_000;
const MAX_FEED_BYTES = 2 * 1024 * 1024;
const MAX_ITEMS_PER_FEED = 20;
const MAX_TITLE_LENGTH = 300;

export interface ReportsFeed {
  sourceName: string;
  rssUrl: string;
}

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decodeEntities(value: string): string {
  return value.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] === '#') {
      const code =
        entity[1]?.toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : Number(entity.slice(1));
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    }
    return NAMED_ENTITIES[entity.toLowerCase()] ?? match;
  });
}

/** The text of the first `<tag>` in `item`, CDATA unwrapped and entities decoded. */
function tagText(item: string, tag: string): string | undefined {
  const found = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i').exec(item)?.[1];
  if (found === undefined) return undefined;
  const cdata = /^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/.exec(found);
  return (cdata ? cdata[1] : decodeEntities(found))?.trim();
}

/** The items of an RSS 2.0 document that have a title and an https link. */
export function parseReportsFeed(xml: string, sourceName: string): TopicContextReport[] {
  const reports: TopicContextReport[] = [];
  for (const [, item = ''] of xml.matchAll(/<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi)) {
    const title = tagText(item, 'title');
    const url = tagText(item, 'link');
    if (!title || !url || !httpsUrl.safeParse(url).success) continue;
    const published = tagText(item, 'pubDate');
    const time = published ? Date.parse(published) : Number.NaN;
    reports.push({
      title: title.replace(/\s+/g, ' ').slice(0, MAX_TITLE_LENGTH),
      url,
      publishedAt: Number.isNaN(time) ? null : new Date(time).toISOString(),
      sourceName,
    });
    if (reports.length === MAX_ITEMS_PER_FEED) break;
  }
  return reports;
}

async function fetchFeed(
  feed: ReportsFeed,
  fetchImpl: typeof fetch,
): Promise<TopicContextReport[]> {
  const response = await fetchImpl(feed.rssUrl, {
    headers: { Accept: 'application/rss+xml, application/xml;q=0.9' },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    redirect: 'error',
  });
  if (!response.ok) throw new Error(`ReliefWeb answered ${response.status}`);
  const declared = Number(response.headers.get('content-length') ?? 0);
  if (declared > MAX_FEED_BYTES) throw new Error('ReliefWeb feed is too large');
  const xml = await response.text();
  if (xml.length > MAX_FEED_BYTES) throw new Error('ReliefWeb feed is too large');
  return parseReportsFeed(xml, feed.sourceName);
}

interface CacheEntry {
  reports: TopicContextReport[] | null;
  fetchedAt: number;
  /** When a failed refresh may be retried. */
  retryAt: number;
}

export interface ReportsReaderOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
}

const publishedTime = (report: TopicContextReport) =>
  report.publishedAt ? Date.parse(report.publishedAt) : 0;

/** A reader of report feeds with its own cache, so the cache's lifetime is the reader's. */
export function createReportsReader({
  fetchImpl = fetch,
  now = Date.now,
}: ReportsReaderOptions = {}) {
  const cache = new Map<string, CacheEntry>();
  const inFlight = new Map<string, Promise<TopicContextReport[]>>();

  async function readFeed(feed: ReportsFeed): Promise<TopicContextReport[]> {
    const key = feed.rssUrl;
    const entry = cache.get(key);
    const time = now();
    if (entry?.reports && time - entry.fetchedAt < REPORTS_TTL_MS) return entry.reports;
    if (entry && time < entry.retryAt) return entry.reports ?? [];

    const pending =
      inFlight.get(key) ??
      fetchFeed(feed, fetchImpl)
        .then((reports) => {
          cache.set(key, { reports, fetchedAt: now(), retryAt: 0 });
          return reports;
        })
        .catch((error: unknown) => {
          logger.warn('[TopicContext] Could not refresh a reports feed', { error });
          // Keep serving the last good copy; only the retry time moves.
          cache.set(key, {
            reports: entry?.reports ?? null,
            fetchedAt: entry?.fetchedAt ?? 0,
            retryAt: now() + FAILURE_BACKOFF_MS,
          });
          return entry?.reports ?? [];
        })
        .finally(() => inFlight.delete(key));
    inFlight.set(key, pending);
    return pending;
  }

  return {
    /** The newest items across `feeds`, newest first; a feed that cannot be read adds nothing. */
    async read(feeds: readonly ReportsFeed[]): Promise<TopicContextReport[]> {
      const perFeed = await Promise.all(feeds.map(readFeed));
      const seen = new Set<string>();
      return perFeed
        .flat()
        .filter((report) => !seen.has(report.url) && seen.add(report.url))
        .sort((a, b) => publishedTime(b) - publishedTime(a))
        .slice(0, MAX_ITEMS_PER_FEED);
    },
  };
}

export const reportsReader = createReportsReader();
