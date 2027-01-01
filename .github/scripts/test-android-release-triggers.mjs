// A merge, a scheduled run or an automatic web release must never publish a binary.
import assert from 'node:assert/strict';

async function load(name) {
  const path = new URL(`../workflows/${name}.yml`, import.meta.url);
  return Bun.YAML.parse(await Bun.file(path).text());
}

const workflow = await load('android-release');
assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch']);
const job = workflow.jobs.release;
assert.equal(job.if, "github.ref == 'refs/heads/main'");
assert.equal(job.uses, 'OxyHQ/oxy/.github/workflows/android-release.yml@main');
assert.equal(job.with['app-dir'], 'packages/frontend');
assert.equal(job.with.builder ?? 'expo', 'expo');
assert.equal(workflow.concurrency['cancel-in-progress'], false);

// main requires both checks on the PR and on the final merge group.
// The compile check generates the project locally and never invokes the store job.
const kotlin = await load('android-kotlin');
const sdk = await load('sdk-listed');
for (const check of [kotlin, sdk]) {
  assert.ok(Object.hasOwn(check.on, 'pull_request'));
  assert.deepEqual(check.on.merge_group.types, ['checks_requested']);
  assert.deepEqual(check.permissions, { contents: 'read' });
}
assert.equal(sdk.jobs.listed.uses, 'OxyHQ/oxy/.github/workflows/sdk-listed.yml@main');
assert.equal(kotlin.jobs.compile.name, "The Android app's Kotlin compiles");
const commands = kotlin.jobs.compile.steps.map((step) => step.run).join('\n');
assert.match(commands, /prebuild --platform android/);
assert.match(commands, /:app:compileDebugKotlin/);
assert.doesNotMatch(commands, /assembleRelease|bundleRelease|publishRelease/);
