/** A full page of authors plus headroom for duplicates and screened posts. */
export function hasVideoReserve(
  rows: readonly { oxyUserId?: string | null }[],
  limit: number,
): boolean {
  if (rows.length < Math.ceil(limit * 1.5)) return false;
  const authors = new Set<string>();
  for (const row of rows) {
    if (row.oxyUserId) authors.add(row.oxyUserId);
    if (authors.size >= limit) return true;
  }
  return false;
}
