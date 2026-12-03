import { existsSync, readdirSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * A `.bloom` platform fork has no base `.ts`/`.tsx` beside it.
 *
 * Metro tries every platform variant of one sourceExt before the next, and `bloom` is the
 * last sourceExt. So for `@/components/X` it finds a base `X.tsx` before `X.native.bloom`
 * or `X.web.bloom`, and every platform draws whatever that base re-exports. This
 * happened: `NotificationsList.tsx` re-exported the web list, so the native app drew the
 * web list too. tsc's view of a fork is a `.d.ts`, which Metro and Jest do not read as
 * a source file.
 */

const FRONTEND = resolve(__dirname, '..', '..');
const ROOTS = ['app', 'components', 'context', 'hooks', 'lib', 'utils', 'stores', 'services'];
const FORK = /^(.+)\.(native|ios|android|web)\.bloom$/;

function forks(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === '__tests__') continue;
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...forks(full));
    else {
      const match = FORK.exec(entry);
      if (match) out.push(join(dir, match[1]));
    }
  }
  return out;
}

const bases = [
  ...new Set(
    ROOTS.filter((root) => existsSync(join(FRONTEND, root))).flatMap((root) =>
      forks(join(FRONTEND, root)),
    ),
  ),
];

describe('.bloom platform forks', () => {
  it('found the forks it guards (no vacuous pass)', () => {
    expect(bases.map((base) => base.replace(`${FRONTEND}/`, ''))).toContain(
      'components/NotificationsList',
    );
  });

  it('have no base source file that Metro would resolve first', () => {
    const shadowing = bases
      .flatMap((base) => ['.ts', '.tsx', '.js', '.jsx'].map((ext) => base + ext))
      .filter((file) => existsSync(file))
      .map((file) => file.replace(`${FRONTEND}/`, ''));
    expect(shadowing).toEqual([]);
  });
});
