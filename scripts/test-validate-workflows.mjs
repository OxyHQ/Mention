#!/usr/bin/env bun

/**
 * Mutation-tests the `concurrency` key check in `validate-workflows.mjs` against
 * a scratch copy of .github/workflows. The unmodified copy is asserted clean
 * first so a validator that fails everything cannot pass.
 */

import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const validator = resolve(repositoryRoot, 'scripts/validate-workflows.mjs');
const realWorkflows = resolve(repositoryRoot, '.github/workflows');

async function run(mutate) {
  const root = await mkdtemp(join(tmpdir(), 'workflows-validator-'));
  try {
    await cp(realWorkflows, root, { recursive: true });
    if (mutate) {
      const path = join(root, 'ci.yml');
      await writeFile(path, mutate(await readFile(path, 'utf8')));
    }
    const proc = Bun.spawn(['bun', validator], {
      env: { ...process.env, VALIDATE_WORKFLOWS_DIR: root },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [out, err] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    return { code: await proc.exited, output: out + err };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const withKey = (line) => (source) => {
  const marker = /^concurrency:\n/m;
  if (!marker.test(source)) throw new Error('ci.yml has no workflow-level concurrency block');
  return source.replace(marker, `concurrency:\n${line}\n`);
};

const cases = [
  ['the unmodified workflows pass', null, true, null],
  ['an unknown concurrency key fails', withKey('  bogus: max'), false, "unknown key 'bogus'"],
  [
    'queue: max beside an expression cancel-in-progress fails',
    withKey('  queue: max'),
    false,
    'literal cancel-in-progress: false',
  ],
  ['queue with another value fails', withKey('  queue: 5'), false, "queue must be 'max'"],
];

let failed = 0;
for (const [name, mutate, shouldPass, needle] of cases) {
  const { code, output } = await run(mutate);
  const ok = shouldPass ? code === 0 : code !== 0 && output.includes(needle);
  if (!ok) {
    failed += 1;
    console.error(`FAIL ${name}\n${output}`);
  } else {
    console.log(`ok   ${name}`);
  }
}
if (failed > 0) process.exit(1);
