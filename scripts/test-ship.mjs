// node --test scripts/test-ship.mjs: scripts/ship.sh runs under any locale. It crashed with `upstream…: unbound variable` when it had to rebase:
// under a locale that is not UTF-8 bash reads the bytes of `…` after a bare `$upstream` as part of the name. Every shell script of the repository
// braces a variable that text follows, and ship.sh takes a UTF-8 locale itself.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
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

test('ship.sh takes a UTF-8 locale and parses under a Latin-1 one', () => {
  const ship = join(root, 'scripts/ship.sh');
  assert.match(readFileSync(ship, 'utf8'), /export LC_ALL="\$utf8"/);
  const parsed = spawnSync('bash', ['-n', ship], {
    env: { ...process.env, LC_ALL: 'en_US.ISO8859-1' },
  });
  assert.equal(parsed.status, 0, String(parsed.stderr));
  const help = spawnSync('bash', [ship, '--help'], {
    env: { ...process.env, LC_ALL: 'en_US.ISO8859-1' },
    encoding: 'utf8',
  });
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /merge queue/);
});

test("ship.sh names no repository: it is one file for every repository that ships this way (the remote's owner/name)", () => {
  const code = readFileSync(join(root, 'scripts/ship.sh'), 'utf8')
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('#'));
  assert.deepEqual(
    code.filter((line) => /OxyHQ\//.test(line)),
    [],
  );
  const derive = spawnSync(
    'bash',
    [
      '-c',
      `sed -n '/^origin_repo=/p' "${join(root, 'scripts/ship.sh')}" | sed 's/^origin_repo=//' > /dev/null; for url in https://github.com/OxyHQ/Mention.git git@github.com:OxyHQ/Allo.git; do origin_url="$url"; eval "$(sed -n '/^origin_repo=/p' "${join(root, 'scripts/ship.sh')}")"; echo "$origin_repo"; done`,
    ],
    { encoding: 'utf8' },
  );
  assert.equal(derive.stdout, 'OxyHQ/Mention\nOxyHQ/Allo\n', derive.stderr);
});
