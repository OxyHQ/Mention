// Side by side: the original (left, mention-original-shots) and the new (right, mention-web-shots) for each route and width.
import { createRequire } from 'node:module';
import { globSync, mkdirSync, readFileSync } from 'node:fs';
const require = createRequire('/Users/nate/Developer/OxyHQ/Gemies/package.json');
const { chromium } = require('playwright-core');
const exe = globSync(
  '/Users/nate/.cache/puppeteer/chrome-headless-shell/*/chrome-headless-shell-mac-arm64/chrome-headless-shell',
)[0];
const A = '/Users/nate/Developer/OxyHQ/.android-build';
const out = `${A}/mention-side`;
mkdirSync(out, { recursive: true });
const routes = [
  '/',
  '/explore',
  '/search/native',
  '/@nate',
  '/p/01a22f95-2cda-7c60-8649-791029735457',
  '/activity',
];
const name = (w, r) => `${w}${r.replace(/[^a-z0-9@]+/gi, '_')}.png`;
const b = await chromium.launch({ executablePath: exe });
for (const w of [1280, 1024, 390])
  for (const r of routes) {
    const f = name(w, r);
    const o = `data:image/png;base64,${readFileSync(`${A}/mention-original-shots/${f}`).toString('base64')}`;
    const n = `data:image/png;base64,${readFileSync(`${A}/mention-web-shots/${f}`).toString('base64')}`;
    const page = await b.newPage({
      viewport: { width: w * 2 + 30, height: (w < 600 ? 844 : 800) + 30 },
    });
    await page.setContent(
      `<body style="margin:0;background:#222;display:flex;gap:10px;padding:10px"><img src="${o}" style="width:${w}px"><img src="${n}" style="width:${w}px"></body>`,
    );
    await page.screenshot({ path: `${out}/${f}` });
    await page.close();
  }
await b.close();
console.log('side by side in', out);
