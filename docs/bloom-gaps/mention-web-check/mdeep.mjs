// Mention web smoke: each route loaded straight at 1280x800 and 390x844; console errors, failed requests, text drawn, toolbars counted; screenshots.
// bun mdeep.mjs [base-url]
import { createRequire } from 'node:module';
import { globSync } from 'node:fs';
const require = createRequire('/Users/nate/Developer/OxyHQ/Gemies/package.json');
const { chromium } = require('playwright-core');
const exe = globSync(
  '/Users/nate/.cache/puppeteer/chrome-headless-shell/*/chrome-headless-shell-mac-arm64/chrome-headless-shell',
)[0];
const origin = process.argv[2] ?? 'http://localhost:4320';
const shots = process.env.SHOTS ?? '/Users/nate/Developer/OxyHQ/.android-build/mention-web-shots';
const routes = process.argv[3]
  ? process.argv[3].split(',')
  : [
      '/',
      '/explore',
      '/explore/who-to-follow',
      '/search',
      '/search/native',
      '/@nate',
      '/@nate/followers',
      '/sign-in',
      '/p/abc',
      '/nowhere/at/all',
    ];
const b = await chromium.launch({ executablePath: exe });
for (const width of process.env.WIDTHS
  ? process.env.WIDTHS.split(',').map(Number)
  : [1280, 1024, 390]) {
  for (const route of routes) {
    const page = await b.newPage({ viewport: { width, height: width < 600 ? 844 : 800 } });
    const problems = [],
      api = [];
    page.on('pageerror', (e) => problems.push(`pageerror: ${e.message.slice(0, 140)}`));
    page.on(
      'console',
      (m) => m.type() === 'error' && problems.push(`console: ${m.text().slice(0, 140)}`),
    );
    page.on('response', (r) => {
      const u = new URL(r.url());
      if (u.pathname.startsWith('/__api/')) api.push(`${r.status()} ${u.pathname.slice(6, 40)}`);
    });
    await page.goto(origin + route);
    await page.waitForTimeout(3500);
    const info = await page.evaluate(() => {
      const root = document.getElementById('root');
      const bars = [
        ...document.querySelectorAll(
          '[class*="toolbar" i],[data-bloom-node*="oolbar"],[role="banner"]',
        ),
      ].length;
      return {
        children: root?.childElementCount ?? 0,
        text: (root?.innerText ?? '').trim().slice(0, 70).replace(/\n/g, ' | '),
        path: location.pathname + location.search,
        bars,
        h: document.documentElement.scrollHeight,
      };
    });
    if (!info.children || !info.text) problems.push('blank #root');
    const name = `${width}${route.replace(/[^a-z0-9@]+/gi, '_')}`;
    await page.screenshot({ path: `${shots}/${name}.png` });
    console.log(
      `${problems.length ? 'FAIL' : 'ok  '} ${width} ${route} -> ${info.path} "${info.text}" bars=${info.bars} api=[${api.slice(0, 3).join(', ')}] ${problems.join('; ')}`,
    );
    await page.close();
  }
}
await b.close();
