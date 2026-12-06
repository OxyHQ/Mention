// Every ported screen in the main card at 1280, 1024 and 390: no horizontal overflow, nothing outside the card, nothing under the
// toolbar at rest, and the content centred in the card. Fails on the first broken screen. bun mscreens.mjs [base]
import { createRequire } from 'node:module';
import { globSync } from 'node:fs';
const require = createRequire('/Users/nate/Developer/OxyHQ/Gemies/package.json');
const { chromium } = require('playwright-core');
const exe = globSync(
  '/Users/nate/.cache/puppeteer/chrome-headless-shell/*/chrome-headless-shell-mac-arm64/chrome-headless-shell',
)[0];
const base = process.argv[2] ?? 'http://localhost:4320';
const shots = '/Users/nate/Developer/OxyHQ/.android-build/mention-web-shots/screens';
import { mkdirSync } from 'node:fs';
mkdirSync(shots, { recursive: true });
const routes = [
  '/',
  '/explore',
  '/explore/who-to-follow',
  '/explore/trending',
  '/search',
  '/search/native',
  '/@nate',
  '/@nate/followers',
  '/p/01a22f95-2cda-7c60-8649-791029735457',
  '/activity',
  '/sign-in',
  '/saved',
  '/lists',
  '/channels',
  '/live-rooms',
  '/compose',
];
const b = await chromium.launch({ executablePath: exe });
let failed = 0;
for (const width of [1280, 1024, 390]) {
  for (const route of routes) {
    const page = await b.newPage({ viewport: { width, height: width < 600 ? 844 : 800 } });
    const errs = [];
    page.on('pageerror', (e) => errs.push(e.message.slice(0, 80)));
    await page.goto(base + route);
    // real data first (a handle, or the screen's own prompt), then a beat for the layout
    await page
      .waitForFunction(
        () =>
          /@\w+|Sign in|Continue with Oxy|Trending/.test(document.body.innerText) &&
          document.querySelector('.bl-card-pinned'),
        null,
        { timeout: 30000 },
      )
      .catch(() => {});
    await page.waitForTimeout(1200);
    const m = await page.evaluate(() => {
      const card = [...document.querySelectorAll('.bl-card-pinned')].find(
        (c) => c.getBoundingClientRect().width > 0,
      );
      if (!card) return { error: 'no card' };
      const cr = card.getBoundingClientRect();
      const tb = [...card.querySelectorAll('.bl-top-toolbar')].find(
        (t) => t.getBoundingClientRect().height > 0,
      );
      const tr = tb?.getBoundingClientRect();
      const inTb = (e) => tb && tb.contains(e);
      const vis = (e) => {
        const r = e.getBoundingClientRect();
        const s = getComputedStyle(e);
        return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none';
      };
      const all = [...card.querySelectorAll('*')].filter(
        (e) =>
          vis(e) &&
          !inTb(e) &&
          !e.closest('.bl-card-veil') &&
          !e.classList.contains('bl-card-veil'),
      );
      const leaves = all.filter(
        (e) => e.children.length === 0 && (e.textContent.trim() || e.tagName === 'IMG'),
      );
      const inScroller = (e) => {
        for (let a = e.parentElement; a && a !== card; a = a.parentElement) {
          const o = getComputedStyle(a).overflowX;
          if ((o === 'auto' || o === 'scroll') && a.clientWidth > 0) return true;
        }
        return false;
      };
      const outside = all
        .filter((e) => !inScroller(e))
        .filter((e) => {
          const r = e.getBoundingClientRect();
          return r.left < cr.left - 4 || r.right > cr.right + 4;
        })
        .slice(0, 3)
        .map((e) => `${e.tagName}.${String(e.className).slice(0, 24)}`);
      const overflowing = all
        .filter((e) => !inScroller(e))
        .filter((e) => {
          const s = getComputedStyle(e);
          return (
            e.scrollWidth > e.clientWidth + 8 &&
            !/auto|scroll/.test(s.overflowX) &&
            s.overflowX !== 'hidden' &&
            e.clientWidth > 0
          );
        })
        .slice(0, 3)
        .map(
          (e) =>
            `${e.tagName}.${String(e.className).slice(0, 24)} ${e.scrollWidth}>${e.clientWidth}`,
        );
      const firstTop = leaves.length
        ? Math.min(
            ...leaves
              .filter((e) => e.getBoundingClientRect().top >= 0)
              .map((e) => e.getBoundingClientRect().top),
          )
        : null;
      const widest = all.reduce(
        (a, e) =>
          e.getBoundingClientRect().width > (a?.getBoundingClientRect().width ?? 0) ? e : a,
        null,
      );
      const wr = widest?.getBoundingClientRect();
      return {
        card: [Math.round(cr.left), Math.round(cr.right)],
        tbBottom: tr ? Math.round(tr.bottom) : 0,
        firstTop: firstTop === null ? null : Math.round(firstTop),
        outside,
        overflowing,
        widest: wr ? [Math.round(wr.left), Math.round(wr.right)] : null,
        docOverflow: document.documentElement.scrollWidth > innerWidth + 1,
      };
    });
    const problems = [];
    if (m.error) problems.push(m.error);
    else {
      if (m.outside.length) problems.push(`outside the card: ${m.outside.join(', ')}`);
      if (m.overflowing.length) problems.push(`overflow: ${m.overflowing.join(', ')}`);
      if (m.docOverflow) problems.push('the page scrolls sideways');
      if (m.firstTop !== null && m.firstTop < m.tbBottom - 2)
        problems.push(`content (${m.firstTop}) under the toolbar (${m.tbBottom})`);
      if (m.widest) {
        const left = m.widest[0] - m.card[0],
          right = m.card[1] - m.widest[1];
        if (Math.abs(left - right) > 32)
          problems.push(`off centre: ${left}px left, ${right}px right of the widest content`);
      }
    }
    if (errs.length) problems.push(`page error ${errs[0]}`);
    if (problems.length) failed++;
    console.log(`${problems.length ? 'FAIL' : 'ok  '} ${width} ${route} ${problems.join(' | ')}`);
    await page.screenshot({ path: `${shots}/${width}${route.replace(/[^a-z0-9@]+/gi, '_')}.png` });
    await page.close();
  }
}
await b.close();
console.log(failed ? `${failed} broken` : 'all screens ok');
process.exit(failed ? 1 : 0);
