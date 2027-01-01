import { readdir } from 'node:fs/promises';
import { join } from 'node:path';

const SKIP_DIRS = new Set([
  'node_modules',
  'build',
  'dist',
  'public',
  'assets',
  'locales',
  'ios',
  'android',
  '__tests__',
  '__mocks__',
  '__perf__',
  '__fixtures__',
  'test-support',
  'scripts',
  'worker',
]);

/** Ship targets shared by the navigation and session checks. */
export async function frontendFiles(dir) {
  const found = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.'))
        found.push(...(await frontendFiles(full)));
    } else if (/\.[jt]sx?$/.test(entry.name) && !/\.(?:test|spec|d)\.[jt]sx?$/.test(entry.name)) {
      found.push(full);
    }
  }
  return found;
}
