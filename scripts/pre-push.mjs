#!/usr/bin/env bun
/**
 * The fast checks, on the developer's own machine, before a push leaves it. A push
 * that fails one never reaches GitHub, so it never becomes a pull request, takes
 * no CI slot and expels no merge-queue entry (docs/engineering/pre-push-verify.md).
 *
 * It is the FIRST filter, not the gate: CI still runs everything, because a hook
 * can be skipped and differs per machine. It runs only what costs seconds and
 * needs no network or database.
 *
 *   git push                         git runs it (core.hooksPath = .githooks)
 *   bun scripts/pre-push.mjs --all   by hand, against origin/<default branch>
 *   OXY_SKIP_PRE_PUSH=1 git push     skip it, once
 *
 * What it runs: Biome on the files the push changes, then the repo's own
 * `verify:fast` package script when it defines one (put the repo's fast guards
 * there), then the secret scan when the repo has `scripts/check-secret-scan.mjs`.
 *
 * It FAILS CLOSED when a check fails: a non-zero exit, an end by a signal, or a
 * run longer than the check's time limit (a hung tool is stopped, with everything
 * it started, and fails). A tool that cannot be started, an unreachable base or an
 * unexpected error lets the push through with a warning.
 */

import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';

const ZERO = /^0+$/;
const BIOME_FILES = /\.(m?[jt]sx?|jsonc?|css)$/;
const run = (cmd, args, opts = {}) =>
  spawnSync(cmd, args, {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...opts,
  });
const git = (...args) => run('git', args);

const MINUTE = 60_000;
/** How long a check may run before it fails. A check that needs longer names its own `timeoutMs`. */
export const DEFAULT_TIMEOUT_MS = 20 * MINUTE;
/** Between the SIGTERM a timed-out check's process group gets and the SIGKILL that follows. */
const KILL_GRACE_MS = 10_000;
/** The process groups of the checks running now, stopped with the hook (Ctrl-C) since they run in their own group. */
const running = new Set();

/**
 * Runs one check's command in its own process group, so a timeout stops it and everything it started, and resolves with how it
 * ended: `{ status, signal, timedOut, error, stdout, stderr }`. The same runner as Bloom's hook (OxyHQ/Bloom#2186).
 */
export function runStep(
  cmd,
  args,
  { timeoutMs = DEFAULT_TIMEOUT_MS, env = process.env, graceMs = KILL_GRACE_MS } = {},
) {
  return new Promise((done) => {
    const child = spawn(cmd, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true, env });
    const out = [];
    const err = [];
    child.stdout.on('data', (chunk) => out.push(chunk));
    child.stderr.on('data', (chunk) => err.push(chunk));
    const group = (signal) => {
      try {
        process.kill(-child.pid, signal);
      } catch {}
    };
    let timedOut = false;
    let killer;
    const timer = setTimeout(() => {
      timedOut = true;
      group('SIGTERM');
      killer = setTimeout(() => group('SIGKILL'), graceMs);
    }, timeoutMs);
    let error = null;
    child.on('error', (e) => {
      error = e;
    });
    if (child.pid) running.add(child.pid);
    child.on('close', (status, signal) => {
      clearTimeout(timer);
      clearTimeout(killer);
      if (timedOut) group('SIGKILL');
      running.delete(child.pid);
      done({
        status,
        signal,
        timedOut,
        error,
        stdout: Buffer.concat(out).toString('utf8'),
        stderr: Buffer.concat(err).toString('utf8'),
      });
    });
  });
}

/**
 * How a check's command counts: `ok`, `fail`, or `skip` (its tool could not be started). Only an exit code 0 passes: a
 * non-zero code, an end by a signal (a killed tool) and a timeout fail, whatever the output says.
 */
