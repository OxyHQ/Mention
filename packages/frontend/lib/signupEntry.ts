/**
 * Query keys Oxy's entry link reads for campaign attribution and guest locale
 * (`readEntryLink`). Oxy reads these from the document URL or the initial link.
 */
const ENTRY_QUERY_KEYS = new Set(['fbclid', 'lang']);

export type EntryParamValue = string | string[] | undefined;
export type EntryParams = Record<string, EntryParamValue>;

export function isPreservedEntryParam(key: string): boolean {
  return key.startsWith('utm_') || ENTRY_QUERY_KEYS.has(key);
}

/** `?utm_source=…` (and the other entry params), or `''` when there are none. */
export function preservedEntryQuery(params: EntryParams): '' | `?${string}` {
  const search = new URLSearchParams();
  for (const key of Object.keys(params).sort()) {
    if (!isPreservedEntryParam(key)) continue;
    const raw = params[key];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (typeof value !== 'string' || value.length === 0) continue;
    search.append(key, value);
  }
  const query = search.toString();
  return query ? `?${query}` : '';
}

/** Home, still carrying the entry query from a legacy signup link. */
export function homeHrefPreservingEntry(params: EntryParams): '/' | `/?${string}` {
  return `/${preservedEntryQuery(params)}`;
}
