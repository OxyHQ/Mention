import { createRequire } from 'node:module';
import { globSync } from 'node:fs';
const require = createRequire('/Users/nate/Developer/OxyHQ/Gemies/package.json');
const { chromium } = require('playwright-core');
const exe = globSync(
  '/Users/nate/.cache/puppeteer/chrome-headless-shell/*/chrome-headless-shell-mac-arm64/chrome-headless-shell',
)[0];
const base = process.argv[2],
  out = process.argv[3];
const b = await chromium.launch({ executablePath: exe });
for (const [w, h] of [
  [1280, 800],
  [1920, 1080],
  [2560, 1300],
]) {
  const page = await b.newPage({ viewport: { width: w, height: h } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message.slice(0, 100)));
  await page.goto(base + '/');
  await page.waitForTimeout(3500);
  if (!base.includes('4325')) {
    await page.getByLabel('Deck mode').click();
    await page.waitForTimeout(2500);
  }
  const m = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('.bl-card-pinned, .bl-card-panel')]
      .filter((c) => c.getBoundingClientRect().width > 0)
      .map((c) => {
        const r = c.getBoundingClientRect();
        return [
          Math.round(r.x),
          Math.round(r.y),
          Math.round(r.width),
          Math.round(r.height),
          getComputedStyle(c).borderRadius,
        ];
      });
    return {
      cards: cards.slice(0, 6),
      doc: [document.documentElement.scrollWidth, document.documentElement.scrollHeight],
    };
  });
  console.log(w, JSON.stringify(m), errs[0] ?? '');
  await page.screenshot({ path: `${out}/${w}_deck.png` });
  await page.close();
}
await b.close();
