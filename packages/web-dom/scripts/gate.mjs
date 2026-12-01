#!/usr/bin/env node
/**
 * The gates a page drawn with no React passes before `MENTION_WEB_DOM_ROUTES` may name it.
 *
 *   node scripts/gate.mjs                       # the fixture, end to end, on a stand-in export
 *   node scripts/gate.mjs --dist <export>       # the pages of pages.json on a real web export
 *   node scripts/gate.mjs --parity <react-url> <dom-url> [--api <fixtures.json>]
 *                                               # one page against the React app, both served
 *
 * The first two build the pages (`build-dom-pages.mjs`: no React in the bundle, the shell's
 * head), serve the export the way the apex proxy does for a switched-on page (each page's
 * path answered by `/_dom/<name>/index.html`), and in Chromium, light and dark:
 *
 * - no console error, page error, failed request or response of 400 and up;
 * - nothing of React's boot (`/_expo/`) is requested;
 * - the JS it downloads and its time to ready, recorded;
 * - for the fixture, its switch and button by pointer and by keyboard (Tab, Space, Enter).
 *
 * The fixture has no React twin, so the pixel differ is held to itself instead: the same
 * page twice must differ by 0 pixels and light against dark by more. `--parity` is the gate
 * for a real page: its React route and its DOM route at 412×915 and 1280×900, light and dark,
 * must differ by 0 pixels, with the same head, no console errors on either, and no more JS
 * or time to ready than React's. With `--api`, both pages get the same answers from the API
 * hosts (`{ "<method> <path>": <JSON body> }`, the query ignored); an API request the file
 * does not answer is refused and fails the gate, so live data never reaches a comparison.
 * Results print as JSON; any failure exits 1.
 */
import { readFileSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { chromium } from '@playwright/test';

import { buildDomPages } from './build-dom-pages.mjs';
import { headSignature } from './dom-pages.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, '.bloom/gate');
const SCHEMES = ['light', 'dark'];
/** Interleaved loads per side for the time-to-ready comparison. */
const RUNS = 5;
const failures = [];
const fail = (message) => failures.push(message);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.woff2': 'font/woff2',
  '.json': 'application/json',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

/**
 * The app's own `public/index.html` as an export writes it, with React's boot in it: a
 * preloaded layout chunk and the entry script. Those must not survive into a DOM document.
 */
function standInShell() {
  const template = readFileSync(join(ROOT, '../frontend/public/index.html'), 'utf8');
  return template
    .replaceAll('%LANG_ISO_CODE%', 'en')
    .replaceAll('%WEB_TITLE%', 'Mention')
    .replace(
      '</head>',
      '<link rel="preload" href="/_expo/static/js/web/_layout-0123456789abcdef.js" as="script"></head>',
    )
    .replace(
      '</body>',
      '<script src="/_expo/static/js/web/entry-0123456789abcdef.js" defer></script></body>',
    );
}

/** The export, served as the apex proxy serves it: each page's path is its DOM document. */
function serve(dist, pages) {
  const files = new Map();
  for (const entry of readdirSync(dist, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    files.set(
      `/${file
        .slice(dist.length + 1)
        .split(sep)
        .join('/')}`,
      file,
    );
  }
  for (const page of pages) {
    const document = join(dist, '_dom', page.name, 'index.html');
    files.set(page.path, document);
    files.set(`/_dom/${page.name}/`, document);
  }
  files.set('/', join(dist, 'index.html'));
  const server = createServer((req, res) => {
    const file = files.get(new URL(req.url ?? '/', 'http://localhost').pathname);
    if (!file) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' });
    res.end(readFileSync(file));
  });
  return new Promise((done) => server.listen(0, '127.0.0.1', () => done(server)));
}

/** Loads `url` in a fresh context and records what the gates read. */
/** An API host: `api.mention.org`, `api.oxy.so`, … */
const API_HOST = /^api\./;

async function load(browser, url, { scheme, width = 412, height = 915, ready, api }) {
  const context = await browser.newContext({ viewport: { width, height }, colorScheme: scheme });
  const unanswered = [];
  if (api) {
    await context.route(
      (target) => API_HOST.test(target.hostname),
      async (route) => {
        const request = route.request();
        const key = `${request.method()} ${new URL(request.url()).pathname}`;
        if (request.method() === 'OPTIONS') {
          await route.fulfill({ status: 204, headers: corsHeaders(request) });
        } else if (Object.hasOwn(api, key)) {
          await route.fulfill({
            status: 200,
            contentType: 'application/json',
            headers: corsHeaders(request),
            body: JSON.stringify(api[key]),
          });
        } else {
          unanswered.push(key);
          await route.abort('blockedbyclient');
        }
      },
    );
  }
  const page = await context.newPage();
  const problems = [];
  const requests = [];
  let jsBytes = 0;
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`console: ${message.text()}`);
  });
  page.on('pageerror', (error) => problems.push(`page error: ${error.message}`));
  page.on('requestfailed', (request) => problems.push(`failed: ${request.url()}`));
  page.on('request', (request) => requests.push(request.url()));
  page.on('response', async (response) => {
    if (response.status() >= 400) problems.push(`${response.status()}: ${response.url()}`);
    if (response.url().endsWith('.js')) {
      jsBytes += (await response.body().catch(() => Buffer.alloc(0))).length;
    }
  });
  const started = Date.now();
  await page.goto(url, { waitUntil: 'load' });
  await ready(page);
  const readyMs = await page.evaluate(() => Math.round(performance.now()));
  const wallMs = Date.now() - started;
  await page.waitForLoadState('networkidle');
  for (const key of unanswered) problems.push(`API request with no fixture: ${key}`);
  return { context, page, problems, requests, jsBytes, readyMs, wallMs };
}

