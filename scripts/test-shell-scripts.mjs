// node --test scripts/test-shell-scripts.mjs: every shell script of the repository runs under any locale. Under a locale that is not UTF-8,
// bash reads the bytes of `…` after a bare `$name` as part of the name (`upstream…: unbound variable` broke the ship script), so a variable
// that text follows is braced.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

const root = join(import.meta.dirname, '..');
const scripts = execFileSync('git', ['ls-files', '*.sh'], { cwd: root, encoding: 'utf8' })
  .split('\n')
  .filter(Boolean);

test('no shell script has a bare variable followed by non-ASCII text', () => {
  const bad = [];
  for (const file of scripts) {
    readFileSync(join(root, file), 'utf8')
      .split('\n')
      .forEach((line, i) => {
        if (/\$[A-Za-z_][A-Za-z0-9_]*[^\p{ASCII}]/u.test(line))
          bad.push(`${file}:${i + 1}: ${line.trim()}`);
      });
  }
  assert.deepEqual(bad, []);
});
