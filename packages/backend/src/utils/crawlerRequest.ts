/**
 * Whether a request comes from a known crawler: a search engine, an SEO crawler,
 * an AI crawler or a link unfurler, by its User-Agent or by the header the edge
 * sets for a verified bot.
 *
 * This only ever REDUCES work. A crawler's view of a remote profile serves what
 * is stored and imports nothing (`connectors/profileViewAdmission.ts`), so a
 * spoofed User-Agent or header costs its sender nothing but freshness, and
 * nothing may ever be granted because of it.
 *
 * The rules, all case-insensitive:
 * - a named crawler's product token, at the start of a token (so `AdsBot-Google`
 *   matches and no longer word that merely ends in one does);
 * - any other product token ending in `bot`, `crawler` or `spider` and followed
 *   by a version (`ExampleBot/2.1`). The version is what keeps a device name
 *   out: Android browsers carry the phone's model (`CUBOT X30`, `Robot`) with
 *   no `/` after it.
 *
 * Browsers, the Mention apps (`okhttp`, `CFNetwork`) and server-to-server calls
 * (`Bun/1.x`, `node`) match neither.
 */

import type { IncomingHttpHeaders } from 'node:http';

const NAMED_CRAWLERS = [
  // SEO crawlers.
  'ahrefsbot',
  'ahrefssiteaudit',
  'semrushbot',
  'mj12bot',
  'dotbot',
  'petalbot',
  'bytespider',
  'blexbot',
  'dataforseobot',
  'serpstatbot',
  // Search engines. Google's crawlers do not all say `Googlebot`.
  'googlebot',
  'google-inspectiontool',
  'googleother',
  'google-extended',
  'google-site-verification',
  'adsbot-google',
  'mediapartners-google',
  'storebot-google',
  'feedfetcher-google',
  'apis-google',
  'bingbot',
  'bingpreview',
  'adidxbot',
  'msnbot',
  'applebot',
  'yandex[a-z]*bot',
  'yandeximages',
  'baiduspider',
  'duckduckbot',
  'duckassistbot',
  'seznambot',
  // Naver's crawler; with its `/` so the word itself matches nothing else.
  'yeti/',
  'qwant-news',
  // Yahoo's `Slurp` carries no version.
  'slurp',
  // Link unfurlers.
  'facebookexternalhit',
  'facebookcatalog',
  'meta-externalagent',
  'meta-externalfetcher',
  'twitterbot',
  'slackbot',
  'discordbot',
  'linkedinbot',
  'telegrambot',
  'pinterestbot',
  'redditbot',
  // AI crawlers.
  'gptbot',
  'oai-searchbot',
  'chatgpt-user',
  'claudebot',
  'claude-searchbot',
  'claude-user',
  'anthropic-ai',
  'ccbot',
  'amazonbot',
  'perplexitybot',
  'perplexity-user',
  'cohere-ai',
] as const;

const CRAWLER_USER_AGENT = new RegExp(
  `(?:^|[^a-z0-9])(?:${NAMED_CRAWLERS.join('|')})` +
    '|(?:^|[\\s;(,])[a-z0-9._-]*(?:bot|crawler|spider)/\\d',
  'i',
);

/** Whether a User-Agent names a known crawler. */
export function isCrawlerUserAgent(userAgent: string | undefined): boolean {
  return Boolean(userAgent) && CRAWLER_USER_AGENT.test(userAgent as string);
}

/** Whether the edge's verified-bot header is set: `1` or `true`. */
export function isCrawlerSignal(value: string | undefined): boolean {
  const normalized = value?.trim().toLowerCase();
  return normalized === '1' || normalized === 'true';
}

/** One header's value; a repeated header is read by its first value. */
function headerOf(headers: IncomingHttpHeaders | undefined, name: string): string | undefined {
  const value = headers?.[name];
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Whether the request is a known crawler's, by its User-Agent or by the
 * lower-case `signalHeader` (`config.federation.crawlerSignalHeader`). Reads the
 * raw headers, not Express's `req.get`, so a request that never went through
 * the router reads as no crawler rather than failing.
 */
export function isCrawlerRequest(
  req: { headers?: IncomingHttpHeaders },
  signalHeader: string,
): boolean {
  return (
    isCrawlerSignal(headerOf(req.headers, signalHeader)) ||
    isCrawlerUserAgent(headerOf(req.headers, 'user-agent'))
  );
}