export function verdict(result, check = {}) {
  if (result.timedOut) {
    const minutes = Math.round((check.timeoutMs ?? DEFAULT_TIMEOUT_MS) / MINUTE);
    return { outcome: 'fail', why: `timed out after ${minutes} min and was stopped` };
  }
  if (result.signal) return { outcome: 'fail', why: `ended by ${result.signal}` };
  // The tool could not be started (not installed here): Node and Bun report it as an `error` with no real exit.
  if (result.error)
    return { outcome: 'skip', why: `cannot run (${result.error.code ?? result.error.message})` };
  if (result.status !== 0) {
    const hint = result.status === 127 ? ': a command was not found (run bun install?)' : '';
    return { outcome: 'fail', why: `exit code ${result.status}${hint}` };
  }
  if (check.failOnOutput && result.stdout.trim()) return { outcome: 'fail', why: 'not formatted' };
  return { outcome: 'ok' };
}

/** Stops the running checks when the hook itself is stopped: they run in their own process groups, which a Ctrl-C does not reach. */
function stopChecksWithTheHook() {
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
    process.on(signal, () => {
      for (const pid of running) {
        try {
          process.kill(-pid, 'SIGKILL');
        } catch {}
      }
      process.exit(1);
    });
  }
}

function packageScripts() {
  try {
    return JSON.parse(readFileSync('package.json', 'utf8')).scripts ?? {};
  } catch {
    return {};
  }
}

/**
 * Whether a changed file reaches the Android app's build: the app's sources (not a web-only
 * alternative, `X.web.bloom`, nor a test), its manifest, its assets and the shared wire types.
 */
export function reachesAndroid(file) {
  if (file.startsWith('packages/shared-types/')) return true;
  if (!file.startsWith('packages/frontend/')) return false;
  if (/\.(web|test)\.bloom$/.test(file)) return false;
  if (/\.mdx?$/.test(file)) return false;
  return true;
}

/** The checks, each with the changed files that make it relevant. */
export function buildChecks(scripts, hasFile = existsSync) {
  const checks = [
    {
      name: 'Biome (changed files)',
      when: (files) => files.some((f) => BIOME_FILES.test(f)),
      command: (files) => [
        'bunx',
        [
          '--no-install',
          'biome',
          'check',
          '--no-errors-on-unmatched',
          '--files-ignore-unknown=true',
          ...files.filter((f) => BIOME_FILES.test(f)),
        ],
      ],
    },
  ];
  if (scripts['verify:fast']) {
    checks.push({
      name: 'verify:fast',
      when: () => true,
      command: () => ['bun', ['run', 'verify:fast']],
    });
  }
  if (hasFile('scripts/check-secret-scan.mjs')) {
    checks.push({
      name: 'Secret scan',
      when: () => true,
      command: () => ['bun', ['scripts/check-secret-scan.mjs']],
    });
  }
  // Check the app against the same locked compiler package and SDK revisions as the build workflows.
  // A change to either toolchain file reaches Android too.
  if (hasFile('scripts/check-bloom-against-origin.sh') && hasFile('packages/frontend/bloom.json')) {
    checks.push({
      name: 'Bloom app against its locked compiler and SDKs from origin',
      // With --android it may first wait up to 45 minutes for the machine's one Android compile lock (ANDROID_CHECK_LOCK_WAIT).
      timeoutMs: 75 * MINUTE,
      when: (files) => files.some((f) => f.startsWith('packages/frontend/')),
      command: (files) => [
        'bash',
        [
          'scripts/check-bloom-against-origin.sh',
          '--hook',
          ...(files.some(reachesAndroid) ? ['--android'] : []),
        ],
      ],
    });
  }
  const only = (re) => (files) => files.filter((f) => re.test(f));
  // Other languages: each runs only when its files changed and its tool is installed.
  checks.push(
    {
      name: 'gofmt (changed files)',
      when: (files) => only(/\.go$/)(files).length > 0,
      command: (files) => ['gofmt', ['-l', ...only(/\.go$/)(files)]],
      failOnOutput: true,
    },
    {
      name: 'cargo fmt',
      when: (files) => only(/\.rs$/)(files).length > 0,
      command: () => ['cargo', ['fmt', '--all', '--check']],
    },
    {
      name: 'terraform fmt',
      when: (files) => only(/\.tf$/)(files).length > 0,
      command: () => ['terraform', ['fmt', '-check', '-recursive']],
    },
  );
  if (hasFile('ruff.toml') || hasFile('pyproject.toml')) {
    checks.push({
      name: 'ruff (changed files)',
      when: (files) => only(/\.py$/)(files).length > 0,
      command: (files) => ['ruff', ['check', ...only(/\.py$/)(files)]],
    });
  }
  return checks;
}

