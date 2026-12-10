#!/usr/bin/env node

/**
 * Refuses a working tree whose edits revert work already on the upstream branch.
 *
 * The shared checkout is where the dev binary (`bloom dev web` on the owner's dev servers) is
 * built from, and its edits are many agents' at once. An agent that commits "only its paths" and
 * pushes from a clean worktree leaves its OLD copy of other files behind in the shared tree; the
 * next build embeds that copy and silently undoes committed fixes (it happened: `nodes.css` lost
 * the Accordion rules, the text runs' `white-space: inherit`, the `--bloom-font-*` names and the
 * bar plate's `light-dark()`, and `emit/dom.rs` lost Deferred and preload, with nothing failing).
 *
 * For each file the working tree changes, every hunk of its diff against the upstream branch is
 * read against `git blame` of the upstream version: a hunk is stale when the upstream lines it
 * replaces were written by a recent upstream commit and what it puts back is that commit's
 * parent's text (the working copy predates the commit), or when it only drops a block of lines a
 * recent commit added (or fewer, when that commit is put back elsewhere in the file). A hunk of new text is never stale (so an old line and a new one in the same hunk
 * read as an edit, not a revert). An untracked file the upstream branch has with
 * other contents is reported too. It also reports a HEAD behind the upstream branch.
 *
 * Exit 1 when anything stale is found: run it before building the shared dev binary.
 *
 * Usage: node scripts/check-stale-worktree.mjs [--upstream <ref>] [--window <commits>] [repo]
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const git = (cwd, args, { allowFail = false } = {}) => {
  try {
    return execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      stdio: ['ignore', 'pipe', allowFail ? 'ignore' : 'inherit'],
    });
  } catch (error) {
    if (allowFail) return null;
    throw error;
  }
};

/** The hunks of a `git diff -U0` output: the old side's first line and count, and the new side's lines. */
export function parseHunks(diff) {
  const hunks = [];
  let current = null;
  for (const line of diff.split('\n')) {
    const head = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (head) {
      current = {
        oldStart: Number(head[1]),
        oldCount: head[2] === undefined ? 1 : Number(head[2]),
        added: [],
      };
      hunks.push(current);
    } else if (current && line.startsWith('+') && !line.startsWith('+++')) {
      current.added.push(line.slice(1));
    }
  }
  return hunks;
}

/** The commit of each line of `git blame --porcelain`, by line number (1-based). */
export function parseBlame(porcelain) {
  const byLine = [];
  for (const line of porcelain.split('\n')) {
    const m = /^([0-9a-f]{40}) \d+ (\d+)(?: \d+)?$/.exec(line);
    if (m) byLine[Number(m[2])] = m[1];
  }
  return byLine;
}

/**
 * Whether a hunk reverts commit `sha`: what it adds (blank lines aside) is all in the text before
 * that commit (`parentLines`), or it adds nothing and only drops the lines the commit wrote, and
 * they are not elsewhere in the working copy (`kept`: a line moved is no revert).
 */
export function revertsCommit(hunk, parentLines, kept = new Set()) {
  const added = hunk.added.map((l) => l.trim()).filter(Boolean);
  if (added.length === 0) {
    const removed = (hunk.removed ?? []).map((l) => l.trim()).filter(Boolean);
    return removed.length === 0 || !removed.every((l) => kept.has(l));
  }
  const before = new Set(parentLines.map((l) => l.trim()));
  return added.every((l) => before.has(l));
}

