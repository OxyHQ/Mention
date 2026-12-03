// Offline: runs each backend deploy workflow's REAL "Register immutable task
// definition and deploy" step — its env, its script, optional-task-bindings.sh
// and deploy-ecs-image.sh — against a stub `aws`, and reads the task definition
// it would register. Each script passes its own tests while the two disagree
// (how many variables one renders, what the other accepts), and that
// disagreement fails every backend release. Run by test-deploy-ecs-image.sh.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const repository = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const STEP = 'Register immutable task definition and deploy';
const IMAGE = `registry.invalid/oxy/mention@sha256:${'a'.repeat(64)}`;
/** The largest task definition ECS registers. */
const ECS_TASK_DEFINITION_BYTES = 64 * 1024;

/** A value for every optional variable, as if each repository variable were set. */
const OPTIONAL_SAMPLES = {
  INSTAGRAM_GRAPH_ENABLED: 'true',
  META_GRAPH_API_VERSION: 'v23.0',
  INSTAGRAM_GRAPH_FOLLOW_BACKFILL_LIMIT: '200',
  FEDERATED_MEDIA_DELETE_ENABLED: 'false',
  EDGE_CACHE_PURGE_ENABLED: 'false',
  FEED_ENGAGEMENT_RANKS: 'on',
  APPLE_TEAM_ID: 'ABCDE12345',
  ANDROID_APP_SIGNING_SHA256: Array(32).fill('AB').join(':'),
  FEDERATION_FOLLOW_SYNC_OVERRIDE: '1764500000000-2000-4000',
  MENTION_INSIGHTS_OFFICIAL_ACCOUNT_IDS: 'official-account-1,official-account-2',
};
/** A switch value that is accepted and is not the default, where it is not `off`. */
const SWITCH_SAMPLES = {
  FEDERATION_ORIGIN_TOTALS_DISPLAY: 'on',
  QUALITY_ACCOUNT_REVIEW: 'false',
  MENTION_INSIGHTS_PLUS_REQUIRED: 'true',
  MENTION_GOLD_REPUTATION_CHECK_ENABLED: 'true',
};

const AWS_STUB = `#!/usr/bin/env bash
set -euo pipefail
case "$1 $2" in
  'ecs describe-services')
    revision=1
    [[ -f "$STUB_DIRECTORY/registered.json" ]] && revision=2
    jq -n --arg task "arn:aws:ecs:test:task-definition/mention:$revision" '{
      failures: [],
      services: [{
        status: "ACTIVE", taskDefinition: $task, desiredCount: 1,
        deployments: [{ taskDefinition: $task, status: "PRIMARY",
                        rolloutState: "COMPLETED", runningCount: 1, desiredCount: 1 }]
      }]
    }'
    ;;
  'ecs describe-task-definition') cat "$STUB_DIRECTORY/live.json" ;;
  'ecs register-task-definition')
    while (( $# > 0 )); do
      if [[ "$1" == --cli-input-json ]]; then cp "\${2#file://}" "$STUB_DIRECTORY/registered.json"; fi
      shift
    done
    echo 'arn:aws:ecs:test:task-definition/mention:2'
    ;;
  'ecs update-service') ;;
  *)
    echo "unexpected aws call: $*" >&2
    exit 99
    ;;
esac
`;

/** The live definition carries an edited switch and the retired Boost switches. */
const LIVE = {
  family: 'mention',
  requiresCompatibilities: ['EC2'],
  containerDefinitions: [
    {
      name: 'mention',
      image: 'registry.invalid/oxy/mention:old',
      essential: true,
      environment: [
        { name: 'FEDERATION_INBOUND_GATE', value: 'enforce' },
        { name: 'BOOST_ENABLED', value: 'false' },
        { name: 'BOOST_LABEL_ENABLED', value: 'true' },
        { name: 'KEPT_TASK_ENV', value: 'keep-me' },
      ],
      secrets: [],
    },
  ],
};

function stepOf(workflow) {
  const document = parse(
    readFileSync(path.join(repository, '.github/workflows', workflow), 'utf8'),
  );
  const step = Object.values(document.jobs)
    .flatMap((job) => job.steps ?? [])
    .find((candidate) => candidate.name === STEP);
  assert.ok(step, `${workflow}: no step named "${STEP}"`);
  return { workflowEnv: document.env ?? {}, step };
}

const words = (value) =>
  String(value ?? '')
    .split(/\s+/)
    .filter(Boolean);