/** `[{ localSha, remoteSha }]` for the branches this push updates. */
export function pushedRefs(stdin) {
  const out = [];
  for (const line of stdin.split('\n')) {
    const [localRef, localSha, , remoteSha] = line.trim().split(/\s+/);
    // `git push origin HEAD` hands the hook `HEAD`, not `refs/heads/<name>`.
    const isBranch = localRef === 'HEAD' || localRef?.startsWith('refs/heads/');
    if (!isBranch || !localSha || ZERO.test(localSha)) continue;
    out.push({ localSha, remoteSha: remoteSha ?? '0' });
  }
  return out;
}

function baseFor({ localSha, remoteSha }) {
  if (remoteSha && !ZERO.test(remoteSha) && git('cat-file', '-e', remoteSha).status === 0) {
    return remoteSha;
  }
  const refs = ['origin/HEAD', 'origin/main', 'origin/master'];
  for (const ref of refs) {
    const mb = git('merge-base', localSha, ref);
    if (mb.status === 0 && mb.stdout.trim()) return mb.stdout.trim();
  }
  return null;
}

function changedFiles(base, head) {
  const r = git('diff', '--name-only', '--diff-filter=ACMR', base, head);
  return r.status === 0 ? r.stdout.split('\n').filter(Boolean) : null;
}

async function main() {
  const args = process.argv.slice(2);
  if (process.env.OXY_SKIP_PRE_PUSH === '1' || process.env.CI) return 0;

  const head = git('rev-parse', 'HEAD').stdout.trim();
  let refs;
  if (args.includes('--all')) {
    refs = [{ localSha: head, remoteSha: '0' }];
  } else {
    let stdin = '';
    try {
      stdin = readFileSync(0, 'utf8');
    } catch {}
    refs = pushedRefs(stdin);
  }
  if (refs.length === 0) return 0;

  const files = new Set();
  for (const ref of refs) {
    // The checks read the working tree, so they only speak for the commit that
    // is checked out. Pushing another branch from here is not checked.
    if (ref.localSha !== head) {
      console.warn('pre-push: not checking a branch that is not checked out.');
      continue;
    }
    const base = baseFor(ref);
    if (!base) {
      console.warn('pre-push: no base to compare with (fetch origin); skipping.');
      continue;
    }
    for (const f of changedFiles(base, ref.localSha) ?? []) files.add(f);
  }
  if (files.size === 0) return 0;

  const list = [...files];
  const failed = [];
  for (const check of buildChecks(packageScripts())) {
    if (!check.when(list)) continue;
    const [cmd, cmdArgs] = check.command(list);
    const started = Date.now();
    const result = await runStep(cmd, cmdArgs, { timeoutMs: check.timeoutMs });
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    const { outcome, why } = verdict(result, check);
    if (outcome === 'skip') {
      console.warn(`pre-push: ${check.name}: ${cmd} ${why}; skipped.`);
    } else if (outcome === 'ok') {
      console.log(`  ok   ${check.name} (${seconds}s)`);
    } else {
      failed.push(check.name);
      console.error(`  FAIL ${check.name} (${seconds}s): ${why}`);
      console.error(`${result.stdout}${result.stderr}`.trim().split('\n').slice(-25).join('\n'));
    }
  }

  if (failed.length > 0) {
    console.error(
      `\npre-push: ${failed.length} check(s) failed, nothing was pushed: ${failed.join(', ')}.\n` +
        'Fix them, or push anyway once with OXY_SKIP_PRE_PUSH=1 git push (CI runs them all again).',
    );
    return 1;
  }
  return 0;
}

if (import.meta.main) {
  stopChecksWithTheHook();
  process.exit(await main());
}