/** What a cross-origin API answer carries so the page may read it. */
function corsHeaders(request) {
  const origin = request.headers().origin ?? '*';
  return {
    'access-control-allow-origin': origin,
    'access-control-allow-credentials': 'true',
    'access-control-allow-headers': request.headers()['access-control-request-headers'] ?? '*',
    'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    vary: 'Origin',
  };
}

/** Differing pixels between two PNGs, counted in the browser (no image library needed). */
async function differingPixels(browser, a, b) {
  const page = await browser.newPage();
  const count = await page.evaluate(
    async ([one, two]) => {
      const decode = async (base64) => {
        const image = new Image();
        image.src = `data:image/png;base64,${base64}`;
        await image.decode();
        const canvas = new OffscreenCanvas(image.width, image.height);
        const context = canvas.getContext('2d');
        context.drawImage(image, 0, 0);
        return context.getImageData(0, 0, image.width, image.height);
      };
      const [x, y] = await Promise.all([decode(one), decode(two)]);
      if (x.width !== y.width || x.height !== y.height) return Number.POSITIVE_INFINITY;
      let differing = 0;
      for (let i = 0; i < x.data.length; i += 4) {
        if (
          x.data[i] !== y.data[i] ||
          x.data[i + 1] !== y.data[i + 1] ||
          x.data[i + 2] !== y.data[i + 2] ||
          x.data[i + 3] !== y.data[i + 3]
        )
          differing += 1;
      }
      return differing;
    },
    [a.toString('base64'), b.toString('base64')],
  );
  await page.close();
  return count;
}

/** The fixture's own interactions, by pointer and by keyboard. */
async function fixtureInteractions(page) {
  const text = () => page.locator('#root').textContent();
  const expectText = async (wanted, step) => {
    if (!(await text()).includes(wanted)) fail(`fixture: after ${step}, "${wanted}" is not shown`);
  };
  await page.keyboard.press('Tab');
  const role = await page.evaluate(() => document.activeElement?.getAttribute('role'));
  if (role !== 'switch') fail(`fixture: Tab focuses ${role ?? 'nothing'}, not the switch`);
  await page.keyboard.press('Space');
  await expectText('Notifications on', 'Space on the switch');
  await page.keyboard.press('Space');
  await expectText('Notifications off', 'Space again');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expectText('Pressed 1 times', 'Enter on the button');
  await page.getByRole('switch').click();
  await expectText('Notifications on', 'a click on the switch');
  await page.getByRole('button', { name: 'Press' }).click();
  await expectText('Pressed 2 times', 'a click on the button');
}

async function gatePages({ dist, fixtures }) {
  const built = buildDomPages(dist, { fixtures, report: join(OUT, 'report.json') });
  if (built.length === 0) return [];
  const server = await serve(dist, built);
  const origin = `http://127.0.0.1:${server.address().port}`;
  const browser = await chromium.launch();
  const results = [];
  try {
    for (const page of built) {
      const isFixture = page.name === 'fixture';
      const shots = {};
      for (const scheme of SCHEMES) {
        const run = await load(browser, `${origin}${page.path}`, {
          scheme,
          ready: (p) =>
            isFixture
              ? p.getByText('ready', { exact: true }).waitFor()
              : p.waitForFunction(() => document.querySelector('#root')?.childElementCount),
        });
        for (const problem of run.problems) fail(`${page.name} (${scheme}): ${problem}`);
        const boot = run.requests.filter((url) => url.includes('/_expo/'));
        if (boot.length)
          fail(`${page.name} (${scheme}): React's boot was requested: ${boot.join(', ')}`);
        const served = readFileSync(join(dist, '_dom', page.name, 'index.html'), 'utf8');
        const shell = readFileSync(join(dist, 'index.html'), 'utf8');
        if (!isDeepStrictEqual(headSignature(served), headSignature(shell)))
          fail(`${page.name}: its head differs from the shell's`);
        shots[scheme] = await run.page.screenshot();
        writeFileSync(join(OUT, `${page.name}-${scheme}.png`), shots[scheme]);
        if (isFixture && scheme === 'light') await fixtureInteractions(run.page);
        results.push({
          page: page.name,
          scheme,
          jsBytes: run.jsBytes,
          readyMs: run.readyMs,
          wallMs: run.wallMs,
          problems: run.problems.length,
          knownDifferences: page.knownDifferences,
        });
        await run.context.close();
      }
      if (isFixture) {
        // The differ, held to itself: the same page again is 0, light against dark is not.
        const again = await load(browser, `${origin}${page.path}`, {
          scheme: 'light',
          ready: (p) => p.getByText('ready', { exact: true }).waitFor(),
        });
        const same = await differingPixels(browser, shots.light, await again.page.screenshot());
        await again.context.close();
        const apart = await differingPixels(browser, shots.light, shots.dark);
        if (same !== 0) fail(`differ: the fixture against itself differs by ${same} pixels`);
        if (!(apart > 0)) fail('differ: light and dark do not differ');
        results.push({ page: page.name, differSelfTest: { same, lightVsDark: apart } });
      }
    }
  } finally {
    await browser.close();
    server.close();
  }
  return results;
}

