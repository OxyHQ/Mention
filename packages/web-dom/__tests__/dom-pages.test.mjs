import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import {
  bundledModules,
  domDocument,
  hashedName,
  headSignature,
  reactModules,
  readPages,
  withoutReactBoot,
} from '../scripts/dom-pages.mjs';

const SHELL = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" /><style data-mention-theme-prepaint>:root{}</style><script data-mention-theme-prepaint>document.documentElement.dataset.t='1'</script>
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <link rel="preconnect" href="https://api.mention.earth" crossorigin />
    <link rel="preload" href="/assets/Inter.woff2" as="font" type="font/woff2" crossorigin data-mention-font-preload>
    <link rel="preload" href="/_expo/static/js/web/_layout-0123456789.js" as="script" data-mention-layout-preload>
    <link rel="modulepreload" href="/_expo/static/js/web/x-0123456789.js">
    <title>Mention</title>
    <style id="expo-reset">
      body { overflow: hidden; }
    </style>
  </head>
  <body>
    <div id="root"></div>
    <script src="/_expo/static/js/web/entry-0123456789.js" defer></script>
  </body>
</html>
`;

test('the shell loses React’s boot and keeps everything else', () => {
  const html = withoutReactBoot(SHELL);
  assert.doesNotMatch(html, /_expo/);
  assert.doesNotMatch(html, /expo-reset/);
  assert.doesNotMatch(html, /modulepreload/);
  assert.match(html, /data-mention-theme-prepaint>document/);
  assert.match(html, /as="font"/);
  assert.match(html, /<title>Mention<\/title>/);
});

test('a DOM document loads its module and stylesheet and keeps the shell’s head', () => {
  const html = domDocument(SHELL, {
    stylesheet: '/_dom/x/bloom-0123456789.css',
    script: '/_dom/x/entry-0123456789.js',
  });
  assert.match(html, /<link rel="stylesheet" href="\/_dom\/x\/bloom-0123456789\.css">/);
  assert.match(
    html,
    /<script type="module" src="\/_dom\/x\/entry-0123456789\.js"><\/script><\/head>/,
  );
  assert.match(html, /<div id="root" style="height:100%"><\/div>/);
  assert.deepEqual(headSignature(html), headSignature(SHELL));
});

test('the head signature sees a changed title, meta, link or language', () => {
  const base = headSignature(SHELL);
  assert.notDeepEqual(
    headSignature(SHELL.replace('<title>Mention</title>', '<title>X</title>')),
    base,
  );
  assert.notDeepEqual(headSignature(SHELL.replace('initial-scale=1', 'initial-scale=2')), base);
  assert.notDeepEqual(headSignature(SHELL.replace('api.mention.earth', 'api.example')), base);
  assert.notDeepEqual(headSignature(SHELL.replace('lang="en"', 'lang="es"')), base);
});

test('a shell with no empty root is refused', () => {
  assert.throws(() =>
    domDocument(SHELL.replace('<div id="root"></div>', ''), { stylesheet: 'a', script: 'b' }),
  );
});

test('content-hashed names match what the apex proxy caches as immutable', () => {
  const name = hashedName('entry.js', Buffer.from('x'));
  assert.match(name, /^entry-[a-f0-9]{10}\.js$/);
  assert.match(`/_dom/x/${name}`, /\/[^/?]+-[a-f0-9]{8,}\.(?:js|css|woff2)$/);
  assert.notEqual(name, hashedName('entry.js', Buffer.from('y')));
});

test('the module list comes from the development bundle and React in it is found', () => {
  const bundle =
    '// .bloom/dom/core.ts\nvar a;\n// entry.ts\n// ../node_modules/react-dom/cjs/react-dom.production.js\n';
  const modules = bundledModules(bundle);
  assert.deepEqual(modules, [
    '../node_modules/react-dom/cjs/react-dom.production.js',
    '.bloom/dom/core.ts',
    'entry.ts',
  ]);
  assert.deepEqual(reactModules(modules), [
    '../node_modules/react-dom/cjs/react-dom.production.js',
  ]);
  assert.deepEqual(
    reactModules(['.bloom/dom/core.ts', 'node_modules/react-native-web/dist/index.js']),
    ['node_modules/react-native-web/dist/index.js'],
  );
  assert.deepEqual(reactModules(['node_modules/@oxy.so/bloom-language/lib/text.js']), []);
});

test('pages.json is checked', () => {
  const dir = mkdtempSync(join(tmpdir(), 'web-dom-'));
  try {
    const file = join(dir, 'pages.json');
    const write = (manifest) => writeFileSync(file, JSON.stringify(manifest));
    write({ pages: [{ name: 'about', view: 'Pages/About', path: '/about' }], fixtures: [] });
    assert.equal(readPages(file).pages.length, 1);
    write({ pages: [{ name: 'About', view: 'Pages/About', path: '/about' }] });
    assert.throws(() => readPages(file), /name/);
    write({ pages: [{ name: 'about', view: 'About', path: '/about' }] });
    assert.throws(() => readPages(file), /view/);
    write({ pages: [{ name: 'about', view: 'Pages/About', path: '/about/' }] });
    assert.throws(() => readPages(file), /path/);
    write({
      pages: [{ name: 'about', view: 'Pages/About', path: '/about' }],
      fixtures: [{ name: 'about', view: 'Fixtures/About', path: '/x' }],
    });
    assert.throws(() => readPages(file), /twice/);
    write({
      pages: [{ name: 'about', view: 'Pages/About', path: '/about', knownDifferences: [''] }],
    });
    assert.throws(() => readPages(file), /knownDifferences/);
    write({ pages: [{ name: 'about', view: 'Pages/About', path: '/about', layout: 'Shell' }] });
    assert.throws(() => readPages(file), /layout/);
    write({
      pages: [{ name: 'about', view: 'Pages/About', path: '/about', layout: 'Shell/MentionShell' }],
    });
    assert.equal(readPages(file).pages[0].layout, 'Shell/MentionShell');
    write({
      pages: [
        {
          name: 'about',
          view: 'Pages/About',
          path: '/about',
          knownDifferences: ['Sign in links to /signin instead of opening the dialog in place.'],
        },
      ],
    });
    assert.equal(readPages(file).pages[0].knownDifferences.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the committed pages.json is valid and its fixtures are never routed pages', () => {
  const { pages, fixtures } = readPages(new URL('../pages.json', import.meta.url).pathname);
  const names = new Set(pages.map((page) => page.name));
  for (const fixture of fixtures) assert.equal(names.has(fixture.name), false);
});
