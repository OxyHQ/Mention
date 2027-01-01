#!/usr/bin/env bun

// Exercise the Dockerfile scan with the actual frozen workspace and no edits to the checkout.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const repo = resolve(import.meta.dirname, '..');
const root = await mkdtemp(join(tmpdir(), 'mention-lockfile-'));
const validator = 'scripts/validate-lockfile.mjs';
const recipes = ['packages/backend/Dockerfile', 'packages/mcp/Dockerfile'];

function check() {
  const result = spawnSync(process.execPath, [validator], { cwd: root, encoding: 'utf8' });
  if (result.error) throw result.error;
  return result;
}

try {
  const manifests = new Bun.Glob('packages/*/package.json').scanSync({ cwd: repo });
  for (const file of [validator, 'package.json', 'bun.lock', 'patches', ...recipes, ...manifests]) {
    await cp(join(repo, file), join(root, file), { recursive: true });
  }
  await symlink(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir');
  const valid = check();
  assert.equal(valid.status, 0, valid.stderr);

  for (const recipe of recipes) {
    const dockerfile = join(root, recipe);
    const source = await readFile(dockerfile, 'utf8');
    const mount = '--mount=type=bind,source=patches,target=/app/patches';
    // A bind does not survive its RUN, even in a stage based on the previous one.
    const stages = ['manifests', 'builder', 'runtime'];
    assert.equal(source.split(mount).length - 1, stages.length);
    for (const [index, stage] of stages.entries()) {
      let current = 0;
      const broken = source.replaceAll(mount, () => (current++ === index ? '' : mount));
      await writeFile(dockerfile, broken);
      const result = check();
      assert.equal(result.status, 1, result.stdout);
      assert.match(result.stderr, new RegExp(`stage "${stage}".*patches`));
    }

    for (const wrong of [
      mount.replace('source=patches', 'source=.'),
      mount.replace('target=/app/patches', 'target=/other'),
      mount.replace('type=bind', 'type=cache'),
      `${mount},from=builder`,
      `${mount},rw`,
      `echo ${mount} &&`,
    ]) {
      await writeFile(dockerfile, source.replace(mount, wrong));
      const result = check();
      assert.equal(result.status, 1, result.stdout);
      assert.match(result.stderr, /stage "manifests".*patches/);
    }

    await writeFile(dockerfile, source);
  }

  const manifest = await Bun.file(join(root, 'package.json')).json();
  const [patch] = Object.values(manifest.patchedDependencies);
  assert.match(patch, /^patches\/[^/]+\.patch$/);
  await rm(join(root, patch));
  const missing = check();
  assert.equal(missing.status, 1, missing.stdout);
  assert.ok(missing.stderr.includes(patch), missing.stderr);
  console.log('Lockfile validator detects missing or incorrect per-install patch mounts.');
} finally {
  await rm(root, { recursive: true, force: true });
}
