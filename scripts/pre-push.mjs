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
 * It FAILS CLOSED only when a check fails. A missing tool, an unreachable base or
 * an unexpected error lets the push through with a warning.
 */

import { spawnSync } from 'node:child_process';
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
  // The Bloom app against the Bloom commit it pins (packages/frontend/bloom.pin), oxy's, Allo's and Clarity's origin/main and
  // Gemies' origin/bloom, as the web deploy builds it (deploy-web.yml), never against the shared checkouts beside this one or
  // node_modules. When
  // the push changes what the Android app is built from, its Kotlin is compiled too (`--android`,
  // where the Android toolchain is installed), as android-kotlin-bloom.yml does.
  if (hasFile('scripts/check-bloom-against-origin.sh') && hasFile('packages/frontend/bloom.json')) {
    checks.push({
      name: 'Bloom app against its Bloom pin and origin',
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

function main() {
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
    const result = run(cmd, cmdArgs);
    const seconds = ((Date.now() - started) / 1000).toFixed(1);
    if (result.error) {
      console.warn(`pre-push: ${check.name}: cannot run ${cmd} (${result.error.code}); skipped.`);
      continue;
    }
    if (result.status === 0 && check.failOnOutput && result.stdout.trim()) {
      failed.push(check.name);
      console.error(`  FAIL ${check.name} (${seconds}s): not formatted:\n${result.stdout.trim()}`);
    } else if (result.status === 0) {
      console.log(`  ok   ${check.name} (${seconds}s)`);
    } else if (
      /could not determine executable|not found|ENOENT/i.test(result.stderr) &&
      result.status !== 1
    ) {
      console.warn(`pre-push: ${check.name}: tool not installed here; skipped (run bun install).`);
    } else {
      failed.push(check.name);
      console.error(`  FAIL ${check.name} (${seconds}s)`);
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

if (import.meta.main) process.exit(main());
