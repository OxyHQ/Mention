#!/usr/bin/env bun

import { readdir, readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDocument } from 'yaml';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
// The override exists for test-validate-workflows.mjs, which points it at a mutated copy.
const workflowsDirectory = process.env.VALIDATE_WORKFLOWS_DIR
  ? resolve(process.env.VALIDATE_WORKFLOWS_DIR)
  : resolve(repositoryRoot, '.github/workflows');
const workflowNames = (await readdir(workflowsDirectory))
  .filter((name) => /\.ya?ml$/i.test(name))
  .sort();

/** A JSON array of names, or nothing at all — a malformed value is the YAML gate's business, not this one's. */
function parseJsonNames(value) {
  const parsed = parseJsonValue(value);
  return Array.isArray(parsed) ? parsed.filter((name) => typeof name === 'string') : [];
}

/** A JSON object of name → SSM ARN, or nothing at all. */
function parseJsonObject(value) {
  const parsed = parseJsonValue(value);
  return parsed != null && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
}

function parseJsonValue(value) {
  if (typeof value !== 'string' || value.trim() === '') return undefined;
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

const failures = [];
for (const workflowName of workflowNames) {
  const source = await readFile(resolve(workflowsDirectory, workflowName), 'utf8');
  const document = parseDocument(source, {
    prettyErrors: true,
    strict: true,
    uniqueKeys: true,
  });
  for (const error of document.errors) {
    failures.push(`${workflowName}: ${error.message}`);
  }

  if (document.errors.length === 0) {
    const workflow = document.toJS();
    /**
     * `concurrency` takes only `group`, `cancel-in-progress` and `queue`, and
     * GitHub rejects the whole file ("workflow file issue", no jobs) for
     * anything else. `queue: max` is accepted only as the literal `max` next to
     * a literal `cancel-in-progress: false`: it was rejected beside an
     * expression-valued one (Mention#2364 on ci.yml), and a queue that cancels
     * its own members is contradictory anyway.
     */
    const concurrencies = [
      ['workflow', workflow?.concurrency],
      ...Object.entries(workflow?.jobs || {}).map(([jobName, job]) => [
        `job ${jobName}`,
        job?.concurrency,
      ]),
    ];
    for (const [where, concurrency] of concurrencies) {
      if (concurrency == null || typeof concurrency !== 'object' || Array.isArray(concurrency)) {
        continue;
      }
      for (const key of Object.keys(concurrency)) {
        if (!['group', 'cancel-in-progress', 'queue'].includes(key)) {
          failures.push(
            `${workflowName}: ${where} concurrency has unknown key '${key}'; GitHub accepts only group, cancel-in-progress and queue and rejects the whole file otherwise`,
          );
        }
      }
      if ('queue' in concurrency) {
        if (concurrency.queue !== 'max' || concurrency['cancel-in-progress'] !== false) {
          failures.push(
            `${workflowName}: ${where} concurrency queue must be 'max' with a literal cancel-in-progress: false; GitHub rejects it beside an expression-valued cancel-in-progress`,
          );
        }
      }
    }
    /**
     * A secret may not be REMOVED and OVERRIDDEN in the same deploy step.
     *
     * `deploy-ecs-image.sh` already refuses this, and refuses it for a good
     * reason — the render filters the running revision's secrets by name and
     * THEN concatenates the overrides, so a name in both lists has an outcome
     * that depends on the order of two operations on secrets, which is not a
     * thing to leave to reading order. But it refuses at DEPLOY time, after the
     * image is built and pushed, which means the contradiction is invisible
     * until production stops moving.
     *
     * It did. `deploy-mcp-aws.yml` named the Oxy pair in both lists, and every
     * `mention-mcp` deploy died before its rollout for a day — long enough that
     * the service was still serving an image from before the code that the
     * failed deploys were carrying. Nothing in CI said a word, because both
     * declarations are individually valid YAML and individually correct.
     *
     * So the same rule runs here, where it costs a pull request a red check
     * instead of costing production a day.
     */
    for (const [jobName, job] of Object.entries(workflow?.jobs || {})) {
      for (const step of job?.steps || []) {
        const env = step?.env;
        if (env == null) continue;
        const removals = [
          ...String(env.TASK_SECRET_REMOVALS ?? '').split(/\s+/),
          ...parseJsonNames(env.TASK_SECRET_REMOVALS_JSON),
        ].filter(Boolean);
        const overridden = Object.keys(parseJsonObject(env.TASK_SECRET_OVERRIDES_JSON));
        const both = removals.filter((name) => overridden.includes(name));
        for (const name of both) {
          failures.push(
            `${workflowName}: ${jobName} declares ${name} in both TASK_SECRET_OVERRIDES_JSON and the removals — ` +
              '`deploy-ecs-image.sh` refuses that at deploy time, so it fails every release rather than one review',
          );
        }
        /**
         * Every task render keeps the retired Oxy key pair OFF, in every
         * workflow that renders one.
         *
         * A render derives from the RUNNING revision, so the removal list is
         * the only thing that keeps a name off it, and both services attest
         * their task roles (oxy ADR 0026) with no pair to read. Once
         * `/oxy/mention/OXY_SERVICE_API_*` are deleted from SSM, a revision
         * still naming them cannot start — ECS fails the task resolving its
         * secrets — so a render that dropped the removal would be an outage
         * the first time a stale revision carried the names forward.
         */
        if (String(step?.run ?? '').includes('deploy-ecs-image.sh')) {
          for (const name of ['OXY_SERVICE_API_KEY', 'OXY_SERVICE_API_SECRET']) {
            if (!removals.includes(name)) {
              failures.push(
                `${workflowName}: ${jobName} renders an ECS task without removing ${name} — ` +
                  'the retired Oxy key pair must stay off every revision',
              );
            }
          }
        }
      }
    }
    if (source.includes('configure-aws-credentials')) {
      for (const [jobName, job] of Object.entries(workflow?.jobs || {})) {
        if (job?.environment != null) {
          failures.push(
            `${workflowName}: AWS job ${jobName} must not attach a GitHub environment while the deploy-role trust only accepts the main ref subject`,
          );
        }
      }
      const currentMainGuardCount = source.split('require-current-main.sh').length - 1;
      if (currentMainGuardCount < 2) {
        failures.push(
          `${workflowName}: AWS workflows must verify current origin/main before build and execution`,
        );
      }
      if (source.includes('role/oxy-github-queue-image-mention')) {
        failures.push(`${workflowName}: workflows must not assume the merge-queue image role`);
      }
      if (source.includes('aws ecr describe-images')) {
        failures.push(
          `${workflowName}: deploy role lacks ecr:DescribeImages; consume the immutable build action digest instead`,
        );
      }
      if (source.includes('aws ecs stop-task')) {
        failures.push(
          `${workflowName}: deploy role lacks ecs:StopTask; workflow must not depend on it`,
        );
      }
    }
    if (workflow?.on?.workflow_run && workflowName.startsWith('deploy-')) {
      const currentMainGuardCount = source.split('require-current-main.sh').length - 1;
      if (currentMainGuardCount < 2) {
        failures.push(
          `${workflowName}: production workflow_run releases must verify origin/main before both build and deploy`,
        );
      }
      if (source.includes('steps.changes.outputs.deploy') || source.includes('git diff --quiet')) {
        failures.push(
          `${workflowName}: production workflow_run releases must not skip artifacts from a single-commit path diff`,
        );
      }

      // deployment-scope.sh diffs the candidate against the `deployed/<target>`
      // marker and silently degrades to the single-commit diff when the marker
      // is absent, so the job must actually deliver the tag and history before
      // that step, and a green rollout must move the marker forward.
      //
      // Delivered one of two ways: a checkout with fetch-depth: 0 and
      // fetch-tags: true, or a shallow checkout (the no-op run of every commit
      // stays cheap) followed by a `git fetch --unshallow --tags` step that runs
      // BEFORE the scope step and under EXACTLY its condition — a fetch gated
      // more narrowly than the diff it feeds would let the diff run shallow.
      const jobs = Object.entries(workflow?.jobs || {});
      const stepRuns = (job) =>
        (job?.steps || []).map((step) => (typeof step?.run === 'string' ? step.run : ''));

      const scopeJob = jobs.find(([, job]) =>
        stepRuns(job).some((run) => run.includes('deployment-scope.sh')),
      );
      if (!scopeJob) {
        failures.push(
          `${workflowName}: production workflow_run releases must resolve their scope through deployment-scope.sh`,
        );
      } else {
        const [scopeName, job] = scopeJob;
        const steps = job?.steps || [];
        const checkout = steps.find(
          (step) => typeof step?.uses === 'string' && step.uses.startsWith('actions/checkout@'),
        );
        const fullCheckout =
          checkout?.with?.['fetch-depth'] === 0 && checkout?.with?.['fetch-tags'] === true;
        const scopeIndex = steps.findIndex(
          (step) => typeof step?.run === 'string' && step.run.includes('deployment-scope.sh'),
        );
        const historyIndex = steps.findIndex((step) => {
          if (typeof step?.run !== 'string') return false;
          const words = step.run.split(/\s+/);
          return (
            words.includes('git') &&
            words.includes('fetch') &&
            words.includes('--unshallow') &&
            words.includes('--tags')
          );
        });
        const historyFetch =
          historyIndex >= 0 &&
          historyIndex < scopeIndex &&
          String(steps[historyIndex]?.if ?? '') === String(steps[scopeIndex]?.if ?? '');
        if (!fullCheckout && !historyFetch) {
          failures.push(
            `${workflowName}: ${scopeName} must check out with fetch-depth: 0 and fetch-tags: true, or fetch with --unshallow --tags before deployment-scope.sh under the same condition, otherwise the deployed/<target> marker is missing and the scope silently narrows to one commit`,
          );
        }
      }

      const recordJob = jobs.find(([, job]) =>
        stepRuns(job).some((run) => run.includes('record-deployment.sh')),
      );
      if (!recordJob) {
        failures.push(
          `${workflowName}: a successful rollout must move its deployed/<target> marker through record-deployment.sh`,
        );
      } else {
        const [recordName, job] = recordJob;
        if (job?.permissions?.contents !== 'write') {
          failures.push(
            `${workflowName}: ${recordName} must request job-level contents: write to move the marker`,
          );
        }
        const needs = Array.isArray(job?.needs) ? job.needs : job?.needs ? [job.needs] : [];
        if (needs.length === 0) {
          failures.push(
            `${workflowName}: ${recordName} must depend on the deploy job so the marker only moves after a green rollout`,
          );
        }
        if (/\b(always|failure|cancelled)\s*\(/.test(String(job?.if ?? ''))) {
          failures.push(
            `${workflowName}: ${recordName} must not run on a failed or cancelled rollout; a marker moved past an undeployed change orphans it permanently`,
          );
        }
      }

      /**
       * The push trigger releases a commit WITHOUT a CI run on main, on the
       * strength of its merge_group run. That is only sound while the push path
       * cannot skip the check that says so, so the shape is asserted: the
       * provenance decision runs in the scope job, before the scope it gates,
       * with the read access it needs — and the marker only moves after a
       * rollout that actually happened, not after a job that ended green at a
       * stale-release guard.
       */
      if (workflow?.on?.push) {
        const branches = workflow.on.push?.branches ?? [];
        if (branches.length !== 1 || branches[0] !== 'main') {
          failures.push(
            `${workflowName}: a production push trigger must be restricted to main alone`,
          );
        }
        const scopeRuns = scopeJob ? stepRuns(scopeJob[1]) : [];
        const provenanceIndex = scopeRuns.findIndex((run) => run.includes('release-provenance.sh'));
        const scopeIndex = scopeRuns.findIndex((run) => run.includes('deployment-scope.sh'));
        if (provenanceIndex < 0 || scopeIndex < provenanceIndex) {
          failures.push(
            `${workflowName}: a push-triggered release must decide its path through release-provenance.sh before its scope — otherwise a commit no CI run ever passed reaches production`,
          );
        }
        if (scopeJob && scopeJob[1]?.permissions?.actions !== 'read') {
          failures.push(
            `${workflowName}: ${scopeJob[0]} needs job-level actions: read to verify the merge_group CI run`,
          );
        }
        if (workflow?.concurrency != null) {
          failures.push(
            `${workflowName}: with two triggers the release lane must be a JOB-level concurrency group on the deploy job; a workflow-level one lets a no-op run displace a pending release`,
          );
        }
        if (recordJob && !String(recordJob[1]?.if ?? '').includes("outputs.released == 'true'")) {
          failures.push(
            `${workflowName}: ${recordJob[0]} must require the deploy job's \`released\` output — a deploy that stopped at a stale guard ends green having shipped nothing`,
          );
        }
      }

      if (workflow?.permissions?.contents === 'write') {
        failures.push(
          `${workflowName}: workflow-level contents: write would hand a push-capable token to the build job; scope it to the marker job instead`,
        );
      }

      if (workflowName === 'deploy-aws.yml' || workflowName === 'deploy-mcp-aws.yml') {
        const buildIndex = source.indexOf('Build and push immutable');
        const auditIndex = source.indexOf('audit-runtime-image.sh');
        const productionChangesIndex = source.indexOf(
          'Verify current main before production changes',
        );
        if (buildIndex < 0 || auditIndex < buildIndex || productionChangesIndex < auditIndex) {
          failures.push(
            `${workflowName}: final runtime image audit must run after the immutable build and before production changes`,
          );
        }
        for (const unsupportedElbSetting of [
          'HEALTH_CHECK_PATH:',
          'EXPECTED_PRE_ROLLOUT_HEALTH_CHECK_PATH:',
          'ENABLE_TARGET_STICKINESS:',
          'TARGET_STICKINESS_SECONDS:',
        ]) {
          if (source.includes(unsupportedElbSetting)) {
            failures.push(
              `${workflowName}: ${unsupportedElbSetting.slice(0, -1)} requires ELB permissions that the production deploy role does not have`,
            );
          }
        }
        // Stated as an absence: the MCP server reads no signing secret, and a
        // render carries an injected one onto every later revision.
        if (
          workflowName === 'deploy-mcp-aws.yml' &&
          source.includes('parameter/oxy/mention-mcp/MENTION_MCP_JWT_SECRET')
        ) {
          failures.push(`${workflowName}: the MCP deploy must not inject a JWT signing secret`);
        }
        if (
          source.includes('secrets.OXY_SERVICE_API_KEY') ||
          source.includes('secrets.OXY_SERVICE_API_SECRET')
        ) {
          failures.push(
            `${workflowName}: Oxy owns the Mention service credential in SSM; a deploy must not overwrite it from GitHub secrets`,
          );
        }
        /**
         * Neither deploy may inject the Oxy service credential — the inverse of
         * the rule that stood here, and true for the same reason the old one was.
         *
         * That rule required the MCP workflow to name
         * `parameter/oxy/mention/OXY_SERVICE_API_KEY`, so that backend and MCP
         * spoke to Oxy as the SAME application rather than drifting onto two
         * identities. They still do: both attest their own ECS task role (oxy
         * ADR 0026) and both roles are bound to application Mention, with
         * `oxy-mention-task` and `oxy-mention-mcp-task` each carrying the same
         * nine scopes. The shared identity survived; the shared SECRET is what
         * went.
         *
         * Stated as an absence because that is the failure mode now. A revision
         * is rendered from the RUNNING one, so re-adding the injection here does
         * not merely duplicate a parameter — it puts the pair back on every
         * future revision of a service that has stopped reading it, silently,
         * and the only sign is an SSM parameter nobody can delete.
         */
        if (
          source.includes('parameter/oxy/mention/OXY_SERVICE_API_KEY') ||
          source.includes('parameter/oxy/mention/OXY_SERVICE_API_SECRET')
        ) {
          failures.push(
            `${workflowName}: neither deploy may inject the Oxy service credential — both services attest their own task role, and a render carries an injected secret onto every later revision`,
          );
        }
        if (
          workflowName === 'deploy-aws.yml' &&
          (!source.includes('TASK_SECRET_OVERRIDES_JSON') ||
            !source.includes('parameter/oxy/mention/MENTION_MCP_JWT_SECRET'))
        ) {
          failures.push(
            `${workflowName}: the immutable backend task definition must explicitly inject its MCP JWT verification secret`,
          );
        }
      }
    }

    if (workflowName === 'ci.yml') {
      /**
       * The backend suite is sharded, so the two whole-suite judgements — the
       * coverage floors and the collection gate — live in ONE merge job. Deleting
       * that job, or its refusal of a missing shard, would leave three green
       * shards and nothing judging the suite they add up to.
       */
      if (workflow?.on?.merge_group == null) {
        failures.push(
          `${workflowName}: must run on merge_group, or the merge queue has no CI to wait on`,
        );
      }
      const mergeJob = workflow?.jobs?.['ci-complete'];
      const mergeRuns = (mergeJob?.steps || []).map((step) =>
        typeof step?.run === 'string' ? step.run : '',
      );
      if (!mergeRuns.some((run) => run.includes('--merge-reports'))) {
        failures.push(
          `${workflowName}: CI complete must merge every shard's blob with vitest --merge-reports, which is where the coverage floors are enforced`,
        );
      }
      if (!mergeRuns.some((run) => run.includes('check:suite-collection'))) {
        failures.push(
          `${workflowName}: CI complete must run the collection gate over the merged report`,
        );
      }
      // While the backend suite is split between Vitest and `bun test`
      // (packages/backend/testRunnerSplit.ts), every shard must run its bun
      // half too, and the collection gate must read those reports — otherwise
      // the files Vitest excludes are run by nothing, and nothing says so.
      const shardRuns = (workflow?.jobs?.['backend-test']?.steps || []).map((step) =>
        typeof step?.run === 'string' ? step.run : '',
      );
      if (!shardRuns.some((run) => run.includes('test:bun') && run.includes('--shard='))) {
        failures.push(
          `${workflowName}: every backend-test shard must run its share of the bun test files (test:bun --shard=…)`,
        );
      }
      if (
        !mergeRuns.some(
          (run) => run.includes('check:suite-collection') && run.includes('--bun-junit'),
        )
      ) {
        failures.push(
          `${workflowName}: the collection gate must read the bun test reports as well as the merged Vitest report`,
        );
      }
      if (!mergeRuns.some((run) => run.includes('BACKEND_SHARDS'))) {
        failures.push(
          `${workflowName}: CI complete must refuse a missing or extra shard before merging`,
        );
      }
      const shardList = workflow?.jobs?.['backend-test']?.strategy?.matrix?.shard;
      if (
        !Array.isArray(shardList) ||
        String(mergeJob?.env?.BACKEND_SHARDS) !== String(shardList.length)
      ) {
        failures.push(
          `${workflowName}: CI complete's BACKEND_SHARDS must equal the length of backend-test's shard list`,
        );
      }
      const completeNeeds = workflow?.jobs?.['ci-complete']?.needs ?? [];
      for (const job of ['provenance', 'quality', 'tests', 'backend-test']) {
        if (!completeNeeds.includes(job)) {
          failures.push(`${workflowName}: CI complete must need ${job}`);
        }
      }
      /**
       * A queue-verified push skips the heavy jobs. That is only sound while
       * the answer comes from the shared predicate, on push alone, and while a
       * heavy job is skipped for no other reason: its condition must be the
       * provenance answer and nothing looser.
       */
      const provenance = workflow?.jobs?.provenance;
      const provenanceRuns = (provenance?.steps || []).map((step) =>
        typeof step?.run === 'string' ? step.run : '',
      );
      if (!provenanceRuns.some((run) => run.includes('merge-queue-verified.sh'))) {
        failures.push(
          `${workflowName}: the provenance job must answer through merge-queue-verified.sh, the predicate the deploys share`,
        );
      }
      if (String(provenance?.if ?? '') !== "github.event_name == 'push'") {
        failures.push(`${workflowName}: the provenance job must run on push alone`);
      }
      const provenanceCondition = "!cancelled() && needs.provenance.outputs.verified != 'true'";
      const draftCondition = 'github.event.pull_request.draft != true';
      if (String(workflow?.jobs?.quality?.if ?? '') !== `\${{ ${provenanceCondition} }}`) {
        failures.push(
          `${workflowName}: quality may be skipped only on a queue-verified push; its if: must be exactly the provenance condition`,
        );
      }
      /**
       * The test suites are also skipped on a draft pull request, to spare the
       * shared runners. That is only sound while CI complete fails a draft
       * (it never passes one), marking it ready re-runs the workflow, and the
       * merge group, which carries no pull request, runs them.
       */
      for (const job of ['tests', 'backend-test']) {
        const condition = String(workflow?.jobs?.[job]?.if ?? '');
        if (condition !== `\${{ ${provenanceCondition} && ${draftCondition} }}`) {
          failures.push(
            `${workflowName}: ${job} may be skipped only on a queue-verified push or a draft pull request; its if: must be exactly the provenance condition plus ${draftCondition}`,
          );
        }
      }
      const firstCompleteStep = workflow?.jobs?.['ci-complete']?.steps?.[0];
      if (
        String(firstCompleteStep?.if ?? '') !== 'github.event.pull_request.draft == true' ||
        !String(firstCompleteStep?.run ?? '').includes('exit 1')
      ) {
        failures.push(
          `${workflowName}: CI complete's first step must fail a draft pull request (if: github.event.pull_request.draft == true, exit 1), whose suites were skipped`,
        );
      }
      const pullRequestTypes = workflow?.on?.pull_request?.types ?? [];
      if (!pullRequestTypes.includes('ready_for_review')) {
        failures.push(
          `${workflowName}: pull_request must include ready_for_review, which runs the suites a draft skipped`,
        );
      }
      /**
       * The lockfile gate is a step of `quality`, not a job: deleting it
       * would remove the gate with every check still green. It must run on a
       * full history (it reads the base revision's bun.lock), and under
       * `!cancelled()` so a failure earlier in `quality` cannot hide it.
       */
      const qualitySteps = workflow?.jobs?.quality?.steps || [];
      const lockfileStep = qualitySteps.find(
        (step) => typeof step?.run === 'string' && step.run.includes('verify-lockfile.sh'),
      );
      const qualityCheckout = qualitySteps.find(
        (step) => typeof step?.uses === 'string' && step.uses.startsWith('actions/checkout@'),
      );
      if (!lockfileStep) {
        failures.push(
          `${workflowName}: quality must run .github/scripts/verify-lockfile.sh — it is the only gate that the committed bun.lock is a clean resolve`,
        );
      } else {
        if (!String(lockfileStep.if ?? '').includes('!cancelled()')) {
          failures.push(
            `${workflowName}: the lockfile step must run under !cancelled(), or a failure earlier in quality hides its verdict`,
          );
        }
        if (qualityCheckout?.with?.['fetch-depth'] !== 0) {
          failures.push(
            `${workflowName}: quality must check out with fetch-depth: 0, or the lockfile step cannot read the base revision's bun.lock`,
          );
        }
      }

      /**
       * Every package suite ci-scope.sh can answer for is run by exactly one
       * `tests` matrix entry, and by a step gated on THAT scope's answer. Two
       * legs now share a runner, so a suite dropped from the matrix or gated on
       * the wrong scope would leave a green leg running nothing.
       */
      const testEntries = workflow?.jobs?.tests?.strategy?.matrix?.include || [];
      const testSteps = workflow?.jobs?.tests?.steps || [];
      const scopeOwners = new Map();
      for (const entry of testEntries) {
        for (const scope of String(entry?.scopes ?? '')
          .split(/\s+/)
          .filter(Boolean)) {
          scopeOwners.set(scope, (scopeOwners.get(scope) ?? 0) + 1);
        }
      }
      for (const scope of ['shared-types', 'mcp']) {
        if (scopeOwners.get(scope) !== 1) {
          failures.push(
            `${workflowName}: exactly one tests matrix entry must list ${scope} in its scopes (found ${scopeOwners.get(scope) ?? 0})`,
          );
        }
        const runner = testSteps.find(
          (step) =>
            String(step?.name ?? '') === `Run complete package test suite (${scope})` &&
            String(step?.if ?? '').includes(`steps.scope.outputs.${scope} == 'true'`),
        );
        if (!runner) {
          failures.push(
            `${workflowName}: tests must have a "Run complete package test suite (${scope})" step gated on steps.scope.outputs.${scope}`,
          );
        }
      }
    }
  }
}

/**
 * The configuration-only redeploy (deploy-backend-config.yml) re-runs the code
 * release's task render on the running image. It carries a COPY of that
 * deploy-aws.yml step, because sharing it would mean one workflow mixing the
 * dispatch trigger with the workflow_run head SHA — the flow CodeQL correctly
 * reports as cache poisoning. A copy is only safe while it IS a copy, so any
 * difference fails here: a binding one path renders and the other drops is
 * exactly the drift that a config redeploy would then ship to production.
 *
 * And the redeploy itself must stay the shape that makes it safe: dispatch
 * only, main only, a required reason, github.sha checked out with no ref.
 */
{
  const readWorkflow = async (name) =>
    parseDocument(await readFile(resolve(workflowsDirectory, name), 'utf8')).toJS();
  const release = await readWorkflow('deploy-aws.yml');
  const redeploy = await readWorkflow('deploy-backend-config.yml').catch(() => undefined);
  if (redeploy) {
    const name = 'deploy-backend-config.yml';
    const triggers = Object.keys(redeploy.on ?? {});
    if (triggers.length !== 1 || triggers[0] !== 'workflow_dispatch') {
      failures.push(
        `${name}: must be triggered by workflow_dispatch alone, never by an event that can name another commit`,
      );
    }
    if (redeploy.on?.workflow_dispatch?.inputs?.reason?.required !== true) {
      failures.push(`${name}: must require a \`reason\` input`);
    }
    const inputNames = Object.keys(redeploy.on?.workflow_dispatch?.inputs ?? {});
    if (inputNames.some((input) => input !== 'reason')) {
      failures.push(
        `${name}: must take no input but \`reason\`; a ref or SHA input would let a dispatch run code other than main's head`,
      );
    }
    const jobs = Object.values(redeploy.jobs ?? {});
    for (const job of jobs) {
      if (!String(job?.if ?? '').includes("github.ref == 'refs/heads/main'")) {
        failures.push(`${name}: every job must be gated to github.ref == 'refs/heads/main'`);
      }
      for (const step of job?.steps ?? []) {
        if (
          typeof step?.uses === 'string' &&
          step.uses.startsWith('actions/checkout@') &&
          step.with?.ref !== undefined
        ) {
          failures.push(
            `${name}: its checkout must take no \`ref\`; github.sha of main is the only code it may run`,
          );
        }
        if (
          typeof step?.uses === 'string' &&
          /docker\/build-push-action|actions\/cache/.test(step.uses)
        ) {
          failures.push(`${name}: must not build or use a cache; it redeploys the running image`);
        }
      }
    }
    const releaseSteps = release?.jobs?.deploy?.steps ?? [];
    const redeploySteps = jobs.flatMap((job) => job?.steps ?? []);
    const comparable = (step, ignoredEnv = []) => {
      if (!step) return undefined;
      const env = { ...(step.env ?? {}) };
      for (const key of ignoredEnv) delete env[key];
      return JSON.stringify({ id: step.id, env, run: step.run });
    };
    for (const [stepName, ignoredEnv] of [
      ['Register immutable task definition and deploy', ['IMAGE_URI', 'RUN_MIGRATIONS']],
    ]) {
      const original = comparable(
        releaseSteps.find((step) => step?.name === stepName),
        ignoredEnv,
      );
      const copy = comparable(
        redeploySteps.find((step) => step?.name === stepName),
        ignoredEnv,
      );
      if (!original || !copy) {
        failures.push(`${name}: both workflows must have a step named "${stepName}"`);
      } else if (original !== copy) {
        failures.push(
          `${name}: "${stepName}" differs from deploy-aws.yml's step of the same name; a config redeploy must sync and render exactly what a code release does`,
        );
      }
    }
  }
}

/**
 * Runtime secrets live in SSM Parameter Store only, and no workflow writes one.
 *
 * Until 2026-10-10 the backend, config-redeploy and MCP deploys copied GitHub
 * repo secrets into SSM on every run, which made GitHub the source of truth for
 * production credentials: whoever could edit a repo secret changed what
 * production ran with, and every value lived in two systems. SSM
 * (`/oxy/mention/*`, `/oxy/mention-mcp/*`, SecureString) is now the only source,
 * set with `aws ssm put-parameter --overwrite` by its owner (oxy-infra
 * docs/runbooks/46-app-secrets-in-ssm.md).
 *
 * Both halves are asserted, because each can regress alone: a step that writes
 * SSM again, and a workflow that starts reading app secrets out of GitHub again.
 * The allowlist is what CI itself spends, per workflow; every workflow not named
 * may read no repo secret but GITHUB_TOKEN.
 */
{
  // The bun-autoupdate GitHub App (oxy-infra docs/bun-autoupdate.md): the bot
  // workflows open, push and enqueue their pull requests as the App, because
  // nothing done with GITHUB_TOKEN starts a workflow, merge_group included.
  const BOT_APP = ['BUN_BOT_CLIENT_ID', 'BUN_BOT_PRIVATE_KEY'];
  const CI_SECRET_ALLOWLIST = {
    // The Bloom web app's Worker (public static files: no access key).
    'deploy-web.yml': ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN'],
    'oxy-autobump.yml': BOT_APP,
    'bloom-pin.yml': BOT_APP,
    'sdk-pins.yml': BOT_APP,
    // The backend releases give the production Bloom Worker the edge key they write to SSM
    // (sync-bloom-edge-key.sh), and the zones' Transform Rules the country proof
    // (sync-origin-country-key.sh): Cloudflare credentials CI spends, not an app secret.
    'deploy-aws.yml': ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN'],
    'deploy-backend-config.yml': ['CLOUDFLARE_ACCOUNT_ID', 'CLOUDFLARE_API_TOKEN'],
    // The test account's password: the Android release signs it in for its signed-in smoke on an emulator (oxy#2785).
    'android-release.yml': ['OXY_TEST_ACCOUNT_PASSWORD'],
  };
  let secretReads = 0;
  for (const workflowName of workflowNames) {
    const source = await readFile(resolve(workflowsDirectory, workflowName), 'utf8');
    // Matched as an EXPRESSION, not as text, so a comment that names the
    // pattern to explain its absence does not trip it.
    if (/\$\{\{[^}]*toJSON\s*\(\s*secrets\s*\)/.test(source)) {
      failures.push(`${workflowName}: must never enumerate the whole secrets context`);
    }
    if (/^(?!\s*#).*\bssm\s+put-parameter\b/m.test(source)) {
      failures.push(
        `${workflowName}: must not write an SSM parameter — runtime secrets are set in SSM by their owner, never by a workflow`,
      );
    }
    const allowed = new Set(['GITHUB_TOKEN', ...(CI_SECRET_ALLOWLIST[workflowName] ?? [])]);
    for (const match of source.matchAll(/\bsecrets\.([A-Za-z0-9_]+)/g)) {
      if (
        source
          .slice(source.lastIndexOf('\n', match.index) + 1, match.index)
          .trimStart()
          .startsWith('#')
      )
        continue;
      secretReads += 1;
      if (!allowed.has(match[1])) {
        failures.push(
          `${workflowName}: reads secrets.${match[1]}, which is not a CI-only secret — runtime secrets live in SSM, not GitHub`,
        );
      }
    }
  }
  // Vacuity floor: the CI-only secrets above ARE read, so a matcher that stops
  // matching would otherwise pass every workflow silently.
  if (secretReads === 0) {
    failures.push('the repo-secret matcher found no secret reads at all; it has stopped matching');
  }
}

/**
 * Every audit of the BACKEND image expects the workspaces the deploy expects.
 *
 * Each one-shot (`run-*.yml`) builds the same reviewed backend image as
 * `deploy-aws.yml` and audits it with its OWN copy of
 * `EXPECTED_WORKSPACE_PACKAGES`. When the image gained
 * `@oxy.so/mention-contracts`, the deploy and most one-shots were updated and
 * `run-gif-library-migration.yml` was not: its first production dispatch built
 * and pushed the image, then died in the audit — after the build, before
 * anything ran. A stale list is invisible until somebody needs the workflow.
 */
{
  const backendAudits = [];
  for (const workflowName of workflowNames) {
    const source = await readFile(resolve(workflowsDirectory, workflowName), 'utf8');
    const document = parseDocument(source, { uniqueKeys: true });
    if (document.errors.length > 0) continue;
    for (const job of Object.values(document.toJS()?.jobs || {})) {
      for (const step of job?.steps || []) {
        const env = step?.env;
        if (env?.EXPECTED_RUNTIME_ENTRY !== 'packages/backend/dist/server.js') continue;
        backendAudits.push({
          workflowName,
          packages: String(env.EXPECTED_WORKSPACE_PACKAGES ?? ''),
        });
      }
    }
  }
  const normalize = (list) =>
    list
      .split(',')
      .map((name) => name.trim())
      .filter(Boolean)
      .sort()
      .join(',');
  const deploy = backendAudits.find((audit) => audit.workflowName === 'deploy-aws.yml');
  if (!deploy) {
    failures.push(
      'deploy-aws.yml no longer audits the backend image; the workspace check has nothing to compare against',
    );
  } else {
    for (const audit of backendAudits) {
      if (normalize(audit.packages) !== normalize(deploy.packages)) {
        failures.push(
          `${audit.workflowName}: EXPECTED_WORKSPACE_PACKAGES '${audit.packages}' differs from deploy-aws.yml's ` +
            `'${deploy.packages}' — the image is the same, so its audit fails after the build`,
        );
      }
    }
  }
}

if (failures.length > 0) {
  console.error('GitHub Actions YAML validation failed:\n');
  for (const failure of failures) console.error(`- ${failure}`);
  process.exit(1);
}

console.log(`Validated ${workflowNames.length} GitHub Actions workflow file(s).`);

// Keep the closed publisher classification mutation controls in the CI gate.
