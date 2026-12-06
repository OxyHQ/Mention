// Deck in Mention: the panels' boxes at several windows and the behaviours on the page. bun mdeck2.mjs <base> <outdir>
import { createRequire } from 'node:module';
import { globSync, mkdirSync } from 'node:fs';
const require = createRequire('/Users/nate/Developer/OxyHQ/Gemies/package.json');
const { chromium } = require('playwright-core');
const exe = globSync(
  '/Users/nate/.cache/puppeteer/chrome-headless-shell/*/chrome-headless-shell-mac-arm64/chrome-headless-shell',
)[0];
const [base, out] = process.argv.slice(2);
mkdirSync(out, { recursive: true });
const b = await chromium.launch({ executablePath: exe });
let bad = 0;
const check = (n, ok, d = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${n}${ok ? '' : '  ' + d}`);
  if (!ok) bad++;
};
const cards = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.bl-card-pinned, .bl-card-panel, [class*="bl-deck-panel"]')]
      .filter(
        (c) => c.getBoundingClientRect().width > 100 && c.getBoundingClientRect().height > 100,
      )
      .map((c) => {
        const r = c.getBoundingClientRect();
        return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)];
      }),
  );
for (const [w, h] of [
  [1280, 800],
  [1920, 1000],
  [2560, 1300],
  [1280, 500],
]) {
  const page = await b.newPage({ viewport: { width: w, height: h } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message.slice(0, 100)));
  await page.goto(base + '/');
  await page.waitForTimeout(3500);
  await page.getByLabel('Deck mode').click();
  await page.waitForTimeout(2500);
  const c = await cards(page);
  check(
    `${w}x${h}: ${c.length} panels, no page errors ${errs[0] ?? ''}`,
    c.length >= 3 && !errs.length,
    JSON.stringify(c),
  );
  check(
    `${w}x${h}: panels are innerHeight - 16 high (${c[0]?.[3]})`,
    c.length > 0 && c.every((p) => Math.abs(p[3] - (h - 16)) <= 2),
    JSON.stringify(c),
  );
  check(
    `${w}x${h}: the page does not scroll`,
    await page.evaluate(() => document.documentElement.scrollHeight <= innerHeight + 1),
  );
  await page.screenshot({ path: `${out}/${w}x${h}.png` });
  if (w === 1280 && h === 800) {
    // close, add and navigate inside a panel
    const before = (await cards(page)).length;
    await page
      .getByRole('button', { name: 'Trending' })
      .last()
      .click()
      .catch(() => {});
    await page.waitForTimeout(1500);
    check(
      'add a panel (a source button)',
      (await cards(page)).length === before + 1,
      `${before} -> ${(await cards(page)).length}`,
    );
    await page.screenshot({ path: `${out}/${w}x${h}-added.png` });
  }
  await page.close();
}
await b.close();
process.exit(bad ? 1 : 0);