/** `--parity`: one page, its React route against its DOM route. */
async function gateParity(reactUrl, domUrl, api) {
  const browser = await chromium.launch();
  const results = [];
  try {
    const [reactHtml, domHtml] = await Promise.all(
      [reactUrl, domUrl].map(async (url) => (await fetch(url)).text()),
    );
    if (!isDeepStrictEqual(headSignature(reactHtml), headSignature(domHtml)))
      fail('parity: the DOM document head differs from the React one');
    for (const [width, height] of [
      [412, 915],
      [1280, 900],
    ]) {
      for (const scheme of SCHEMES) {
        const settled = (p) => p.waitForLoadState('networkidle');
        const react = await load(browser, reactUrl, { scheme, width, height, ready: settled, api });
        const dom = await load(browser, domUrl, { scheme, width, height, ready: settled, api });
        for (const problem of dom.problems) fail(`parity DOM (${scheme}, ${width}): ${problem}`);
        for (const problem of react.problems.filter((p) => p.startsWith('API request')))
          fail(`parity React (${scheme}, ${width}): ${problem}`);
        const pixels = await differingPixels(
          browser,
          await react.page.screenshot({ fullPage: true }),
          await dom.page.screenshot({ fullPage: true }),
        );
        if (pixels !== 0) fail(`parity (${scheme}, ${width}×${height}): ${pixels} pixels differ`);
        if (dom.jsBytes > react.jsBytes) fail(`parity (${scheme}): more JS than React`);
        results.push({
          scheme,
          viewport: `${width}x${height}`,
          pixels,
          react: {
            jsBytes: react.jsBytes,
            readyMs: react.readyMs,
            problems: react.problems.length,
          },
          dom: { jsBytes: dom.jsBytes, readyMs: dom.readyMs, problems: dom.problems.length },
        });
        await react.context.close();
        await dom.context.close();
      }
    }
    // Time to ready: one load is noise, so 5 interleaved loads each (412×915, light), medians
    // compared with a small allowance for the machine (5% or 5 ms, the larger).
    const settled = (p) => p.waitForLoadState('networkidle');
    const times = { react: [], dom: [] };
    for (let run = 0; run < RUNS; run += 1) {
      for (const [side, url] of [
        ['react', reactUrl],
        ['dom', domUrl],
      ]) {
        const loaded = await load(browser, url, { scheme: 'light', ready: settled, api });
        times[side].push(loaded.readyMs);
        await loaded.context.close();
      }
    }
    const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
    const readyMs = { react: median(times.react), dom: median(times.dom) };
    if (readyMs.dom > readyMs.react + Math.max(5, readyMs.react * 0.05))
      fail(
        `parity: ready in ${readyMs.dom} ms against React's ${readyMs.react} ms (medians of ${RUNS})`,
      );
    results.push({ timeToReady: { runs: RUNS, ...readyMs } });
  } finally {
    await browser.close();
  }
  return results;
}

mkdirSync(OUT, { recursive: true });
let results = [];
try {
  const parity = process.argv.indexOf('--parity');
  if (parity >= 0) {
    const apiAt = process.argv.indexOf('--api');
    const api =
      apiAt < 0 ? undefined : JSON.parse(readFileSync(resolve(process.argv[apiAt + 1]), 'utf8'));
    results = await gateParity(process.argv[parity + 1], process.argv[parity + 2], api);
  } else {
    const distAt = process.argv.indexOf('--dist');
    let dist;
    if (distAt >= 0) {
      dist = resolve(process.argv[distAt + 1]);
      if (!existsSync(join(dist, 'index.html'))) throw new Error(`${dist}: not a web export`);
    } else {
      dist = join(OUT, 'dist');
      mkdirSync(dist, { recursive: true });
      writeFileSync(join(dist, 'index.html'), standInShell());
    }
    results = await gatePages({ dist, fixtures: distAt < 0 });
  }
} catch (error) {
  fail(error instanceof Error ? error.message : String(error));
}
console.log(JSON.stringify({ results, failures }, null, 2));
process.exit(failures.length ? 1 : 0);
