/**
 * The Bloom web's edge Worker, and the reader behind it.
 *
 * The Bloom web app is served by a Cloudflare Worker that asks this service for
 * each page's document (`X-Bloom-Document: parts`, docs/seo.md "The Bloom
 * document origin"). Those requests come from Cloudflare's own address, so
 * without more `req.ip` (and every per-address limiter, `hashedIpKey`) names
 * the Worker for every reader, and the edge's verified-bot header
 * (`x-verified-bot`, a Transform Rule on `cf.client.bot`) is the verdict for
 * the Worker's subrequest, never for the reader.
 *
 * So the Worker sends, with the key it shares with this service:
 *
 *   X-Bloom-Edge-Key      the shared key (`BLOOM_EDGE_KEY`), proving the sender
 *   X-Bloom-Client-IP     the reader's address (their `CF-Connecting-IP`)
 *   X-Bloom-Verified-Bot  `1` or `0`, the edge's verdict for the reader
 *   X-Bloom-Client-Country  the reader's country (`request.cf.country`)
 *
 * With the key configured and presented (compared in constant time), the
 * reader's address becomes `req.ip` (and `req.ips`), the verdict becomes the
 * crawler header and the country becomes `CF-IPCountry` (the film catalog's
 * geo-blocking reads it); a Worker that sends no country leaves the reader's
 * country unknown, never the Worker's own `CF-IPCountry`. In every other case these headers are removed before
 * anything reads them: a header anyone can send never counts. Mounted before
 * every other middleware, so request logging, limiters and the crawler checks
 * all read the same answer. None of these is ever logged or echoed.
 */
import { timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { logger } from '../utils/logger';
import { metrics } from '../utils/metrics';

export const BLOOM_EDGE_KEY_HEADER = 'x-bloom-edge-key';
export const BLOOM_CLIENT_IP_HEADER = 'x-bloom-client-ip';
export const BLOOM_VERIFIED_BOT_HEADER = 'x-bloom-verified-bot';
export const BLOOM_CLIENT_COUNTRY_HEADER = 'x-bloom-client-country';

const IDENTITY_HEADERS = [
  BLOOM_EDGE_KEY_HEADER,
  BLOOM_CLIENT_IP_HEADER,
  BLOOM_VERIFIED_BOT_HEADER,
  BLOOM_CLIENT_COUNTRY_HEADER,
] as const;

function single(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Constant-time equality of the presented key and ours; different lengths are simply unequal. */
export function sameKey(presented: string, expected: string): boolean {
  const a = Buffer.from(presented, 'utf8');
  const b = Buffer.from(expected, 'utf8');
  if (a.length !== b.length) {
    // Still spend a comparison, so the length is the only thing a timing tells.
    timingSafeEqual(b, b);
    return false;
  }
  return timingSafeEqual(a, b);
}

function strip(req: Request): void {
  for (const name of IDENTITY_HEADERS) delete req.headers[name];
}

/**
 * The middleware for `key` (`config.web.bloomEdgeKey`) and the crawler header
 * name (`config.federation.crawlerSignalHeader`).
 */
export function bloomEdgeIdentity(
  key: string | undefined,
  crawlerSignalHeader: string,
): RequestHandler {
  const crawlerHeader = crawlerSignalHeader.toLowerCase();
  return (req: Request, _res: Response, next: NextFunction) => {
    const presented = single(req.headers[BLOOM_EDGE_KEY_HEADER]);
    const carries = IDENTITY_HEADERS.some((name) => req.headers[name] !== undefined);
    if (!key || !presented || !sameKey(presented, key)) {
      if (carries) {
        strip(req);
        if (presented) {
          metrics.incrementCounter('bloom_edge_identity_total', 1, { result: 'refused' });
          logger.debug(
            '[bloomEdgeIdentity] edge identity headers without a valid key were dropped',
          );
        }
      }
      next();
      return;
    }

    const client = single(req.headers[BLOOM_CLIENT_IP_HEADER])?.trim();
    if (client && isIP(client)) {
      // Express's `ip`/`ips` are getters on the request prototype; an own
      // property on this request shadows them, so every reader of `req.ip`
      // (limiters, `hashedIpKey`, logging) gets the reader's address.
      Object.defineProperty(req, 'ip', { value: client, configurable: true, enumerable: true });
      Object.defineProperty(req, 'ips', { value: [client], configurable: true, enumerable: true });
    }
    const verdict = single(req.headers[BLOOM_VERIFIED_BOT_HEADER])?.trim();
    if (verdict !== undefined) req.headers[crawlerHeader] = verdict === '1' ? '1' : '0';
    else delete req.headers[crawlerHeader];
    // The Worker's own `CF-IPCountry` is where the Worker ran, not where the reader is.
    const country = single(req.headers[BLOOM_CLIENT_COUNTRY_HEADER])?.trim().toUpperCase();
    if (country && /^[A-Z0-9]{2}$/.test(country)) req.headers['cf-ipcountry'] = country;
    else delete req.headers['cf-ipcountry'];
    metrics.incrementCounter('bloom_edge_identity_total', 1, { result: 'trusted' });
    strip(req);
    next();
  };
}
