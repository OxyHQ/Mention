#!/usr/bin/env node
// Opens every URL of the ORIGINAL app's route table in the original and in the new Bloom app (signed out) and
// records what each one draws: status, final path, title, visible text, the stub / gate / not-found markers,
// console and API failures. The matrix (`scripts/bloom-parity.mjs`) reads the result as its verification column.
//
//   node scripts/bloom-parity-crawl.mjs --orig http://localhost:4325 --new http://localhost:4350 \
//        [--also snapshot=http://localhost:4320] [--out docs/bloom-parity/crawl.json] [--shots <dir>]
//
// It never launches a browser on a developer machine: run it on CI (`.github/workflows/bloom-parity.yml`) or against a Chrome
// already running elsewhere (`--cdp http://127.0.0.1:9222`, PARITY_CDP). Needs `playwright-core` (resolved from
// PLAYWRIGHT_FROM, a `package.json` path of a project that has it, else from this repo).
// API reads go through a disk cache shared by both apps (`lib/bloom-parity-browser.mjs`, PARITY_CACHE), because the
// APIs rate-limit by address. It talks to the URLs given and to the APIs those apps call; it installs nothing.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openBrowser } from './lib/bloom-parity-browser.mjs';
import { originalCheckout, originalRoutes } from './lib/bloom-parity-inventory.mjs';
import { stringify } from './lib/bloom-parity-json.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '..');
/** The original app's routes are read from `main`, which keeps it. */
const frontend = originalCheckout(root);

function arg(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : fallback;
}
function args(name) {
  const out = [];
  process.argv.forEach((a, i) => {
    if (a === `--${name}`) out.push(process.argv[i + 1]);
  });
  return out;
}

const targets = [
  { label: 'original', base: arg('orig', 'http://localhost:4325') },
  { label: 'new', base: arg('new', 'http://localhost:4350') },
];
for (const also of args('also')) {
  const [label, base] = also.split('=');
  targets.push({ label, base });
}
const outFile = path.resolve(root, arg('out', 'docs/bloom-parity/crawl.json'));
const shotsDir = arg('shots', '');
if (arg('cdp')) process.env.PARITY_CDP = arg('cdp');
const concurrency = Number(arg('concurrency', '3'));
const only = arg('only', '');
const delay = Number(arg('delay', '0'));

const SAMPLE_SEED = [
  '/',
  '/explore',
  '/explore/trending',
  '/search',
  '/feeds',
  '/explore/starter-packs',
];

/** The first real value for each dynamic route, from the hrefs of the original's seed pages (every `:param` falls back to a fake id). */
async function discoverSamples(newContext, base) {
  const samples = {};
  const page = await (await newContext()).newPage();
  const hrefs = new Set();
  for (const seed of SAMPLE_SEED) {
    try {
      await page.goto(base + seed, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {});
      await page.waitForTimeout(1500);
      const found = await page.$$eval('a[href]', (as) => as.map((a) => a.getAttribute('href')));
      for (const h of found) if (h?.startsWith('/')) hrefs.add(h.split('?')[0].split('#')[0]);
    } catch {
      // a seed that fails is a finding of the crawl itself, not of discovery
    }
  }
  await page.context().close();
  const pick = (re) => [...hrefs].find((h) => re.test(h));
  const handle = pick(/^\/@[^/]+$/);
  samples.username = arg('username', handle && !handle.includes('@', 2) ? handle.slice(2) : 'oxy');
  samples.id = pick(/^\/p\/[^/]+$/)?.slice(3) ?? '00000000-0000-0000-0000-000000000000';
  samples.tag = pick(/^\/hashtag\/[^/]+$/)?.slice(9) ?? 'mention';
  samples.name = pick(/^\/t\/[^/]+$/)?.slice(3) ?? 'hamilton';
  samples.feed = pick(/^\/feeds\/(?!marketplace|new|view)[^/]+$/)?.slice(7);
  samples.starterPack = pick(/^\/starter-packs\/(?!create)[^/]+$/)?.slice(14);
  samples.list = pick(/^\/lists\/(?!create)[^/]+$/)?.slice(7);
  samples.query = 'mention';
  samples.found = [...hrefs].length;
  return samples;
}

function fill(url, s) {
  const FAKE = '00000000-0000-0000-0000-000000000000';
  return url
    .replace('/@:username', `/@${s.username}`)
    .replace(':username', s.username)
    .replace(/\/feeds\/:id/, `/feeds/${s.feed ?? FAKE}`)
    .replace(/\/starter-packs\/:id/, `/starter-packs/${s.starterPack ?? FAKE}`)
    .replace(/\/lists\/:id/, `/lists/${s.list ?? FAKE}`)
    .replace('/p/:id', `/p/${s.id}`)
    .replace(':tag', s.tag)
    .replace('/t/:name', `/t/${s.name}`)
    .replace(':query', s.query)
    .replace(':laneId', 'lane-1')
    .replace(/:topicId/, 'topic-1')
    .replace(/:statId/, 'stat-1')
    .replace(/:[A-Za-z]+/g, FAKE);
}

