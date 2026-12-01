import {
  type EntryParams,
  homeHrefPreservingEntry,
  isPreservedEntryParam,
} from '@/lib/signupEntry';

/** The routes that open the account flow; a `returnTo` naming one of them goes home instead. */
const ACCOUNT_ENTRY_PATHS = new Set(['/signin', '/signup']);

/** The longest `returnTo` followed; anything longer is not one of our links. */
const MAX_RETURN_TO = 2048;

function first(value: EntryParams[string]): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * `returnTo` when it is a path of this app, else `null`. Only a same-origin path is
 * followed: it starts with one `/` (never `//` or `/\`, which a browser reads as
 * another host), holds no control character or backslash, and is not itself
 * `/signin` or `/signup`. Anything else goes home, so these routes never send a
 * reader to another site.
 */
export function safeReturnTo(raw: string | undefined): string | null {
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > MAX_RETURN_TO) return null;
  if (!raw.startsWith('/') || raw.startsWith('//')) return null;
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what this refuses.
  if (/[\\\u0000-\u001f\u007f]/.test(raw)) return null;
  let url: URL;
  try {
    url = new URL(raw, 'https://mention.invalid');
  } catch {
    return null;
  }
  if (url.origin !== 'https://mention.invalid') return null;
  if (ACCOUNT_ENTRY_PATHS.has(url.pathname.replace(/\/+$/, '') || '/')) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * Where `/signin` and `/signup` leave the reader: the `returnTo` page, else Home,
 * carrying the campaign and locale query of the link that brought them (`signupEntry`)
 * unless that page already names the same key.
 */
export function accountEntryDestination(params: EntryParams): string {
  const target = safeReturnTo(first(params.returnTo));
  if (!target) return homeHrefPreservingEntry(params);
  const url = new URL(target, 'https://mention.invalid');
  for (const key of Object.keys(params).sort()) {
    if (!isPreservedEntryParam(key) || url.searchParams.has(key)) continue;
    const value = first(params[key]);
    if (typeof value === 'string' && value.length > 0) url.searchParams.append(key, value);
  }
  return `${url.pathname}${url.search}${url.hash}`;
}
