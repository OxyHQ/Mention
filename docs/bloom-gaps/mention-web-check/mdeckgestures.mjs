// Every gesture of the Deck, in Mention (not in Bloom's harness): reorder (drag and menu), resize (drag and keys), close, add, navigate and go back inside a
// panel (the page's address stays), split beside and below, persistence across a reload, and 1, 2, 4 and 6 panels. bun mdeckgestures.mjs [base]
import { createRequire } from 'node:module';
import { globSync, mkdirSync } from 'node:fs';
const require = createRequire('/Users/nate/Developer/OxyHQ/Gemies/package.json');
const { chromium } = require('playwright-core');
const exe = globSync('/Users/nate/.cache/puppeteer/chrome-headless-shell/*/chrome-headless-shell-mac-arm64/chrome-headless-shell')[0];
const base = process.argv[2] ?? 'http://localhost:4320';
const shots = '/Users/nate/Developer/OxyHQ/.android-build/mention-web-shots/gestures'; mkdirSync(shots, { recursive: true });
const b = await chromium.launch({ executablePath: exe });
let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok ? '' : '  ' + detail}`); ok ? pass++ : fail++; };
const open = async (ctx, w = 1920, h = 1000) => {
  const page = await ctx.newPage(); await page.setViewportSize({ width: w, height: h });
  page.errs = []; page.on('pageerror', (e) => page.errs.push(e.message.slice(0, 100)));
  await page.goto(base + '/'); await page.waitForTimeout(3500);
  await page.getByLabel('Deck mode').click(); await page.waitForTimeout(2500);
  return page;
};
const titles = (page) => page.evaluate(() => [...document.querySelectorAll('.bl-deck-panel')].map((p) => p.getAttribute('aria-label')));
const widths = (page) => page.evaluate(() => [...document.querySelectorAll('.bl-deck-panel')].map((p) => Math.round(p.getBoundingClientRect().width)));
const drag = async (page, from, to) => { await page.mouse.move(from[0], from[1]); await page.mouse.down(); for (let i = 1; i <= 16; i++) await page.mouse.move(from[0] + ((to[0] - from[0]) * i) / 16, from[1] + ((to[1] - from[1]) * i) / 16); await page.mouse.up(); await page.waitForTimeout(900); };
const menu = async (page, panel, item) => { await page.locator('.bl-deck-panel').nth(panel).getByLabel('Panel settings').first().click({ force: true }); await page.waitForTimeout(500); await page.getByText(item, { exact: true }).first().click(); await page.waitForTimeout(1000); };
const centre = (page, sel, n = 0) => page.evaluate(([s, i]) => { const r = document.querySelectorAll(s)[i].getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }, [sel, n]);

const ctx = await b.newContext();
let page = await open(ctx);
check('start: Home, Explore, Trending', JSON.stringify(await titles(page)) === '["Home","Explore","Trending"]', JSON.stringify(await titles(page)));

// reorder by dragging the grip of Trending onto Explore
const g = await centre(page, '.bl-deck-handle', 1), e0 = await centre(page, '.bl-deck-handle', 0);
const ex = await page.evaluate(() => { const r = document.querySelectorAll('.bl-deck-panel')[1].getBoundingClientRect(); return [r.x + r.width / 2, r.y + 300]; });
await drag(page, g, ex);
check('reorder: drag the grip of Trending before Explore', JSON.stringify(await titles(page)) === '["Home","Trending","Explore"]', JSON.stringify(await titles(page)));
// reorder by the menu
await menu(page, 2, 'Move to the start');
check('reorder: "Move to the start" puts the panel first', (await titles(page))[0] === 'Trending', JSON.stringify(await titles(page)));
await menu(page, 0, 'Move to the end');
check('reorder: "Move to the end" puts it last', (await titles(page)).at(-1) === 'Trending', JSON.stringify(await titles(page)));

// resize: drag the divider after the second panel, and the keys
const w0 = await widths(page); const sep = await centre(page, '.bl-deck-separator', 1);
await drag(page, sep, [sep[0] - 80, sep[1]]);
const w1 = await widths(page);
check('resize: dragging the divider 80 px narrows the panel by about 80', Math.abs(w0[1] - w1[1] - 80) <= 10, `${w0[1]} -> ${w1[1]}`);
await page.locator('.bl-deck-separator').nth(1).focus(); await page.keyboard.press('ArrowRight'); await page.waitForTimeout(500);
const w2 = await widths(page);
check('resize: ArrowRight widens it by 16', Math.abs(w2[1] - w1[1] - 16) <= 3, `${w1[1]} -> ${w2[1]}`);
await page.screenshot({ path: `${shots}/resized.png` });

// persistence
const order = await titles(page), wid = await widths(page);
await page.reload(); await page.waitForTimeout(3500); await page.getByLabel('Deck mode').click(); await page.waitForTimeout(2500);
check('persistence: the order after a reload', JSON.stringify(await titles(page)) === JSON.stringify(order), `${JSON.stringify(order)} vs ${JSON.stringify(await titles(page))}`);
check('persistence: the widths after a reload', JSON.stringify(await widths(page)) === JSON.stringify(wid), `${JSON.stringify(wid)} vs ${JSON.stringify(await widths(page))}`);

// split beside and below
await menu(page, 1, 'Split beside');
check('split: "Split beside" gives the panel two parts', (await page.locator('.bl-deck-panel').nth(1).locator('.bl-deck-part').count()) === 2, String(await page.locator('.bl-deck-panel').nth(1).locator('.bl-deck-part').count()));
await page.screenshot({ path: `${shots}/split.png` });
await menu(page, 2, 'Split below');
check('split: "Split below" gives the panel two parts', (await page.locator('.bl-deck-panel').nth(2).locator('.bl-deck-part').count()) === 2, String(await page.locator('.bl-deck-panel').nth(2).locator('.bl-deck-part').count()));

// close, add, and 1, 2, 4, 6 panels
const count = () => page.locator('.bl-deck-panel').count();
for (const target of [1, 2, 4, 6]) {
  let guard = 0;
  while ((await count()) > target && guard++ < 10) await menu(page, (await count()) - 1, 'Close panel');
  while ((await count()) < target && guard++ < 20) { const add = page.locator('.bl-deck-add'); await add.getByRole('button', { name: ['Explore', 'Trending', 'Saved', 'Following'][guard % 4] }).first().click({ force: true }); await page.waitForTimeout(1000); }
  check(`${target} panel(s)`, (await count()) === target, String(await count()));
}
page = await open(await b.newContext());
// navigate inside a panel and back; the address stays the main panel's
const path0 = new URL(page.url()).pathname;
await page.locator('.bl-deck-panel[aria-label="Explore"]').first().getByRole('button', { name: 'Search' }).first().click({ force: true }); await page.waitForTimeout(1500);
const searched = await page.evaluate(() => document.querySelector('.bl-deck-panel[aria-label="Explore"]').innerText.slice(0, 80).replace(/\n/g, ' | '));
check('panel history: Search opens inside the panel', /Search/i.test(searched), searched);
check('panel history: the page address stays', new URL(page.url()).pathname === path0, new URL(page.url()).pathname);
await page.locator('.bl-deck-panel[aria-label="Explore"]').first().getByRole('button', { name: 'Back' }).first().click({ force: true }); await page.waitForTimeout(1200);
const back = await page.evaluate(() => document.querySelector('.bl-deck-panel[aria-label="Explore"]').innerText.slice(0, 60).replace(/\n/g, ' | '));
check('panel history: Back returns the panel to its page', !/^Search/i.test(back) && back.length > 0, back);

check('no page errors', page.errs.length === 0, page.errs[0]);
await page.screenshot({ path: `${shots}/six.png` });
await b.close();
console.log(`${pass} pass, ${fail} fail`); process.exit(fail ? 1 : 0);
