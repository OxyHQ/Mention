// A merge, a scheduled run or an automatic web release must never publish a binary.
import assert from 'node:assert/strict';

const path = new URL('../workflows/android-release.yml', import.meta.url);
const workflow = Bun.YAML.parse(await Bun.file(path).text());
assert.deepEqual(Object.keys(workflow.on), ['workflow_dispatch']);
const job = workflow.jobs.release;
assert.equal(job.if, "github.ref == 'refs/heads/main'");
assert.equal(job.uses, 'OxyHQ/oxy/.github/workflows/android-release.yml@main');
assert.equal(job.with['app-dir'], 'packages/frontend');
assert.equal(job.with.builder ?? 'expo', 'expo');
assert.equal(workflow.concurrency['cancel-in-progress'], false);