/** Run the step with these repository variables; what it printed and registered. */
function render(workflow, vars) {
  const { workflowEnv, step } = stepOf(workflow);
  const directory = mkdtempSync(path.join(tmpdir(), 'task-env-render-'));
  try {
    mkdirSync(path.join(directory, 'bin'));
    writeFileSync(path.join(directory, 'bin/aws'), AWS_STUB);
    chmodSync(path.join(directory, 'bin/aws'), 0o755);
    writeFileSync(path.join(directory, 'live.json'), JSON.stringify(LIVE));

    const env = {};
    for (const [name, raw] of Object.entries({ ...workflowEnv, ...step.env })) {
      env[name] = String(raw).replace(/\$\{\{\s*([^}]+?)\s*\}\}/g, (_match, expression) =>
        expression.startsWith('vars.') ? (vars[expression.slice('vars.'.length)] ?? '') : '',
      );
    }
    Object.assign(env, {
      PATH: `${path.join(directory, 'bin')}${path.delimiter}${process.env.PATH}`,
      STUB_DIRECTORY: directory,
      IMAGE_URI: IMAGE,
      POLL_INTERVAL: '1',
      MAX_WAIT_SECS: '5',
      // Nothing after the rollout is under test, and each needs production.
      RUN_MIGRATIONS: 'false',
      POST_DEPLOY_SMOKE_SCRIPT: '',
      DEPLOY_SHA: '',
    });

    const result = spawnSync('bash', ['-c', step.run], {
      cwd: repository,
      env,
      encoding: 'utf8',
    });
    const registered = path.join(directory, 'registered.json');
    return {
      env,
      status: result.status,
      output: `${result.stdout}\n${result.stderr}`,
      definition: existsSync(registered) ? readFileSync(registered, 'utf8') : undefined,
    };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function environmentOf(definition) {
  const [container] = JSON.parse(definition).containerDefinitions;
  const names = container.environment.map((entry) => entry.name);
  assert.equal(new Set(names).size, names.length, 'a variable is registered twice');
  return {
    values: Object.fromEntries(container.environment.map((entry) => [entry.name, entry.value])),
    secrets: container.secrets.map((entry) => entry.name),
  };
}

for (const workflow of ['deploy-aws.yml', 'deploy-backend-config.yml']) {
  const { step } = stepOf(workflow);
  const optional = words(step.env.OPTIONAL_TASK_ENV);
  const switches = words(step.env.SWITCH_TASK_ENV);
  assert.ok(switches.length > 0, `${workflow}: renders no behaviour switch`);
  for (const name of optional) {
    assert.ok(name in OPTIONAL_SAMPLES, `${name}: add a sample value to this test`);
  }
  const everything = Object.fromEntries([
    ...optional.map((name) => [name, OPTIONAL_SAMPLES[name]]),
    ...switches.map((name) => [name, SWITCH_SAMPLES[name] ?? 'off']),
  ]);

  for (const [label, vars] of [
    ['no repository variable set', {}],
    ['retired Boost variables set', { BOOST_ENABLED: 'false', BOOST_LABEL_ENABLED: 'true' }],
    ['every repository variable set', everything],
  ]) {
    const run = render(workflow, vars);
    const context = `${workflow}, ${label}`;
    assert.equal(run.status, 0, `${context}: the deploy step failed\n${run.output}`);
    assert.ok(run.definition, `${context}: no task definition was registered`);

    const { values, secrets } = environmentOf(run.definition);
    const fixed = JSON.parse(run.env.TASK_ENV_OVERRIDES_JSON);
    for (const [name, value] of Object.entries(fixed)) {
      assert.equal(values[name], value, `${context}: ${name}`);
    }
    for (const name of switches) {
      assert.ok(values[name], `${context}: ${name} is not rendered`);
      if (vars[name]) assert.equal(values[name], vars[name], `${context}: ${name}`);
    }
    // A value edited onto the live definition does not outlive the variable.
    assert.equal(
      values.FEDERATION_INBOUND_GATE,
      vars.FEDERATION_INBOUND_GATE ?? 'shadow',
      `${context}: the live value survived`,
    );
    for (const name of ['BOOST_ENABLED', 'BOOST_LABEL_ENABLED']) {
      assert.equal(values[name], undefined, `${context}: ${name} must be removed`);
    }
    assert.equal(
      values.MENTION_INSIGHTS_PLUS_REQUIRED,
      vars.MENTION_INSIGHTS_PLUS_REQUIRED ?? 'false',
      `${context}: Plus insights enforcement must default to false`,
    );
    assert.equal(
      values.MENTION_GOLD_REPUTATION_CHECK_ENABLED,
      vars.MENTION_GOLD_REPUTATION_CHECK_ENABLED ?? 'false',
      `${context}: Gold reputation checks must default to false`,
    );
    for (const name of optional) {
      assert.equal(values[name], vars[name], `${context}: ${name}`);
    }
    assert.equal(values.KEPT_TASK_ENV, 'keep-me', `${context}: an untouched variable was dropped`);
    assert.deepEqual(
      secrets.sort(),
      Object.keys(JSON.parse(run.env.TASK_SECRET_OVERRIDES_JSON)).sort(),
      `${context}: secrets`,
    );
    const bytes = Buffer.byteLength(run.definition);
    // Half of ECS's limit, since the live definition carries more than this one.
    assert.ok(
      bytes < ECS_TASK_DEFINITION_BYTES / 2,
      `${context}: the render alone is ${bytes} bytes of ECS's ${ECS_TASK_DEFINITION_BYTES}`,
    );
    console.log(
      `${context}: ${Object.keys(values).length} variables, ${secrets.length} secrets, ${bytes} bytes`,
    );
  }

  const refused = render(workflow, { FEDERATION_INBOUND_GATE: 'enforced' });
  assert.notEqual(refused.status, 0, `${workflow}: an unknown switch value deployed`);
  assert.equal(refused.definition, undefined, `${workflow}: registered before refusing`);
}

console.log('Task environment render tests passed.');
