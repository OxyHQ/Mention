#!/usr/bin/env node
/**
 * Builds Mention's pages that are drawn with no React into the web export.
 *
 *   node scripts/build-dom-pages.mjs <dist>              # the pages of pages.json
 *   node scripts/build-dom-pages.mjs <dist> --fixtures   # and the test-only fixtures (the gate)
 *
 * For each page: `bloom build web --renderer dom --view <view>` (Bloom ADR 0004), then
 *
 * 1. the bundle's modules, read from a development build, must hold no React, React DOM or
 *    React Native (the compiler already fails a bundle that calls React; this proves none is
 *    even present);
 * 2. its module, stylesheet and fonts go to `<dist>/_dom/<name>/` under content-hashed names,
 *    which the apex proxy caches as immutable;
 * 3. its document, `<dist>/_dom/<name>/index.html`, is the export's own `index.html` with
 *    React's boot replaced by the page's module and stylesheet (`domDocument`), and its head
 *    must say what the shell's says (`headSignature`).
 *
 * The backend serves that document at the page's path only when `MENTION_WEB_DOM_ROUTES`
 * names it (`packages/backend/src/services/webshell/domPages.ts`). The bytes, gzip size and
 * modules of each page go to `.bloom/report.json` (or `--report <file>`), never into the
 * export. With no page to build it changes nothing and needs no compiler.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { gzipSync } from 'node:zlib';

import {
  bundledModules,
  domDocument,
  hashedName,
  headSignature,
  reactModules,
  readPages,
} from './dom-pages.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const BUILT = join(ROOT, '.bloom/dist/web');

function argument(name) {
  const at = process.argv.indexOf(name);
  return at < 0 ? undefined : process.argv[at + 1];
}

/**
 * The app's compiler (`packages/frontend`'s pin): the workspace holds one copy of each Oxy
 * package (`doctor:oxy`), so the DOM pages build with the compiler the app builds with.
 * `--renderer dom` came with compiler 1.15.0; an older pin refuses to build a page.
 */
const DOM_COMPILER = [1, 15, 0];

function appCompiler() {
  const require = createRequire(join(ROOT, '../frontend/package.json'));
  const manifest = require.resolve('@oxy.so/bloom-language-compiler/package.json');
  const { version } = JSON.parse(readFileSync(manifest, 'utf8'));
  const [major, minor, patch] = version.split(/[.-]/).map(Number);
  const [wantMajor, wantMinor, wantPatch] = DOM_COMPILER;
  const old =
    major < wantMajor ||
    (major === wantMajor && (minor < wantMinor || (minor === wantMinor && patch < wantPatch)));
  if (old) {
    throw new Error(
      `the app pins @oxy.so/bloom-language-compiler ${version}, which has no DOM renderer ` +
        `(${DOM_COMPILER.join('.')} or later): move packages/frontend's pin first`,
    );
  }
  return join(dirname(manifest), 'js/bloomc.js');
}

/** `bloom build web --renderer dom`, with the app's compiler. */
function bloomBuild(compiler, page, development) {
  const args = [compiler, 'build', 'web', '--renderer', 'dom', '--view', page.view];
  if (page.layout) args.push('--layout', page.layout);
  if (development) args.push('--dev');
  const result = spawnSync(process.execPath, args, { cwd: ROOT, stdio: 'inherit' });
  if (result.status !== 0) throw new Error(`${page.view}: bloom build web --renderer dom failed`);
}

/** Builds one page into `<dist>/_dom/<name>/` and returns what the report records of it. */
function buildPage(page, dist, shell, compiler) {
  bloomBuild(compiler, page, true);
  const modules = bundledModules(readFileSync(join(BUILT, 'entry.js'), 'utf8'));
  if (modules.length === 0)
    throw new Error(`${page.name}: no module list in the development bundle`);
  const react = reactModules(modules);
  if (react.length) throw new Error(`${page.name}: React is in the bundle: ${react.join(', ')}`);

  bloomBuild(compiler, page, false);
  const out = join(dist, '_dom', page.name);
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const served = (file) => `/_dom/${page.name}/${file}`;

  // Fonts first: the stylesheet names them.
  const renamed = new Map();
  for (const file of readdirSync(BUILT)) {
    if (!file.endsWith('.woff2')) continue;
    const bytes = readFileSync(join(BUILT, file));
    renamed.set(file, hashedName(file, bytes));
    writeFileSync(join(out, renamed.get(file)), bytes);
  }
  let css = readFileSync(join(BUILT, 'bloom.css'), 'utf8');
  for (const [from, to] of renamed) css = css.replaceAll(`url(${from})`, `url(${to})`);
  const stylesheet = hashedName('bloom.css', css);
  writeFileSync(join(out, stylesheet), css);

  let jsBytes = 0;
  let jsGzipBytes = 0;
  let script;
  for (const file of readdirSync(BUILT)) {
    if (!file.endsWith('.js')) continue;
    const bytes = readFileSync(join(BUILT, file));
    jsBytes += bytes.length;
    jsGzipBytes += gzipSync(bytes, { level: 9 }).length;
    // The entry is named by its content; bun's split chunks already are.
    const name = file === 'entry.js' ? hashedName(file, bytes) : file;
    if (file === 'entry.js') script = name;
    writeFileSync(join(out, name), bytes);
  }
  if (!script) throw new Error(`${page.name}: the build wrote no entry.js`);

  const html = domDocument(shell, { stylesheet: served(stylesheet), script: served(script) });
  if (!isDeepStrictEqual(headSignature(html), headSignature(shell))) {
    throw new Error(`${page.name}: its document's head differs from the shell's`);
  }
  writeFileSync(join(out, 'index.html'), html);
  return {
    name: page.name,
    path: page.path,
    view: page.view,
    layout: page.layout ?? null,
    knownDifferences: page.knownDifferences ?? [],
    jsBytes,
    jsGzipBytes,
    cssBytes: Buffer.byteLength(css),
    modules,
  };
}

export function buildDomPages(
  dist,
  { fixtures = false, report = join(ROOT, '.bloom/report.json') } = {},
) {
  const manifest = readPages(join(ROOT, 'pages.json'));
  const pages = [...manifest.pages, ...(fixtures ? manifest.fixtures : [])];
  rmSync(join(dist, '_dom'), { recursive: true, force: true });
  if (pages.length === 0) {
    console.log('web-dom: no page is drawn with no React yet; the export is unchanged');
    return [];
  }
  const index = join(dist, 'index.html');
  if (!existsSync(index)) throw new Error(`${index}: build the web export first`);
  const shell = readFileSync(index, 'utf8');
  const compiler = appCompiler();
  const built = pages.map((page) => buildPage(page, dist, shell, compiler));
  mkdirSync(dirname(report), { recursive: true });
  writeFileSync(report, `${JSON.stringify({ pages: built }, null, 2)}\n`);
  for (const page of built) {
    console.log(
      `web-dom: ${page.name} (${page.path}): ${(page.jsBytes / 1024).toFixed(1)} KiB JS, ` +
        `${(page.jsGzipBytes / 1024).toFixed(1)} KiB gzip, ${page.modules.length} modules, no React`,
    );
  }
  return built;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dist = process.argv[2];
  if (!dist || dist.startsWith('--')) {
    console.error('usage: build-dom-pages.mjs <dist> [--fixtures] [--report <file>]');
    process.exit(2);
  }
  try {
    buildDomPages(resolve(dist), {
      fixtures: process.argv.includes('--fixtures'),
      report: argument('--report') ? resolve(argument('--report')) : undefined,
    });
  } catch (error) {
    console.error(`web-dom: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
