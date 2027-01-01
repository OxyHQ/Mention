/**
 * Opens the Expo web app in CI as if it were served from its real origin, and reports what a
 * person would hit: console errors, failed requests, fonts, and the answers of the API.
 *
 *   node browser-check.mjs --base http://127.0.0.1:4371 --origin https://mention.org --api https://api.mention.org \
 *     [--out shots] [--width 1600] [--height 1000] / /explore /watch
 *
 * `--base` is where the build is served (`wrangler dev` of this directory). Requests for `--origin` are answered from it,
 * so the page runs under the origin the API's CORS list knows while nothing is deployed; requests for the API go to the
 * real API. Without `--base` the page is loaded from `--origin` itself (the deployed app); CHROME_ARGS adds browser flags
 * (e.g. `--host-resolver-rules=MAP beta.example.org 1.2.3.4` before a local resolver knows a new host). Needs `playwright-core` (the repository's, or PLAYWRIGHT_REQUIRE_FROM=<a file beside its node_modules>) and a
 * Chromium (CHROME=<executable>; the default is Playwright's own).
 */
import { mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

const args = process.argv.slice(2);
const options = { width: '1600', height: '1000', out: 'shots' };
const paths = [];
for (let i = 0; i < args.length; i++) {
  if (args[i].startsWith('--')) options[args[i].slice(2)] = args[++i];
  else paths.push(args[i]);
}
for (const required of ['origin', 'api']) {
  if (!options[required]) throw new Error(`browser-check: --${required} is required`);
}
if (paths.length === 0) paths.push('/');

const { chromium } = createRequire(process.env.PLAYWRIGHT_REQUIRE_FROM ?? import.meta.url)(
  'playwright-core',
);
mkdirSync(options.out, { recursive: true });
const browser = await chromium.launch({
  executablePath: process.env.CHROME || undefined,
  args: ['--no-sandbox', ...(process.env.CHROME_ARGS ? process.env.CHROME_ARGS.split('|') : [])],
});
const context = await browser.newContext({
  viewport: { width: Number(options.width), height: Number(options.height) },
});
if (options.base)
  await context.route(`${options.origin}/**`, async (route) => {
    const url = new URL(route.request().url());
    const headers = { ...route.request().headers() };
    delete headers.host;
    const response = await fetch(`${options.base}${url.pathname}${url.search}`, {
      method: route.request().method(),
      headers,
      redirect: 'manual',
    });
    await route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });

let failed = false;
for (const path of paths) {
  const page = await context.newPage();
  const problems = [];
  const api = [];
  page.on('console', (message) => {
    if (message.type() === 'error') problems.push(`console: ${message.text().slice(0, 200)}`);
  });
  page.on('pageerror', (error) => problems.push(`pageerror: ${String(error).slice(0, 200)}`));
  page.on('requestfailed', (request) =>
    problems.push(`failed: ${request.url().slice(0, 120)} ${request.failure()?.errorText}`),
  );
  page.on('response', (response) => {
    if (response.url().startsWith(options.api)) {
      api.push(
        `${response.status()} ${response.url().slice(options.api.length, options.api.length + 70)}`,
      );
    }
  });
  const document = await page.goto(`${options.origin}${path}`, { waitUntil: 'load' });
  // The picker hands the cropper and uploader a blob URL. Reading it exercises
  // the served page's connect-src without a real file or an account change.
  const canReadPickedFile = await page.evaluate(async () => {
    const url = URL.createObjectURL(new Blob(['avatar']));
    try {
      const response = await fetch(url);
      return response.ok && (await response.text()) === 'avatar';
    } catch {
      return false;
    } finally {
      URL.revokeObjectURL(url);
    }
  });
  if (!canReadPickedFile) problems.push('Cannot read a local file for cropping or upload');
  await page.waitForTimeout(6000);
  const fonts = await page.evaluate(async () => {
    await document.fonts.ready;
    return [...document.fonts]
      .filter((face) => face.status === 'loaded')
      .map((face) => face.family);
  });
  const title = await page.title();
  const text = (await page.evaluate(() => document.querySelector('#root')?.textContent ?? ''))
    .replace(/\s+/g, ' ')
    .slice(0, 160);
  if (!text.trim()) problems.push('Expo did not render text in #root');
  const file = `${options.out}/${path.replace(/[^a-z0-9]+/gi, '_') || 'home'}-${options.width}.png`;
  await page.screenshot({ path: file });
  console.log(`\n${path}  document ${document?.status()}  title "${title}"`);
  console.log(`  fonts loaded: ${[...new Set(fonts)].join(', ') || 'none'}`);
  console.log(`  api: ${api.length ? api.join(' | ') : 'no calls'}`);
  console.log(`  text: ${text}`);
  console.log(`  shot: ${file}`);
  for (const problem of problems) console.log(`  PROBLEM ${problem}`);
  if (problems.length > 0 || document?.status() !== 200) failed = true;
  await page.close();
}
await browser.close();
process.exit(failed ? 1 : 0);
