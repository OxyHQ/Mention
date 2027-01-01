/**
 * Mention's internal test and QA accounts: confirmed `@test` and `@test123`.
 *
 * Their pages stay public and crawlable (`200`), so a search engine can read
 * the `noindex,follow` they carry (meta robots and `X-Robots-Tag`), but nothing
 * lists them: not the sitemaps (their profiles, posts, videos, starter packs
 * and hashtag counts), not IndexNow. The accounts themselves are never changed.
 *
 * Oxy has no attribute that marks an account as internal, so the handles are
 * named here, compared case-insensitively. A federated account's handle always
 * carries its host (`test@example.social`), so it never matches.
 */

/** Lower-case handles, without the `@`. */
export const INTERNAL_TEST_HANDLES: ReadonlySet<string> = new Set(['test', 'test123']);

/** The `X-Robots-Tag` an internal account's profile and post pages are served with. */
export const INTERNAL_ROBOTS_HEADER = 'noindex, follow';

/** Whether this handle (`test`, `@Test123`) is one of Mention's internal test accounts. */
export function isInternalTestHandle(handle: string | null | undefined): boolean {
  if (!handle) return false;
  return INTERNAL_TEST_HANDLES.has(handle.trim().replace(/^@/, '').toLowerCase());
}
