#!/usr/bin/env bun
/**
 * Fixture tests for scripts/pre-push.mjs. Run: bun scripts/test-pre-push.mjs
 */

import assert from 'node:assert/strict';
import { buildChecks, pushedRefs, reachesAndroid } from './pre-push.mjs';

const SHA = 'a'.repeat(40);
const OTHER = 'b'.repeat(40);
const ZERO = '0'.repeat(40);

assert.deepEqual(pushedRefs(`refs/heads/x ${SHA} refs/heads/x ${OTHER}\n`), [
  { localSha: SHA, remoteSha: OTHER },
]);
assert.deepEqual(pushedRefs(`refs/heads/new ${SHA} refs/heads/new ${ZERO}\n`), [
  { localSha: SHA, remoteSha: ZERO },
]);
// `git push origin HEAD` hands the hook `HEAD`, not `refs/heads/<name>`.
assert.deepEqual(pushedRefs(`HEAD ${SHA} refs/heads/x ${OTHER}\n`), [
  { localSha: SHA, remoteSha: OTHER },
]);
// A delete, a tag and an empty push are never checked.
assert.deepEqual(pushedRefs(`(delete) ${ZERO} refs/heads/gone ${OTHER}\n`), []);
assert.deepEqual(pushedRefs(`refs/heads/x ${ZERO} refs/heads/x ${OTHER}\n`), []);
assert.deepEqual(pushedRefs(`refs/tags/v1 ${SHA} refs/tags/v1 ${ZERO}\n`), []);
assert.deepEqual(pushedRefs(''), []);

const LANGUAGE_CHECKS = /gofmt|cargo|terraform|ruff/;
const names = (scripts, files) =>
  buildChecks(scripts, (f) => files.includes(f))
    .map((c) => c.name)
    .filter((n) => !LANGUAGE_CHECKS.test(n));
assert.deepEqual(names({}, []), ['Biome (changed files)']);
assert.deepEqual(names({ 'verify:fast': 'x' }, []), ['Biome (changed files)', 'verify:fast']);
assert.deepEqual(names({}, ['scripts/check-secret-scan.mjs']), [
  'Biome (changed files)',
  'Secret scan',
]);

// The Bloom app is checked against origin only where it exists, and only when the push touches it.
const BLOOM_APP = ['scripts/check-bloom-against-origin.sh', 'packages/frontend/bloom.json'];
assert.deepEqual(names({}, BLOOM_APP), [
  'Biome (changed files)',
  'Bloom app against its locked compiler and SDKs from origin',
]);
assert.deepEqual(names({}, BLOOM_APP.slice(0, 1)), ['Biome (changed files)']);
const bloomApp = buildChecks({}, (f) => BLOOM_APP.includes(f)).find((c) =>
  c.name.startsWith('Bloom app'),
);
assert.ok(bloomApp.when(['packages/frontend/components/Feed/Feed.bloom']));
assert.ok(!bloomApp.when(['packages/backend/src/index.ts']));
// Its Kotlin is compiled too (`--android`) when the push changes what the Android app is built from.
assert.deepEqual(bloomApp.command(['packages/frontend/components/Feed/Feed.bloom'])[1], [
  'scripts/check-bloom-against-origin.sh',
  '--hook',
  '--android',
]);
assert.deepEqual(bloomApp.command(['packages/frontend/components/Feed/Feed.web.bloom'])[1], [
  'scripts/check-bloom-against-origin.sh',
  '--hook',
]);
for (const input of [
  'packages/frontend/toolchain/package.json',
  'packages/frontend/toolchain/bun.lock',
]) {
  assert.ok(bloomApp.when([input]));
  assert.ok(bloomApp.command([input])[1].includes('--android'));
}
assert.ok(reachesAndroid('packages/frontend/bloom.json'));
assert.ok(reachesAndroid('packages/frontend/components/Watch/WatchPlayer.native.bloom'));
assert.ok(reachesAndroid('packages/shared-types/src/post.bloom'));
assert.ok(!reachesAndroid('packages/frontend/components/Feed/Feed.test.bloom'));
assert.ok(!reachesAndroid('deploy/web/worker.js'));
assert.ok(!reachesAndroid('packages/backend/src/index.ts'));

const biome = buildChecks({})[0];
assert.ok(biome.when(['a.ts']));
assert.ok(!biome.when(['README.md']));
const [, args] = biome.command(['a.ts', 'b.md', 'c.json', 'd.png']);
assert.deepEqual(args.slice(-2), ['a.ts', 'c.json']);

// Other languages wake only on their own files.
const lang = (files, has = []) =>
  buildChecks({}, (f) => has.includes(f))
    .filter((c) => c.when(files))
    .map((c) => c.name);
assert.deepEqual(lang(['main.go']), ['gofmt (changed files)']);
assert.deepEqual(lang(['crates/a/src/lib.rs']), ['cargo fmt']);
assert.deepEqual(lang(['terraform/main.tf']), ['terraform fmt']);
assert.deepEqual(lang(['a.py']), []);
assert.deepEqual(lang(['a.py'], ['ruff.toml']), ['ruff (changed files)']);
assert.deepEqual(lang(['README.md']), []);
const gofmt = buildChecks({}).find((c) => c.name.startsWith('gofmt'));
assert.equal(gofmt.failOnOutput, true);

console.log('pre-push: all fixture tests passed');
