#!/usr/bin/env bun
/**
 * Fixture tests for scripts/pre-push.mjs. Run: bun scripts/test-pre-push.mjs
 */

import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildChecks, pushedRefs, reachesAndroid, runStep, verdict } from './pre-push.mjs';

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

// How a command ends decides the check: only exit code 0 passes. A tool killed by a signal, a hung one and a non-zero exit fail,
// whatever they printed (in Bloom's hook a rustfmt that hung and was killed once counted as passed).
const ended = (o) => ({
  status: 0,
  signal: null,
  timedOut: false,
  error: null,
  stdout: '',
  stderr: '',
  ...o,
});
assert.equal(verdict(ended({})).outcome, 'ok');
assert.equal(verdict(ended({ status: null, signal: 'SIGKILL' })).outcome, 'fail');
assert.equal(verdict(ended({ status: null, signal: 'SIGTERM', timedOut: true })).outcome, 'fail');
assert.match(
  verdict(ended({ timedOut: true }), { timeoutMs: 5 * 60_000 }).why,
  /timed out after 5 min/,
);
assert.equal(verdict(ended({ status: 1 })).outcome, 'fail');
assert.equal(verdict(ended({ status: 2, stderr: 'x: not found' })).outcome, 'fail');
assert.equal(verdict(ended({ status: 127, stderr: 'sh: 1: x: not found' })).outcome, 'fail');
assert.equal(verdict(ended({ status: null, error: { code: 'ENOENT' } })).outcome, 'skip');

// Real processes: a signal, a hang (stopped with what it started), a pass, a failure, a missing tool.
{
  const killed = await runStep('sh', ['-c', 'kill -KILL $$']);
  assert.equal(killed.signal, 'SIGKILL');
  assert.equal(verdict(killed).outcome, 'fail');
  const tmp = mkdtempSync(join(tmpdir(), 'pre-push-test-'));
  try {
    const pidFile = join(tmp, 'grandchild.pid');
    const started = Date.now();
    const hung = await runStep('sh', ['-c', `sleep 300 & echo $! > ${pidFile}; wait`], {
      timeoutMs: 300,
      graceMs: 200,
    });
    assert.ok(Date.now() - started < 10_000, 'a hung check is stopped at its time limit');
    assert.equal(hung.timedOut, true);
    assert.equal(verdict(hung).outcome, 'fail');
    const grandchild = Number(readFileSync(pidFile, 'utf8').trim());
    assert.ok(grandchild > 0);
    // Stopped means gone, or a zombie its parent never reaped (a container's PID 1 may not reap at once); give the kill
    // a moment to land.
    const stopped = () => {
      try {
        process.kill(grandchild, 0);
      } catch {
        return true;
      }
      try {
        return (
          readFileSync(`/proc/${grandchild}/stat`, 'utf8').split(') ')[1]?.startsWith('Z') ?? false
        );
      } catch {
        return true;
      }
    };
    for (let i = 0; i < 30 && !stopped(); i++) await new Promise((r) => setTimeout(r, 100));
    assert.ok(stopped(), 'what the hung check started is stopped too');
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  assert.equal(verdict(await runStep('sh', ['-c', 'echo fine'])).outcome, 'ok');
  assert.equal(verdict(await runStep('sh', ['-c', 'exit 3'])).outcome, 'fail');
  assert.equal(verdict(await runStep('no-such-tool-for-pre-push', [])).outcome, 'skip');
  console.log('pre-push: how a check ends (signal, timeout, exit code) fixtures passed');
}