async function visit(context, target, url, shot) {
  const page = await context.newPage();
  const failures = [];
  const errors = [];
  let main = null;
  page.on('response', (r) => {
    if (!main && r.request().resourceType() === 'document') main = r.status();
    const status = r.status();
    const u = new URL(r.url());
    if (
      status >= 400 &&
      r.request().resourceType() !== 'image' &&
      !/favicon|\.map$/.test(u.pathname)
    )
      failures.push(`${status} ${u.host}${u.pathname}`.slice(0, 120));
  });
  page.on('pageerror', (e) => errors.push(String(e.message ?? e).slice(0, 140)));
  const started = Date.now();
  let navError = '';
  try {
    await page.goto(target.base + url, { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.waitForLoadState('networkidle', { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(1200);
  } catch (e) {
    navError = String(e.message ?? e).slice(0, 140);
  }
  let text = '';
  let title = '';
  let finalPath = '';
  let headings = 0;
  let images = 0;
  let links = 0;
  try {
    // biome-ignore lint/performance/useDomNodeTextContent: the rendered text (what a reader sees) is the point.
    text = await page.evaluate(() => document.body?.innerText ?? '');
    title = await page.title();
    finalPath = new URL(page.url()).pathname + new URL(page.url()).search;
    headings = await page.evaluate(
      () => document.querySelectorAll('h1,h2,h3,[role=heading]').length,
    );
    images = await page.evaluate(() => document.images.length);
    links = await page.evaluate(() => document.links.length);
    if (shotsDir) {
      fs.mkdirSync(path.join(shotsDir, target.label), { recursive: true });
      await page.screenshot({ path: path.join(shotsDir, target.label, `${shot}.png`) });
    }
  } catch (e) {
    navError ||= String(e.message ?? e).slice(0, 140);
  }
  await page.close();
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  return {
    status: main,
    finalPath,
    title,
    ms: Date.now() - started,
    textLength: text.length,
    lines: lines.slice(0, 60).map((l) => l.slice(0, 140)),
    headings,
    images,
    links,
    failures: [...new Set(failures)].slice(0, 6),
    errors: errors.slice(0, 3),
    navError,
  };
}

async function main() {
  const { browser, newContext } = await openBrowser();
  const routes = originalRoutes(frontend).filter(
    (r) => r.url !== '/*' && (!only || r.url.includes(only)),
  );
  const samples = await discoverSamples(newContext, targets[0].base);
  console.error('samples', JSON.stringify(samples));
  const jobs = routes.map((r) => ({ route: r.url, url: fill(r.url, samples) }));
  jobs.push({ route: '(unknown path)', url: '/this-route-does-not-exist-bloom-parity' });
  const results = jobs.map((j) => ({ ...j, results: {} }));
  let next = 0;
  let done = 0;
  const save = () => {
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(
      outFile,
      `${stringify({
        generatedBy: 'scripts/bloom-parity-crawl.mjs',
        viewport: '1280x900',
        signedIn: false,
        browser: process.env.PARITY_CDP
          ? `Chrome driven over CDP (${new Date().toISOString().slice(0, 10)})`
          : `Chromium on a CI runner, driven by Playwright (${new Date().toISOString().slice(0, 10)})`,
        runs: { 1: 'all routes of the original, one pass' },
        targets,
        samples,
        results: results
          .filter((r) => Object.keys(r.results).length === targets.length)
          .map((r) => ({ ...r, run: 1 })),
      })}\n`,
    );
  };
  async function worker() {
    const contexts = {};
    for (const target of targets) contexts[target.label] = await newContext();
    for (;;) {
      const i = next++;
      if (i >= jobs.length) return;
      const job = jobs[i];
      const slug = job.url.replace(/[^a-z0-9]+/gi, '_').slice(0, 80) || 'root';
      await Promise.all(
        targets.map(async (target) => {
          results[i].results[target.label] = await visit(
            contexts[target.label],
            target,
            job.url,
            slug,
          );
        }),
      );
      done += 1;
      if (delay) await new Promise((r) => setTimeout(r, delay));
      process.stderr.write(`${done}/${jobs.length} ${job.url}\n`);
      if (done % 10 === 0) save();
    }
  }
  await Promise.all(Array.from({ length: concurrency }, worker));
  await browser.close();
  save();
  console.error(`wrote ${path.relative(root, outFile)}`);
}

await main();
