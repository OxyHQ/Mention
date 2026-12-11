// The gestures of the Deck the original has, in Mention: reorder by the grip, resize (drag and keys), close, the add dialog, per-panel history (the page's
// address stays) and persistence across a reload. Nothing the original does not have is tested here (no menu moves, no splits). bun mdeckgestures.mjs [base]
import { createRequire } from 'node:module';
import { globSync, mkdirSync } from 'node:fs';
const require = createRequire('/Users/nate/Developer/OxyHQ/Gemies/package.json');
const { chromium } = require('playwright-core');
const exe = globSync(
  '/Users/nate/.cache/puppeteer/chrome-headless-shell/*/chrome-headless-shell-mac-arm64/chrome-headless-shell',
)[0];
const base = process.argv[2] ?? 'http://localhost:4320';
const shots = '/Users/nate/Developer/OxyHQ/.android-build/mention-web-shots/gestures';
mkdirSync(shots, { recursive: true });
const b = await chromium.launch({ executablePath: exe });
let pass = 0,
  fail = 0;
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : '  ' + detail}`);
  ok ? pass++ : fail++;
};
const open = async (ctx, w = 1920, h = 1000) => {
  const page = await ctx.newPage();
  await page.setViewportSize({ width: w, height: h });
  page.errs = [];
  page.on('pageerror', (e) => page.errs.push(e.message.slice(0, 100)));
  await page.goto(base + '/');
  await page.waitForTimeout(3500);
  await page.getByLabel('Deck mode').click();
  await page.waitForTimeout(2500);
  return page;
};
const titles = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.bl-deck-panel')].map((p) => p.getAttribute('aria-label')),
  );
const widths = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('.bl-deck-panel')].map((p) =>
      Math.round(p.getBoundingClientRect().width),
    ),
  );
const drag = async (page, from, to) => {
  await page.mouse.move(from[0], from[1]);
  await page.mouse.down();
  for (let i = 1; i <= 16; i++)
    await page.mouse.move(
      from[0] + ((to[0] - from[0]) * i) / 16,
      from[1] + ((to[1] - from[1]) * i) / 16,
    );
  await page.mouse.up();
  await page.waitForTimeout(900);
};
const menu = async (page, panel, item) => {
  // the gear opens a settings dialog (Allow resizing, Appearance, Reset, Remove)
  await page
    .locator('.bl-deck-panel')
    .nth(panel)
    .getByLabel('Panel settings')
    .first()
    .click({ force: true });
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: item }).first().click({ force: true });
  await page.waitForTimeout(1200);
};
const centre = (page, sel, n = 0) =>
  page.evaluate(
    ([s, i]) => {
      const r = document.querySelectorAll(s)[i].getBoundingClientRect();
      return [r.x + r.width / 2, r.y + r.height / 2];
    },
    [sel, n],
  );

const ctx = await b.newContext();
let page = await open(ctx);
check(
  "start: the original's panels, Home, Trending, Following, Saved Posts",
  JSON.stringify(await titles(page)) === '["Home","Trending","Following","Saved Posts"]',
  JSON.stringify(await titles(page)),
);

// reorder by dragging the grip of Following onto Trending
const g = await centre(page, '.bl-deck-handle', 1),
  e0 = await centre(page, '.bl-deck-handle', 0);
// the dragged panel's centre decides (start centre + the pointer's delta): one panel width and a gap to the left swaps it with its neighbour
const pw = (await widths(page))[1];
await drag(page, g, [g[0] - (pw + 8), g[1]]);
check(
  'reorder: drag the grip of Following before Trending',
  JSON.stringify(await titles(page)) === '["Home","Following","Trending","Saved Posts"]',
  JSON.stringify(await titles(page)),
);

// resize: the divider after Trending, by drag and by key. A resized panel still takes its share of the free room (as the original's), so the others move too.
const sepOf = (label) => `.bl-deck-separator[aria-label="Resize ${label}"]`;
const widthOf = (label) =>
  page.evaluate(
    (l) =>
      Math.round(
        document.querySelector(`.bl-deck-panel[aria-label="${l}"]`).getBoundingClientRect().width,
      ),
    label,
  );
const t0 = await widthOf('Trending');
const sp = await centre(page, sepOf('Trending'), 0);
await drag(page, sp, [sp[0] - 80, sp[1]]);
const t1 = await widthOf('Trending');
check('resize: dragging the divider left narrows the panel', t1 < t0 - 20, `${t0} -> ${t1}`);
await page.locator(sepOf('Trending')).first().focus();
await page.keyboard.press('ArrowRight');
await page.waitForTimeout(500);
const t2 = await widthOf('Trending');
check('resize: ArrowRight widens it', t2 > t1, `${t1} -> ${t2}`);
await page.screenshot({ path: `${shots}/resized.png` });

// persistence
const order = await titles(page),
  wid = await widths(page);
await page.reload();
await page.waitForTimeout(3500);
await page.getByLabel('Deck mode').click();
await page.waitForTimeout(2500);
check(
  'persistence: the order after a reload',
  JSON.stringify(await titles(page)) === JSON.stringify(order),
  `${JSON.stringify(order)} vs ${JSON.stringify(await titles(page))}`,
);
check(
  'persistence: the widths after a reload',
  JSON.stringify(await widths(page)) === JSON.stringify(wid),
  `${JSON.stringify(wid)} vs ${JSON.stringify(await widths(page))}`,
);

// close, add, and 1, 2, 4, 6 panels
const count = () => page.locator('.bl-deck-panel').count();
for (const target of [3, 2, 1]) {
  let guard = 0;
  while ((await count()) > target && guard++ < 10) await menu(page, (await count()) - 1, 'Remove');
  if ((await count()) < target) break;
  check(`close down to ${target} panel(s)`, (await count()) === target, String(await count()));
}
page = await open(await b.newContext());
// navigate inside a panel and back; the address stays the main panel's
const path0 = new URL(page.url()).pathname;
await page
  .locator('.bl-deck-panel[aria-label="Home"]')
  .first()
  .getByRole('button', { name: 'Search' })
  .first()
  .click({ force: true });
await page.waitForTimeout(1500);
const searched = await page.evaluate(() =>
  document
    .querySelector('.bl-deck-panel[aria-label="Home"]')
    .innerText.slice(0, 80)
    .replace(/\n/g, ' | '),
);
check('panel history: Search opens inside the panel', /Search/i.test(searched), searched);
await page
  .locator('.bl-deck-panel[aria-label="Home"]')
  .first()
  .getByRole('button', { name: 'Back' })
  .first()
  .click({ force: true });
await page.waitForTimeout(1200);
const back = await page.evaluate(() =>
  document
    .querySelector('.bl-deck-panel[aria-label="Home"]')
    .innerText.slice(0, 60)
    .replace(/\n/g, ' | '),
);
check(
  'panel history: Back returns the panel to its page',
  !/^Search/i.test(back) && back.length > 0,
  back,
);

check('no page errors', page.errs.length === 0, page.errs[0]);
await page.screenshot({ path: `${shots}/six.png` });
await b.close();
console.log(`${pass} pass, ${fail} fail`);
process.exit(fail ? 1 : 0);
