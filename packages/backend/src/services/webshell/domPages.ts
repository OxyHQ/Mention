/**
 * Apex pages served with no React (Bloom ADR 0004, "the web without React").
 *
 * A page here is drawn by Bloom's DOM renderer: `packages/web-dom` builds each one
 * (`bloom build web --renderer dom`) into the frontend export at
 * `/_dom/<name>/index.html` (served as `/_dom/<name>/`), a document made from the app shell's own `index.html`
 * with React's boot scripts replaced by the page's one module and its stylesheet, so
 * its head (title, metadata, inline theme prepaint) is the shell's byte for byte.
 *
 * Nothing is served this way unless `MENTION_WEB_DOM_ROUTES` names the page: the
 * default is the React app for every route. A page that is switched on but missing
 * from the export falls back to the shell (`apexFrontendProxy`), so a backend that
 * deploys before the frontend never serves a 404 in its place.
 *
 * {@link DOM_PAGES} must equal `packages/web-dom/pages.json`'s `pages`
 * (`domPages.test.ts`). A page joins both only once it passes the gates in
 * `packages/web-dom/scripts/gate.mjs`: no React in its bundle, the shell's head,
 * zero differing pixels against the React page in light and dark, the same keyboard
 * behaviour, no console errors, and its bytes and time to ready measured.
 */

export interface DomPage {
  /** The page's name in `pages.json` and in `MENTION_WEB_DOM_ROUTES`. */
  readonly name: string;
  /** The one apex path it answers, exactly (no trailing slash, no parameters). */
  readonly path: string;
}

/** Every page `packages/web-dom` builds. Real pages join as their gaps close. */
export const DOM_PAGES: readonly DomPage[] = [];

/** Where the export holds the DOM pages' documents and assets. */
export const DOM_PAGE_ROOT = '/_dom/';

/**
 * The export path of the DOM document that answers `path`, or `null` for the app's
 * shell: when no enabled page answers it, which with the default empty switch is
 * every path.
 */
export function domDocumentFor(
  path: string,
  enabled: ReadonlySet<string>,
  pages: readonly DomPage[] = DOM_PAGES,
): string | null {
  if (enabled.size === 0) return null;
  const normalized = path.length > 1 && path.endsWith('/') ? path.slice(0, -1) : path;
  const page = pages.find((candidate) => candidate.path === normalized);
  if (!page || !enabled.has(page.name)) return null;
  // The directory, not `index.html`: the shell Worker's assets redirect that to it.
  return `${DOM_PAGE_ROOT}${page.name}/`;
}
