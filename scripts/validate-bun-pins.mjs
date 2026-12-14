#!/usr/bin/env bun

/**
 * Every bun this repository runs must be the bun `packageManager` pins.
 *
 * `packageManager` names the bun that wrote bun.lock, and doctor refuses any
 * other running bun. Two other places name a bun too:
 *
 *  - every `setup-bun` step in a workflow, which must read that pin with
 *    `bun-version-file` pointing at this repository's package.json, never a
 *    literal or env `bun-version` (oxy docs/engineering/standards.md, "One Bun");
 *  - every `FROM oven/bun:<tag>` stage in a tracked Dockerfile, which is the bun
 *    that runs `bun install --frozen-lockfile` in the image build AND the bun
 *    the backend and MCP containers execute on in production.
 *
 * The images keep their own digest-pinned tag, because moving them is a deploy
 * change (standards.md), so a stage may trail `packageManager` by a patch
 * release; it must still be an exact tag on `packageManager`'s major.minor line,
 * no newer than it, so the frozen install reads a lockfile its own bun line
 * wrote, and every stage of every image must name the same bun.
 *
 * A `setup-bun` step with no version at all installs whatever is newest, so it
 * fails too. So does a tree in which no oven/bun stage or setup-bun step is
 * found: a check that measured nothing must not read as a pass.
 */

import { readFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const repositoryRoot =
  process.env.BUN_PINS_VALIDATOR_ROOT || resolve(dirname(fileURLToPath(import.meta.url)), '..');
const failures = [];

const manifest = JSON.parse(readFileSync(resolve(repositoryRoot, 'package.json'), 'utf8'));
const pinned = /^bun@(\d+\.\d+\.\d+)$/.exec(String(manifest.packageManager ?? ''))?.[1];
if (!pinned) {
  console.error(
    'package.json must pin packageManager as bun@<x.y.z>; without it no other bun pin can be checked.',
  );
  process.exit(1);
}

const pinnedLine = pinned.split('.').slice(0, 2).join('.');

const listing = Bun.spawnSync({ cmd: ['git', 'ls-files', '-z'], cwd: repositoryRoot });
if (listing.exitCode !== 0) {
  console.error(`git ls-files failed in ${repositoryRoot}: ${listing.stderr}`);
  process.exit(1);
}
const tracked = listing.stdout.toString().split('\0').filter(Boolean);

// --- Dockerfiles ------------------------------------------------------------
const dockerfiles = tracked.filter((path) => /(^|\.)Dockerfile(\.|$)/i.test(basename(path)));
let bunStages = 0;
const imageBuns = new Map(); // version -> the first `path:line` that names it
const compareVersions = (a, b) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  return x[0] - y[0] || x[1] - y[1] || x[2] - y[2];
};
for (const path of dockerfiles) {
  const lines = readFileSync(resolve(repositoryRoot, path), 'utf8').split('\n');
  lines.forEach((raw, index) => {
    const line = raw.trim();
    if (line.startsWith('#')) return;
    // `FROM [--platform=…] oven/bun[:tag]` and `COPY --from=oven/bun[:tag]`.
    const match =
      /^FROM\s+(?:--\S+\s+)*oven\/bun(?::(\S+))?(?:\s|$)/i.exec(line) ??
      /^COPY\s+(?:--\S+\s+)*--from=oven\/bun(?::(\S+))?(?:\s|$)/i.exec(line);
    if (!match) return;
    bunStages += 1;
    const tag = match[1] ?? 'latest';
    const version = /^(\d+)\.(\d+)\.\d+$/.exec(tag.split('-')[0]);
    if (
      !version ||
      `${version[1]}.${version[2]}` !== pinnedLine ||
      compareVersions(version[0], pinned) > 0
    ) {
      failures.push(
        `${path}:${index + 1} uses oven/bun:${tag}, but package.json pins bun@${pinned}. ` +
          `The image must run an exact bun on the ${pinnedLine} line, no newer than the one that wrote bun.lock.`,
      );
    } else if (!imageBuns.has(version[0])) {
      imageBuns.set(version[0], `${path}:${index + 1}`);
    }
  });
}
if (imageBuns.size > 1) {
  failures.push(
    `the images name ${imageBuns.size} buns (${[...imageBuns].map(([v, at]) => `${v} at ${at}`).join(', ')}); every oven/bun stage must name the same one.`,
  );
}
if (bunStages === 0) {
  failures.push(
    `found no \`FROM oven/bun\` stage in ${dockerfiles.length} tracked Dockerfile(s); the image pin check measured nothing.`,
  );
}

// --- Workflows --------------------------------------------------------------
const workflows = tracked.filter((path) => /^\.github\/workflows\/[^/]+\.ya?ml$/i.test(path));
let setupSteps = 0;

/** The package.json paths of this repository that a job's checkouts lay out. */
function ownManifests(steps) {
  const manifests = new Set();
  for (const step of steps) {
    if (typeof step?.uses !== 'string' || !step.uses.startsWith('actions/checkout@')) continue;
    if (step.with?.repository != null) continue; // another repository
    const path = String(step.with?.path ?? '').replace(/\/+$/, '');
    manifests.add(path ? `${path}/package.json` : 'package.json');
  }
  return manifests;
}

for (const path of workflows) {
  let workflow;
  try {
    workflow = parse(readFileSync(resolve(repositoryRoot, path), 'utf8'));
  } catch {
    // A malformed workflow is validate-workflows.mjs's business.
    continue;
  }
  if (!workflow || typeof workflow !== 'object') continue;
  for (const [jobName, job] of Object.entries(workflow.jobs ?? {})) {
    const steps = job?.steps ?? [];
    const manifests = ownManifests(steps);
    for (const [index, step] of steps.entries()) {
      if (typeof step?.uses !== 'string' || !step.uses.startsWith('oven-sh/setup-bun@')) continue;
      setupSteps += 1;
      const where = `${path} job ${jobName} step ${index + 1} (setup-bun)`;
      const withs = step.with ?? {};
      const versionFile = withs['bun-version-file'];
      if (withs['bun-version'] != null) {
        failures.push(
          `${where} names bun-version '${withs['bun-version']}'; use \`bun-version-file: package.json\` so CI runs the pinned bun@${pinned}.`,
        );
      } else if (versionFile == null) {
        failures.push(
          `${where} names no bun-version-file, so it installs whatever bun is newest; use \`bun-version-file: package.json\`.`,
        );
      } else if (!manifests.has(String(versionFile))) {
        failures.push(
          `${where} reads bun-version-file '${versionFile}', which is not this repository's checked-out package.json (${[...manifests].join(', ') || 'no checkout of this repository in the job'}).`,
        );
      }
    }
  }
}
if (setupSteps === 0) {
  failures.push(
    `found no oven-sh/setup-bun step in ${workflows.length} workflow(s); the CI pin check measured nothing.`,
  );
}

if (failures.length > 0) {
  console.error('Bun pin drift:');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log(
  `Every bun is bun@${pinned} (images: ${[...imageBuns.keys()].join(', ')}): ${bunStages} oven/bun stage(s) across ${dockerfiles.length} Dockerfile(s) ` +
    `and ${setupSteps} setup-bun step(s) across ${workflows.length} workflow(s).`,
);
