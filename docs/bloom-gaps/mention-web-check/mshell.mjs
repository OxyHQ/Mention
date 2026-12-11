// Mention shell check: at 1280, 1024 and 390 the sidebar / main / context columns, the bottom bar only in compact, and the frame
// holding still while the document scrolls. bun mshell.mjs [base]
import { createRequire } from 'node:module';
import { globSync } from 'node:fs';
const require = createRequire('/Users/nate/Developer/OxyHQ/Gemies/package.json');
const { chromium } = require('playwright-core');
const exe = globSync(
  '/Users/nate/.cache/puppeteer/chrome-headless-shell/*/chrome-headless-shell-mac-arm64/chrome-headless-shell',
)[0];
const base = process.argv[2] ?? 'http://localhost:4320';
const shots = '/Users/nate/Developer/OxyHQ/.android-build/mention-web-shots';
const b = await chromium.launch({ executablePath: exe });
let failed = 0;
for (const width of [1280, 1024, 390]) {
  const page = await b.newPage({ viewport: { width, height: width < 600 ? 844 : 800 } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(e.message.slice(0, 100)));
  await page.goto(base + '/');
  await page.waitForTimeout(3500);
  const probe = () =>
    page.evaluate(() => {
      const rect = (text) => {
        const e = [...document.querySelectorAll('span,p')].find(
          (n) =>
            n.children.length === 0 &&
            n.textContent.trim() === text &&
            n.getBoundingClientRect().width > 0,
        );
        if (!e) return null;
        const r = e.getBoundingClientRect();
        return { x: Math.round(r.x), y: Math.round(r.y) };
      };
      const bar = [...document.querySelectorAll('[role=button][aria-label]')].filter((e) => {
        const r = e.getBoundingClientRect();
        return (
          r.width > 0 &&
          r.top > innerHeight - 100 &&
          ['Home', 'Clips', 'Activity', 'Profile'].includes(e.getAttribute('aria-label'))
        );
      }).length;
      return {
        sidebarHome: rect('Home'),
        rail: rect('Trending'),
        search: rect('Search Mention'),
        tabBarButtons:
          bar +
          ([...document.querySelectorAll('[role=button],button')].some((e) => {
            const r = e.getBoundingClientRect();
            return (
              r.width > 0 && r.top > innerHeight - 100 && /Continue with Oxy/.test(e.textContent)
            );
          })
            ? 100
            : 0),
        scrollY: Math.round(scrollY),
        docH: document.documentElement.scrollHeight,
      };
    });
  const a = await probe();
  await page.screenshot({ path: `${shots}/${width}_shell_top.png` });
  await page.mouse.wheel(0, 900);
  await page.waitForTimeout(800);
  const c = await probe();
  await page.screenshot({ path: `${shots}/${width}_shell_scrolled.png` });
  const wide = width >= 1024;
  const checks = [
    [
      wide ? !!a.sidebarHome && !!a.rail : !a.sidebarHome && !a.rail,
      wide ? 'sidebar + context on screen' : 'compact: no sidebar, no context',
    ],
    [
      wide ? a.tabBarButtons === 0 : a.tabBarButtons > 0,
      wide
        ? 'no bottom bar'
        : 'bottom bar (the tab bar, or signed out the sign-in banner in its place)',
    ],
    [
      !wide || (c.sidebarHome && c.sidebarHome.y === a.sidebarHome.y),
      'sidebar holds still while the page scrolls',
    ],
    [!wide || (c.rail && c.rail.y <= a.rail.y), 'context column sticky (or at its end)'],
    [errs.length === 0, `no page errors ${errs.join('; ')}`],
  ];
  for (const [ok, label] of checks) {
    if (!ok) failed++;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${width} ${label}`);
  }
  console.log(`     ${width} before ${JSON.stringify(a)} after-scroll ${JSON.stringify(c)}`);
  await page.close();
}
await b.close();
process.exit(failed ? 1 : 0);
