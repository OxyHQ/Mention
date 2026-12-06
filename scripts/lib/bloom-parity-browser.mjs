// A headless Chrome for the parity checks, with a read-through cache for the apps' API reads. Both apps (the original and
// the Bloom one) call the same public APIs, and those APIs rate-limit by address (a crawl of 130 routes is enough to get
// HTTP 429 for ten minutes): every GET to an API host is answered from a disk cache after its first fetch, so the second
// app, the second run and a second agent see the same data and cost the servers nothing. It also makes the two apps
// comparable: they read the same posts.
//
//   import { openBrowser } from './lib/bloom-parity-browser.mjs';
//   const { browser, newContext } = await openBrowser();   // env: PLAYWRIGHT_FROM, CHROME_PATH, PARITY_CACHE
//   const context = await newContext({ width: 1280, height: 900 });

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, '../..');

export function loadPlaywright() {
  const candidates = [process.env.PLAYWRIGHT_FROM, path.join(root, 'package.json')].filter(Boolean);
  for (const from of candidates) {
    try {
      return createRequire(from)('playwright-core');
    } catch {
      // try the next place
    }
  }
  throw new Error(
    'playwright-core not found: set PLAYWRIGHT_FROM to the package.json of a project that has it',
  );
}

export function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  const cache = process.env.PUPPETEER_CACHE_DIR ?? path.join(os.homedir(), '.cache/puppeteer');
  const dir = path.join(cache, 'chrome-headless-shell');
  if (!fs.existsSync(dir)) return undefined;
  for (const v of fs.readdirSync(dir).sort().reverse()) {
    for (const sub of fs.readdirSync(path.join(dir, v))) {
      const exe = path.join(dir, v, sub, 'chrome-headless-shell');
      if (fs.existsSync(exe)) return exe;
    }
  }
  return undefined;
}

const API_HOST = /^(api\.[a-z0-9.-]+)$/i;

/** Answers GETs to `api.*` hosts from `dir`, fetching (and storing) on a miss. Never stores a 429 or a 5xx. */
async function cacheApi(context, dir) {
  fs.mkdirSync(dir, { recursive: true });
  await context.route(
    (url) => API_HOST.test(url.hostname),
    async (route) => {
      const request = route.request();
      if (request.method() !== 'GET' || request.headers().authorization) return route.fallback();
      const key = crypto.createHash('sha1').update(request.url()).digest('hex');
      const file = path.join(dir, `${key}.json`);
      if (fs.existsSync(file)) {
        const hit = JSON.parse(fs.readFileSync(file, 'utf8'));
        return route.fulfill({
          status: hit.status,
          headers: hit.headers,
          body: Buffer.from(hit.body, 'base64'),
        });
      }
      let response;
      try {
        response = await route.fetch();
      } catch {
        return route.abort();
      }
      const body = await response.body();
      if (response.status() < 500 && response.status() !== 429) {
        const headers = response.headers();
        delete headers['content-encoding'];
        delete headers['content-length'];
        fs.writeFileSync(
          file,
          JSON.stringify({
            url: request.url(),
            status: response.status(),
            headers,
            body: body.toString('base64'),
          }),
        );
      }
      return route.fulfill({ response, body });
    },
  );
}

export async function openBrowser({
  cache = process.env.PARITY_CACHE ?? path.join(os.tmpdir(), 'bloom-parity-cache'),
} = {}) {
  const playwright = loadPlaywright();
  const browser = await playwright.chromium.launch({ executablePath: findChrome() });
  async function newContext(viewport = { width: 1280, height: 900 }, options = {}) {
    const context = await browser.newContext({ viewport, ...options });
    if (cache) await cacheApi(context, cache);
    return context;
  }
  return { browser, newContext };
}
