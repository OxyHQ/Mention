// Census: every file the browser gate loads that seeds a synthetic signed-in
// session (the `oxy.auth.token.v1` storage key) must also call
// `guardSyntheticSession` (syntheticSession.ts), and the gate's teardown must
// close pages before it removes routes. Read from the parsed AST, so a comment
// that names either one neither satisfies nor trips the check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const here = dirname(fileURLToPath(import.meta.url));
const TOKEN_KEY = 'oxy.auth.token.v1';
const GUARD = 'guardSyntheticSession';

// Suites with their own configs that the CI gate never loads: they browse
// localhost builds (`MENTION_EXPERIENCE_ORIGIN`, default http://localhost:8107)
// and own every API response themselves. Named one by one, each must exist.
const OUTSIDE_THE_GATE = new Set(['experience/fixtures.mjs', 'kids/compose.spec.mjs']);

/** Every source file tracked under this package. */
function trackedSources() {
  return execFileSync('git', ['ls-files', '--', '.'], { cwd: here, encoding: 'utf8' })
    .split('\n')
    .filter((path) => /\.(ts|mts|mjs|js)$/.test(path) && !path.endsWith('.test.mjs'));
}

/** String literals and called function names in one file, comments excluded. */
function scan(path) {
  const source = ts.createSourceFile(
    path,
    readFileSync(join(here, path), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const strings = new Set();
  const calls = new Set();
  const visit = (node) => {
    if (ts.isStringLiteralLike(node)) strings.add(node.text);
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isIdentifier(callee)) calls.add(callee.text);
      else if (ts.isPropertyAccessExpression(callee)) calls.add(callee.name.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return { strings, calls };
}

test('every synthetic session the gate seeds is guarded', () => {
  const files = trackedSources();
  // Vacuity floor: the package has ~90 tracked sources (2026-11-30).
  assert.ok(files.length >= 60, `examined only ${files.length} files`);

  const seeders = files.filter((path) => scan(path).strings.has(TOKEN_KEY));
  // Known seeders, so a scan that stopped seeing the key cannot read as clean.
  for (const known of [
    'notificationFixture.ts',
    'draftFixture.ts',
    'fixtures/replySession.ts',
    'tests/account-add-flow.spec.ts',
    'tests/profile-media-picker.spec.ts',
  ]) {
    assert.ok(seeders.includes(known), `${known} no longer seeds ${TOKEN_KEY}`);
  }

  for (const path of OUTSIDE_THE_GATE) {
    assert.ok(existsSync(join(here, path)), `stale exception: ${path} is gone`);
  }
  const unguarded = seeders.filter(
    (path) => !OUTSIDE_THE_GATE.has(path) && !scan(path).calls.has(GUARD),
  );
  assert.deepEqual(
    unguarded,
    [],
    `seeds ${TOKEN_KEY} without calling ${GUARD}(context) from syntheticSession.ts`,
  );
});

test('the candidate fixture closes pages before it removes routes', () => {
  const { calls } = scan('fixtures.ts');
  assert.ok(calls.has('closePages'), 'fixtures.ts must call closePages(context)');
  // Order, read from the AST: the first closePages call precedes the first
  // unrouteAll call inside the candidate fixture's body.
  const source = ts.createSourceFile(
    'fixtures.ts',
    readFileSync(join(here, 'fixtures.ts'), 'utf8'),
    ts.ScriptTarget.Latest,
    true,
  );
  const positions = { closePages: [], unrouteAll: [] };
  const visit = (node) => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee)
        ? callee.text
        : ts.isPropertyAccessExpression(callee)
          ? callee.name.text
          : undefined;
      if (name && name in positions) positions[name].push(node.getStart(source));
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  assert.ok(positions.unrouteAll.length > 0, 'fixtures.ts no longer calls unrouteAll');
  assert.ok(
    positions.closePages[0] < positions.unrouteAll[0],
    'closePages(context) must run before the first unrouteAll',
  );
});
