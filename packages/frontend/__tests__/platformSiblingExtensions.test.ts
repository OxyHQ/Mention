/**
 * A base module must not hide its platform files from Metro.
 *
 * Metro resolves `./X` extension by extension, in `resolver.sourceExts` order, and within one
 * extension tries `X.<platform>.<ext>`, then `X.native.<ext>`, then `X.<ext>`. So a base
 * `X.ts` is found before `X.web.tsx` or `X.native.tsx` is ever tried, and every platform gets
 * the base. On 12-02 a batch renamed three such bases from `.tsx` to `.ts` (`Feed`,
 * `FeedInterstitialSlot`, `ProfileHoverCard/index`): web then bundled the native files (every
 * feed interstitial in the first load, +12.9 KB, over the boot budget), and native would have
 * bundled `Feed.web`. A base whose extension comes before one of its platform files' extensions
 * is that mistake.
 */
import fs from 'node:fs';
import path from 'node:path';

/** `sourceExts` as `metro.config.js` resolves them (`@oxy.so/app-preset/metro`), in order. */
const SOURCE_EXTS = ['ts', 'tsx', 'mjs', 'js', 'jsx', 'json', 'cjs', 'bloom'];
const PLATFORMS = ['web', 'native', 'ios', 'android'];
const SKIPPED = new Set(['node_modules', 'dist', 'coverage', 'web-build', 'android', 'ios']);

const ROOT = path.join(__dirname, '..');

function shadowedPlatformFiles(dir: string, found: string[]): string[] {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const names = new Set(entries.filter((entry) => entry.isFile()).map((entry) => entry.name));
  for (const name of names) {
    const match = /^(.*)\.([a-z]+)$/.exec(name);
    if (!match) continue;
    const [, stem, ext] = match;
    const rank = SOURCE_EXTS.indexOf(ext);
    if (rank < 0 || name.endsWith('.d.ts') || stem.includes('.d.')) continue;
    if (PLATFORMS.some((platform) => stem.endsWith(`.${platform}`))) continue;
    for (const platform of PLATFORMS) {
      for (const later of SOURCE_EXTS.slice(rank + 1)) {
        const sibling = `${stem}.${platform}.${later}`;
        if (names.has(sibling)) {
          found.push(`${path.relative(ROOT, path.join(dir, name))} hides ${sibling}`);
        }
      }
    }
  }
  for (const entry of entries) {
    if (entry.isDirectory() && !entry.name.startsWith('.') && !SKIPPED.has(entry.name)) {
      shadowedPlatformFiles(path.join(dir, entry.name), found);
    }
  }
  return found;
}

describe('platform files', () => {
  it('no base module comes before its platform files in Metro’s extension order', () => {
    expect(shadowedPlatformFiles(ROOT, [])).toEqual([]);
  });

  it('catches a base `.ts` beside a `.web.tsx`', () => {
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'platform-siblings-'));
    try {
      fs.writeFileSync(path.join(dir, 'Slot.ts'), '');
      fs.writeFileSync(path.join(dir, 'Slot.web.tsx'), '');
      fs.writeFileSync(path.join(dir, 'Fine.tsx'), '');
      fs.writeFileSync(path.join(dir, 'Fine.native.tsx'), '');
      expect(shadowedPlatformFiles(dir, []).map((line) => line.split(' hides ')[1])).toEqual([
        'Slot.web.tsx',
      ]);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
