// Parity against the ORIGINAL Mention web (Expo export of the repo, :4325): key elements by their text, each position and size measured
// in both pages (no session), at 1280, 1024 and 390; fails over the tolerance (px). bun mparity.mjs [new=http://localhost:4320] [original=http://localhost:4325]
import { createRequire } from 'node:module';
import { globSync } from 'node:fs';
const require = createRequire('/Users/nate/Developer/OxyHQ/Gemies/package.json');
const { chromium } = require('playwright-core');
const exe = globSync(
  '/Users/nate/.cache/puppeteer/chrome-headless-shell/*/chrome-headless-shell-mac-arm64/chrome-headless-shell',
)[0];
const [fresh = 'http://localhost:4320', original = 'http://localhost:4325'] = process.argv.slice(2);
const TOL = Number(process.env.TOL ?? 16);
const anchors = {
  1280: {
    '/': [
      'Home',
      'Explore',
      'Settings',
      'New Post',
      'Create account',
      'Sign in',
      'For You',
      'Trending',
      'Who to follow',
      'Search Mention',
    ],
    '/explore': ['All', 'Trending'],
  },
  1024: { '/': ['Home', 'Settings', 'New Post', 'For You', 'Trending'] },
  390: { '/': ['For You', 'Continue with Oxy'] },
};
const b = await chromium.launch({ executablePath: exe });
const measure = async (base, width, route, texts) => {
  const page = await b.newPage({ viewport: { width, height: width < 600 ? 844 : 800 } });
  await page.goto(base + route);
  await page
    .waitForFunction(
      () => /@\w+/.test(document.body.innerText) && document.body.innerText.length > 200,
      null,
      { timeout: 30000 },
    )
    .catch(() => {});
  await page.waitForTimeout(800);
  const out = await page.evaluate((texts) => {
    const find = (t) => {
      const e = [...document.querySelectorAll('*')]
        .filter(
          (n) =>
            n.children.length === 0 &&
            (n.textContent.trim() === t ||
              n.getAttribute('placeholder') === t ||
              n.getAttribute('aria-label') === t),
        )
        .map((n) => ({ n, r: n.getBoundingClientRect() }))
        .filter((x) => x.r.width > 0 && x.r.height > 0)[0];
      return e
        ? {
            x: Math.round(e.r.x),
            y: Math.round(e.r.y),
            w: Math.round(e.r.width),
            h: Math.round(e.r.height),
          }
        : null;
    };
    return Object.fromEntries(texts.map((t) => [t, find(t)]));
  }, texts);
  await page.close();
  return out;
};
let failed = 0,
  total = 0,
  sum = 0;
for (const [w, routes] of Object.entries(anchors))
  for (const [route, texts] of Object.entries(routes)) {
    const [a, c] = [
      await measure(original, Number(w), route, texts),
      await measure(fresh, Number(w), route, texts),
    ];
    for (const t of texts) {
      const o = a[t],
        n = c[t];
      total++;
      if (!o) {
        console.log(`skip ${w} ${route} "${t}": not in the original`);
        total--;
        continue;
      }
      if (!n) {
        failed++;
        sum += 100;
        console.log(
          `FAIL ${w} ${route} "${t}": missing in the new page (original ${JSON.stringify(o)})`,
        );
        continue;
      }
      const d = { x: n.x - o.x, y: n.y - o.y, w: n.w - o.w, h: n.h - o.h };
      const bad =
        Math.max(Math.abs(d.x), Math.abs(d.y)) > TOL ||
        Math.abs(d.w) > TOL * 2 ||
        Math.abs(d.h) > TOL;
      sum += Math.min(100, (Math.abs(d.x) + Math.abs(d.y) + Math.abs(d.w) + Math.abs(d.h)) / 4);
      if (bad) failed++;
      console.log(
        `${bad ? 'FAIL' : 'ok  '} ${w} ${route} "${t}" dx=${d.x} dy=${d.y} dw=${d.w} dh=${d.h}`,
      );
    }
  }
await b.close();
console.log(
  `${failed}/${total} elements beyond ${TOL}px; mean deviation ${(sum / Math.max(1, total)).toFixed(1)}px`,
);
process.exit(failed ? 1 : 0);
