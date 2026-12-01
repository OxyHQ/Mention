import { describe, expect, it } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { DOM_PAGES, domDocumentFor, type DomPage } from '../services/webshell/domPages';

const PAGES: readonly DomPage[] = [
  { name: 'transparency', path: '/settings/fediverse/transparency' },
  { name: 'fixture', path: '/__dom-fixture' },
];

/** The web shell's own pages: they never reach the apex proxy (`webShell.routes.ts`). */
const WEB_SHELL_PATH = /^\/(?:$|@|p\/|c\/|hashtag\/|robots\.txt$|sitemap)/;

describe('domDocumentFor', () => {
  it('serves every path with the app shell when no page is switched on (the default)', () => {
    expect(domDocumentFor('/settings/fediverse/transparency', new Set(), PAGES)).toBeNull();
    expect(domDocumentFor('/', new Set(), PAGES)).toBeNull();
  });

  it('serves a switched-on page its DOM document at exactly its path', () => {
    const on = new Set(['transparency']);
    expect(domDocumentFor('/settings/fediverse/transparency', on, PAGES)).toBe(
      '/_dom/transparency/',
    );
    expect(domDocumentFor('/settings/fediverse/transparency/', on, PAGES)).toBe(
      '/_dom/transparency/',
    );
    expect(domDocumentFor('/settings/fediverse', on, PAGES)).toBeNull();
    expect(domDocumentFor('/settings/fediverse/transparency/x', on, PAGES)).toBeNull();
  });

  it('leaves a page that is built but not switched on to the app shell', () => {
    expect(domDocumentFor('/__dom-fixture', new Set(['transparency']), PAGES)).toBeNull();
  });

  it('ignores a switched-on name no page has', () => {
    expect(domDocumentFor('/settings/fediverse/transparency', new Set(['nope']), PAGES)).toBeNull();
  });
});

describe('DOM_PAGES', () => {
  it('is exactly the pages packages/web-dom builds', () => {
    const manifest = JSON.parse(
      readFileSync(join(import.meta.dir, '../../../web-dom/pages.json'), 'utf8'),
    ) as { pages: { name: string; path: string }[] };
    expect(DOM_PAGES.map(({ name, path }) => ({ name, path }))).toEqual(
      manifest.pages.map(({ name, path }) => ({ name, path })),
    );
  });

  it("names each page once and never claims one of the web shell's own paths", () => {
    expect(new Set(DOM_PAGES.map((page) => page.name)).size).toBe(DOM_PAGES.length);
    for (const page of DOM_PAGES) expect(WEB_SHELL_PATH.test(page.path)).toBe(false);
  });
});
