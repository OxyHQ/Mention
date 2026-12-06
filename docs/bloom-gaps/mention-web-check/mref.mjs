// Reference captures of production mention.org (React Native Web), signed out, at 1280x800 and 390x844.
import { createRequire } from 'node:module';
import { globSync } from 'node:fs';
const require = createRequire('/Users/nate/Developer/OxyHQ/Gemies/package.json');
const { chromium } = require('playwright-core');
const exe = globSync(
  '/Users/nate/.cache/puppeteer/chrome-headless-shell/*/chrome-headless-shell-mac-arm64/chrome-headless-shell',
)[0];
const out = '/Users/nate/Developer/OxyHQ/.android-build/mention-web-shots/ref';
const origin = process.argv[2] ?? 'https://mention.org';
const only = process.argv[3]?.split(',');
const all = {
  home: '/',
  explore: '/explore',
  'explore-people': '/explore/who-to-follow',
  search: '/search',
  'search-native': '/search/native',
  profile: '/@nate',
  followers: '/@nate/followers',
  post: '/p/',
  notifications: '/notifications',
  settings: '/settings',
  signin: '/sign-in',
};
const routes = Object.fromEntries(Object.entries(all).filter(([k]) => !only || only.includes(k)));
const b = await chromium.launch({ executablePath: exe });
for (const width of [1280, 390]) {
  for (const [name, route] of Object.entries(routes)) {
    const page = await b.newPage({ viewport: { width, height: width < 600 ? 844 : 800 } });
    await page.goto(origin + route, { waitUntil: 'networkidle', timeout: 45000 }).catch(() => {});
    await page.waitForTimeout(3000);
    await page.screenshot({ path: `${out}/${width}-${name}.png` });
    console.log(
      width,
      name,
      await page.evaluate(() => location.pathname),
      JSON.stringify((await page.evaluate(() => document.body.innerText)).slice(0, 80)),
    );
    await page.close();
  }
}
await b.close();
