import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

/**
 * A profile URL spells its `@` literally. Two ways to lose that, both invisible
 * until a crawler follows the link: `encodeURIComponent` on a handle put into a
 * path (`/@user%40server`), and expo-router's object form
 * (`{ pathname: '/[username]', params }`), which encodes its params. Either makes
 * a second URL for a page the server only redirects (`canonicalRequestUrl`).
 * `handlePathSegment` writes a handle into a path; a string href is passed as is.
 */
const ROOT = join(__dirname, '../..');
const SKIP = new Set(['node_modules', '__tests__', 'dist', '.expo', 'coverage', 'android', 'ios']);

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((entry) => {
    if (SKIP.has(entry)) return [];
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(tsx?|bloom)$/.test(entry) && !/\.test\./.test(entry) ? [path] : [];
  });
}

const FORBIDDEN: [string, RegExp][] = [
  ['a handle encoded into a profile path', /['"`]\/@\$\{\s*encodeURIComponent\(/],
  ['a handle encoded into a channel path', /\/c\/\$\{\s*encodeURIComponent\(/],
  [
    'an encoded handle handed to a profile route builder',
    /profile(?:Base|Sub)Path\([^)]*encodeURIComponent\(/,
  ],
  ['the object form of a profile route', /pathname:\s*['"`]\/(?:\(app\)\/)?\[username\]/],
];

describe('profile hrefs in the app source', () => {
  it.each(FORBIDDEN)('never has %s', (_label, pattern) => {
    const offenders = sources(ROOT).filter((file) => pattern.test(readFileSync(file, 'utf8')));
    expect(offenders.map((file) => file.slice(ROOT.length))).toEqual([]);
  });
});
