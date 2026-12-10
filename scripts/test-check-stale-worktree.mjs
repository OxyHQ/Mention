#!/usr/bin/env bun
/**
 * Fixture tests for scripts/check-stale-worktree.mjs. Run: bun scripts/test-check-stale-worktree.mjs
 */

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  checkStaleWorktree,
  parseBlame,
  parseHunks,
  revertsCommit,
} from './check-stale-worktree.mjs';

assert.deepEqual(parseHunks('@@ -3,2 +3 @@\n-a\n-b\n+c\n@@ -9 +8,0 @@\n-d\n'), [
  { oldStart: 3, oldCount: 2, added: ['c'] },
  { oldStart: 9, oldCount: 1, added: [] },
]);
const SHA = 'a'.repeat(40);
assert.equal(parseBlame(`${SHA} 1 2 1\nauthor x\n\tline\n`)[2], SHA);
assert.equal(revertsCommit({ added: ['old'] }, ['old', 'other']), true);
assert.equal(revertsCommit({ added: ['old', 'brand new'] }, ['old']), false);
assert.equal(revertsCommit({ added: [''] }, []), true);
// Lines dropped here and kept elsewhere in the file were moved, not reverted.
assert.equal(revertsCommit({ added: [], removed: ['x'] }, [], new Set(['x'])), false);
assert.equal(revertsCommit({ added: [], removed: ['x'] }, [], new Set(['y'])), true);

// A repository whose branch moves on while the working tree keeps an old copy of a file.
const repo = mkdtempSync(join(tmpdir(), 'stale-worktree-'));
const run = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' });
const write = (file, lines) => writeFileSync(join(repo, file), `${lines.join('\n')}\n`);
try {
  run('init', '-q', '-b', 'bloom');
  run('config', 'user.email', 'test@example.com');
  run('config', 'user.name', 'test');
  const v1 = ['a { font: var(--font-sans); }', 'b { color: red; }', 'c { gap: 4px; }'];
  write('nodes.css', v1);
  write('other.css', ['x { gap: 1px; }']);
  run('add', '.');
  run('commit', '-q', '-m', 'one');
  write('nodes.css', [
    'a { font: var(--bloom-font-sans); }',
    'b { color: red; }',
    'c { gap: 4px; }',
    '.acc { display: flex; }',
  ]);
  run('commit', '-q', '-am', 'fonts and accordion');
  run('update-ref', 'refs/remotes/origin/bloom', 'HEAD');

  // Fresh: nothing to report.
  let report = checkStaleWorktree(repo, { upstream: 'origin/bloom' });
  assert.deepEqual(report.files, []);
  assert.equal(report.behind, 0);

  // Genuine work only: new lines and a changed line with new text.
  write('other.css', ['x { gap: 2px; }', 'y { gap: 3px; }']);
  report = checkStaleWorktree(repo, { upstream: 'origin/bloom' });
  assert.deepEqual(report.files, []);

  // A line dropped on its own (a constant out of use) is an edit.
  write('nodes.css', [
    'a { font: var(--bloom-font-sans); }',
    'b { color: red; }',
    'c { gap: 4px; }',
  ]);
  report = checkStaleWorktree(repo, { upstream: 'origin/bloom' });
  assert.deepEqual(report.files, []);

  // The old copy put back, plus one genuine line: the two reverts are reported, the new line is not.
  write('nodes.css', [v1[0], v1[1], 'd { gap: 8px; }', v1[2]]);
  report = checkStaleWorktree(repo, { upstream: 'origin/bloom' });
  assert.equal(report.files.length, 1);
  assert.equal(report.files[0].file, 'nodes.css');
  assert.deepEqual(
    report.files[0].hunks.map((h) => h.line),
    [1, 4],
  );

  // A new file the branch does not have is never stale, a route's brackets in its path included
  // (`git show ref:app/[u]/x` prints nothing and succeeds there).
  mkdirSync(join(repo, 'app', '[u]'), { recursive: true });
  write('app/[u]/x.bloom', ['struct X {}']);
  report = checkStaleWorktree(repo, { upstream: 'origin/bloom' });
  assert.deepEqual(report.untracked, []);
  rmSync(join(repo, 'app'), { recursive: true, force: true });

  // An untracked copy of a file the branch has, with other contents.
  run('rm', '-q', '--cached', 'other.css');
  report = checkStaleWorktree(repo, { upstream: 'origin/bloom' });
  assert.deepEqual(report.untracked, ['other.css']);
  run('reset', '-q');

  // A HEAD behind the branch.
  run('checkout', '-q', '-f', 'HEAD~1');
  report = checkStaleWorktree(repo, { upstream: 'origin/bloom' });
  assert.equal(report.behind, 1);
} finally {
  rmSync(repo, { recursive: true, force: true });
}

console.log('check-stale-worktree: all fixtures pass');
