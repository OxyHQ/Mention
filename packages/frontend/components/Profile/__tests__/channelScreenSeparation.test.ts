import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';

const FRONTEND = join(__dirname, '..', '..', '..');

// Production source only. Tests are excluded because a check that names the
// identifier it forbids would otherwise match itself — and because a test is
// allowed to talk about code that no longer exists.
const SKIPPED_DIRS = new Set(['node_modules', '.expo', 'dist', '__tests__', '__mocks__']);

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (SKIPPED_DIRS.has(entry)) continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

const SOURCE_FILES = walk(join(FRONTEND, 'components')).concat(
  walk(join(FRONTEND, 'app')),
  walk(join(FRONTEND, 'hooks')),
);

function read(...segments: string[]): string {
  return readFileSync(join(FRONTEND, ...segments), 'utf8');
}

/**
 * Source with comments removed.
 *
 * A grep for a removed identifier has to distinguish USING it from RECORDING
 * that it is gone — the docstrings that explain why `minimalistMode` was
 * deleted name it, and a check that cannot tell those apart either fires on
 * every honest explanation or forces the explanations out of the code.
 */
function code(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
}

describe('a single profile route for individuals and publications', () => {
  const menu = code(read('components', 'Profile', 'ProfileMoreMenu.tsx'));
  const view = code(read('components', 'Profile', 'hooks', 'usePersonProfileView.tsx'));
  const sources = SOURCE_FILES.map((file) => ({
    path: file.slice(FRONTEND.length + 1),
    body: code(readFileSync(file, 'utf8')),
  }));

  it('covers both screens and their shared profile UI', () => {
    expect(SOURCE_FILES.length).toBeGreaterThan(300);
    for (const screen of ['ProfileScreen.tsx', 'ProfileScreen.web.tsx']) {
      expect(code(read('components', screen))).toMatch(
        /useProfileAccount\(|usePersonProfileView\(/,
      );
    }
    expect(view).toContain('profileLayoutOf(');
    expect(view).toContain('profileBasePath(handle)');
  });

  it('never fetches or presents the poke action for a channel, even with standard layout', () => {
    const importers = sources
      .filter(({ body }) =>
        /from '\.\/hooks\/usePoke'|from '@\/components\/Profile\/hooks\/usePoke'/.test(body),
      )
      .map(({ path }) => path);
    expect(importers).toEqual([join('components', 'Profile', 'ProfileMoreMenu.tsx')]);
    expect(menu).toContain("profileData?.kind !== 'channel'");
    expect(menu).toContain('usePoke(profileData?.id, !canPoke)');
    expect(menu).toContain('{canPoke && (');
  });

  it('keeps the layout independent of the URL and removes operator routes', () => {
    const offenders = sources
      .filter(
        ({ path, body }) =>
          /^app\/\(app\)\/(?:c\/|channels\.tsx$)/.test(path) ||
          /\b(?:minimalistMode|ChannelScreen|ChannelHeader|operatesThisChannel)\b/.test(body) ||
          /['"` ]\/(?:c\/|channels['"`])/.test(body),
      )
      .map(({ path }) => path);
    expect(offenders).toEqual([]);
  });

  it('uses one account info page, with explicit links in the metadata and stats', () => {
    expect(view).toContain('aboutHref={`/@${handle}/about`}');
    expect(read('app', '(app)', '[username]', 'about.tsx')).toContain('<LazyAccountInfoScreen');
    for (const row of ['ProfileMeta.tsx', 'ProfileStats.tsx']) {
      expect(code(read('components', 'Profile', row))).not.toMatch(/`\/(?:@|c\/)\$\{/);
    }
  });
});
