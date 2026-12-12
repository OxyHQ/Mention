/**
 * When a signed media URL stops working, read from the URL itself. Only the
 * schemes that state a time are read; a signed URL that does not (or one this
 * does not know) answers `undefined`, which means "not known to have expired".
 *
 * - Meta's CDNs (`cdninstagram.com`, `fbcdn.net`): `oe`, the expiry in Unix
 *   seconds written in hexadecimal.
 * - CloudFront and most CDNs: `Expires`, Unix seconds.
 * - S3 SigV4 (`X-Amz-Date` + `X-Amz-Expires`) and GCS V4 (`X-Goog-Date` +
 *   `X-Goog-Expires`): a start time (`YYYYMMDDTHHMMSSZ`) and a lifetime in seconds.
 * - Azure SAS: `se`, an ISO 8601 time.
 */

const COMPACT_ISO = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/;

function caseInsensitive(params: URLSearchParams): Map<string, string> {
  const byLowerName = new Map<string, string>();
  for (const [key, value] of params) byLowerName.set(key.toLowerCase(), value);
  return byLowerName;
}

function compactIsoMs(value: string | undefined): number | undefined {
  const match = value ? COMPACT_ISO.exec(value) : null;
  if (!match) return undefined;
  const [, y, mo, d, h, mi, s] = match.map(Number);
  return Date.UTC(y, mo - 1, d, h, mi, s);
}

function secondsMs(value: string | undefined, radix: 10 | 16): number | undefined {
  if (!value) return undefined;
  const pattern = radix === 16 ? /^[0-9a-f]{1,12}$/i : /^\d{1,12}$/;
  if (!pattern.test(value)) return undefined;
  return Number.parseInt(value, radix) * 1000;
}

function signedLifetimeMs(start: string | undefined, lifetime: string | undefined) {
  const startMs = compactIsoMs(start);
  const lifetimeMs = secondsMs(lifetime, 10);
  return startMs === undefined || lifetimeMs === undefined ? undefined : startMs + lifetimeMs;
}

/** When `url` stops working, if it says; `undefined` when it does not. */
export function urlExpiresAt(url: string): Date | undefined {
  let params: Map<string, string>;
  try {
    params = caseInsensitive(new URL(url).searchParams);
  } catch {
    return undefined;
  }
  const azure = params.get('se');
  const azureMs = azure && params.has('sig') ? Date.parse(azure) : Number.NaN;
  const ms =
    secondsMs(params.get('oe'), 16) ??
    secondsMs(params.get('expires'), 10) ??
    signedLifetimeMs(params.get('x-amz-date'), params.get('x-amz-expires')) ??
    signedLifetimeMs(params.get('x-goog-date'), params.get('x-goog-expires')) ??
    (Number.isFinite(azureMs) ? azureMs : undefined);
  return ms === undefined ? undefined : new Date(ms);
}

/** Whether `url` says it has stopped working by `now`. */
export function hasUrlExpired(url: string, now: Date = new Date()): boolean {
  const expiresAt = urlExpiresAt(url);
  return expiresAt !== undefined && expiresAt.getTime() <= now.getTime();
}
