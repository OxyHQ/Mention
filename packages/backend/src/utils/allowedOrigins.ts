/**
 * Single source of truth for CORS allowed origins across the backend.
 *
 * In production ONLY explicitly allowlisted production origins pass.
 * Development origins (localhost / 127.0.0.1 / LAN IPs) are gated behind
 * NODE_ENV !== 'production' so they can never be honoured in production,
 * even if an attacker spoofs the Origin header. The one exception is
 * `LOCAL_BLOOM_DEV_ORIGINS`, a single exact origin, never a pattern.
 */

import { config } from '../config';

const isProduction = config.runtime.isProduction;
const FRONTEND_URL = config.frontendUrl ?? 'https://mention.earth';

/**
 * TEMPORARY: the beta host of the new Bloom web app, served before it moves to
 * `mention.org`. An exact origin, not an alias: it is no web host of this
 * backend (no apex proxy, no cache purge), it only calls the API. Remove this
 * constant, and its spread below, when the beta host is retired.
 */
const TEMPORARY_BETA_ORIGINS: readonly string[] = ['https://beta.mention.org'];

/**
 * The Bloom web app's local dev server (`bloom dev web --port 4350`), allowed
 * in production too so a working copy can call `api.mention.org` directly. One
 * exact origin: no other port, no `127.0.0.1`, no LAN address.
 */
const LOCAL_BLOOM_DEV_ORIGINS: readonly string[] = ['http://localhost:4350'];

/**
 * Production origins that are always allowed regardless of environment: the
 * frontend, and every alias origin this same web app is served on
 * (`MENTION_WEB_ALIAS_ORIGINS`, `https://mention.org`). The fallback
 * `Access-Control-Allow-Origin` for anything else stays FRONTEND_URL (`app.ts`).
 */
const PRODUCTION_ORIGINS: readonly string[] = [
  ...new Set([
    FRONTEND_URL,
    ...config.web.aliasOrigins,
    ...TEMPORARY_BETA_ORIGINS,
    ...LOCAL_BLOOM_DEV_ORIGINS,
  ]),
];

/**
 * Returns the static list of allowed CORS origins for the current environment.
 * Development-only origins (localhost) are included exclusively outside production.
 *
 * Note: arbitrary localhost ports / LAN IPs are matched dynamically by
 * `isAllowedOrigin` (dev only) rather than enumerated here.
 */
function getAllowedOrigins(): string[] {
  if (isProduction) {
    return [...PRODUCTION_ORIGINS];
  }
  return [...PRODUCTION_ORIGINS, 'http://localhost:8110', 'http://localhost:8111'];
}

/**
 * Matches private/loopback dev hosts: localhost, 127.0.0.1, and RFC1918 LAN
 * ranges (10.x, 172.16–31.x, 192.168.x) on any port, http or https.
 * Never matches in production.
 */
const DEV_ORIGIN_PATTERN =
  /^https?:\/\/(localhost|127\.0\.0\.1|10\.\d{1,3}\.\d{1,3}\.\d{1,3}|172\.(1[6-9]|2\d|3[01])\.\d{1,3}\.\d{1,3}|192\.168\.\d{1,3}\.\d{1,3})(:\d+)?$/;

/**
 * Authoritative CORS origin check.
 *
 * - Always allows the production allowlist.
 * - Outside production, also allows any localhost / 127.0.0.1 / LAN-IP origin
 *   (any port) so the Expo dev server and physical test devices can connect.
 * - In production, dev origins are rejected.
 */
export function isAllowedOrigin(origin: string): boolean {
  if (getAllowedOrigins().includes(origin)) return true;
  if (!isProduction && DEV_ORIGIN_PATTERN.test(origin)) return true;
  return false;
}
