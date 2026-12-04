import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * No `.bloom` file compiles to a call of a member only Swift's types have.
 *
 * The language lowers `x.rounded()` to `Math.round(x)` and `x.formatted(fractionDigits: 2)` to
 * `toFixed`, but only where the checker knows `x` is a number. On bloomc 1.18.0 an untyped
 * closure parameter of a TS-typed modifier (`Slider(…).onCommit { value in … }`,
 * `.valueFormat { v in … }`) passes the call through verbatim. The draw then throws
 * `v.rounded is not a function`: the feed and For you settings pages did, on the mc2b smoke
 * screen. The fix types the parameter (`{ v: Float in … }`). This walks every app `.bloom`
 * through the app's own Jest transform, for native and for web, and reads the JS for those
 * members.
 */

const FRONTEND = resolve(__dirname, '..', '..');
const SWIFT_ONLY =
  /\.(rounded|formatted|trimmed|hasPrefix|hasSuffix|lowercased|uppercased|replacingOccurrences|compactMap|allSatisfy|dropFirst|dropLast)\(/;

const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard'], {
  cwd: FRONTEND,
  encoding: 'utf8',
})
  .split('\n')
  // The manifests (`Package.bloom`, each module's `Module.bloom`) are not module sources.
  .filter(
    (file) =>
      file.endsWith('.bloom') &&
      !file.includes('node_modules') &&
      !/(^|\/)(Package|Module)\.bloom$/.test(file),
  );

function compiled(file: string, platform: string): string {
  const { createTransformer } = require('@oxy.so/bloom-language-compiler/jest');
  const transformer = createTransformer({
    upstream: require('jest-expo/jest-preset').transform['\\.[jt]sx?$'],
    allowTsImports: true,
    platform,
  });
  const path = join(FRONTEND, file);
  const out = transformer.process(readFileSync(path, 'utf8'), path, {
    config: { rootDir: FRONTEND, haste: { defaultPlatform: platform } },
    cacheFS: new Map(),
    transformerConfig: {},
  });
  return typeof out === 'string' ? out : out.code;
}

describe('.bloom files compile to no Swift-only member call', () => {
  it('walked the app (no vacuous pass)', () => {
    expect(files.length).toBeGreaterThan(80);
    expect(files).toContain('components/settings/pages/feed.bloom');
  });

  for (const platform of ['ios', 'web']) {
    it(`on ${platform}`, () => {
      const left: string[] = [];
      for (const file of files) {
        if (/(^|\/)Package\.bloom$/.test(file)) continue; // the package manifest, not a module
        for (const line of compiled(file, platform).split('\n')) {
          const match = SWIFT_ONLY.exec(line);
          if (match && !/^\s*(\/\/|\*)/.test(line)) left.push(`${file}: ${match[0]}`);
        }
      }
      expect(left).toEqual([]);
    }, 120_000);
  }
});