/** The stale hunks of one tracked file against `upstream`, each with the recent commits it reverts. */
export function staleHunksOf(repo, file, upstream, recent) {
  const diff = git(repo, ['diff', '-U0', '--no-color', '--no-ext-diff', upstream, '--', file]);
  if (!diff) return [];
  const blame = parseBlame(git(repo, ['blame', '--porcelain', upstream, '--', file]));
  const theirs = git(repo, ['cat-file', '-p', `${upstream}:${file}`]).split('\n');
  const kept = new Set(
    readFileSync(join(repo, file), 'utf8')
      .split('\n')
      .map((l) => l.trim()),
  );
  const parentText = new Map();
  const linesBefore = (sha) => {
    if (!parentText.has(sha)) {
      const text = git(repo, ['cat-file', '-p', `${sha}^:${file}`], { allowFail: true }) ?? '';
      parentText.set(sha, text.split('\n'));
    }
    return parentText.get(sha);
  };
  const found = [];
  for (const hunk of parseHunks(diff)) {
    hunk.removed = theirs.slice(hunk.oldStart - 1, hunk.oldStart - 1 + hunk.oldCount);
    const commits = new Set();
    for (let n = hunk.oldStart; n < hunk.oldStart + hunk.oldCount; n++) {
      const sha = blame[n];
      if (sha && recent.has(sha)) commits.add(sha);
    }
    const reverted = [...commits].filter((sha) => revertsCommit(hunk, linesBefore(sha), kept));
    const dropped = hunk.added.every((l) => !l.trim());
    const size = hunk.removed.filter((l) => l.trim()).length;
    if (reverted.length)
      found.push({ line: hunk.oldStart, count: hunk.oldCount, reverted, dropped, size });
  }
  // A hunk that only drops lines is also how a constant falls out of use: it counts when it is a block (3 lines or
  // more, the Accordion's rules) or when the same commit's text is put back elsewhere in the file (a stale copy).
  const putBack = new Set(found.filter((h) => !h.dropped).flatMap((h) => h.reverted));
  return found
    .map((h) =>
      h.dropped && h.size < 3 ? { ...h, reverted: h.reverted.filter((s) => putBack.has(s)) } : h,
    )
    .filter((h) => h.reverted.length)
    .map(({ line, count, reverted }) => ({ line, count, reverted }));
}

export function checkStaleWorktree(repo, { upstream, window = 400 } = {}) {
  const ref =
    upstream ??
    (git(repo, ['rev-parse', '--verify', '--quiet', 'origin/bloom'], { allowFail: true })
      ? 'origin/bloom'
      : '@{upstream}');
  const recent = new Set(git(repo, ['rev-list', '-n', String(window), ref]).split('\n'));
  const report = { upstream: ref, behind: 0, files: [], untracked: [] };
  report.behind = Number(git(repo, ['rev-list', '--count', `HEAD..${ref}`]).trim());
  const changed = git(repo, ['diff', '--name-only', '--diff-filter=M', 'HEAD'])
    .split('\n')
    .filter(Boolean);
  for (const file of changed) {
    if (git(repo, ['cat-file', '-e', `${ref}:${file}`], { allowFail: true }) === null) continue;
    const hunks = staleHunksOf(repo, file, ref, recent);
    if (hunks.length) report.files.push({ file, hunks });
  }
  const untracked = git(repo, ['ls-files', '--others', '--exclude-standard'])
    .split('\n')
    .filter(Boolean);
  for (const file of untracked) {
    const theirs = git(repo, ['cat-file', '-p', `${ref}:${file}`], { allowFail: true });
    if (theirs !== null && theirs !== readFileSync(join(repo, file), 'utf8')) {
      report.untracked.push(file);
    }
  }
  return report;
}

function main(argv) {
  let upstream;
  let window;
  let repo = '.';
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--upstream') upstream = argv[++i];
    else if (argv[i] === '--window') window = Number(argv[++i]);
    else repo = argv[i];
  }
  repo = resolve(repo);
  if (!existsSync(join(repo, '.git'))) {
    console.error(`check-stale-worktree: ${repo} is not a git checkout`);
    return 2;
  }
  const report = checkStaleWorktree(repo, { upstream, window });
  const subject = (sha) => git(repo, ['log', '-1', '--format=%h %s', sha]).trim().slice(0, 110);
  let stale = false;
  if (report.behind > 0) {
    console.error(
      `HEAD is ${report.behind} commit(s) behind ${report.upstream}: fast-forward it (its files are older than the branch).`,
    );
    stale = true;
  }
  for (const { file, hunks } of report.files) {
    stale = true;
    console.error(`STALE ${file}`);
    for (const h of hunks) {
      for (const sha of h.reverted) {
        console.error(`  line ${h.line} (+${h.count}) reverts ${subject(sha)}`);
      }
    }
  }
  for (const file of report.untracked) {
    stale = true;
    console.error(`STALE ${file}: untracked here, ${report.upstream} has it with other contents`);
  }
  if (stale) {
    console.error(
      `\nThe working tree undoes work on ${report.upstream}. Take ${report.upstream}'s version of those hunks ` +
        `(git checkout ${report.upstream} -- <file>, or edit the hunk) before building from this tree; ` +
        'never stash or reset others’ in-progress hunks.',
    );
    return 1;
  }
  console.log(`check-stale-worktree: nothing in the working tree reverts ${report.upstream}.`);
  return 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
