// Offline: runs each backend deploy workflow's REAL "Register immutable task
// definition and deploy" step — its env, its script and deploy-ecs-image.sh —
// against a stub `aws`, and reads the task definition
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

/** The live definition a render starts from: one switch edited onto it by hand. */
const LIVE = {
  family: 'mention',
  requiresCompatibilities: ['EC2'],
  containerDefinitions: [
    {
      name: 'mention',
      image: 'registry.invalid/oxy/mention:old',
      essential: true,
      environment: [
        // What an earlier revision carried and the code now decides: the render
        // must take each off, not carry it forward from the live definition.
        { name: 'FEDERATION_INBOUND_GATE', value: 'enforce' },
        { name: 'BOOST_ENABLED', value: 'false' },
        { name: 'BOOST_LABEL_ENABLED', value: 'true' },
        { name: 'MENTION_INSIGHTS_PLUS_REQUIRED', value: 'false' },
        { name: 'FRONTEND_URL', value: 'https://stale.invalid' },
        { name: 'PORT', value: '3000' },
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

/** Run the step; what it printed and registered. */
function render(workflow, overrides = {}) {
  const { workflowEnv, step } = stepOf(workflow);
  const directory = mkdtempSync(path.join(tmpdir(), 'task-env-render-'));
  try {
    mkdirSync(path.join(directory, 'bin'));
    writeFileSync(path.join(directory, 'bin/aws'), AWS_STUB);
    chmodSync(path.join(directory, 'bin/aws'), 0o755);
    writeFileSync(path.join(directory, 'live.json'), JSON.stringify(LIVE));

    const env = {};
    for (const [name, raw] of Object.entries({ ...workflowEnv, ...step.env })) {
      env[name] = String(raw).replace(
        /\$\{\{\s*[^}]+?\s*\}\}/g,
        () =>
          // No repository variable shapes this task: every expression renders empty.
          '',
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
      ...overrides,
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
  for (const retired of ['SWITCH_TASK_ENV', 'OPTIONAL_TASK_ENV']) {
    assert.equal(step.env[retired], undefined, `${workflow}: ${retired} is retired`);
  }
  const removals = words(step.env.TASK_ENV_REMOVALS);
  const stale = [
    'FEDERATION_INBOUND_GATE',
    'FRONTEND_URL',
    'PORT',
    'BOOST_ENABLED',
    'BOOST_LABEL_ENABLED',
    'MENTION_INSIGHTS_PLUS_REQUIRED',
  ];
  for (const name of stale) {
    assert.ok(removals.includes(name), `${workflow}: ${name} is not in TASK_ENV_REMOVALS`);
  }

  const run = render(workflow);
  assert.equal(run.status, 0, `${workflow}: the deploy step failed\n${run.output}`);
  assert.ok(run.definition, `${workflow}: no task definition was registered`);

  const { values, secrets } = environmentOf(run.definition);
  const fixed = JSON.parse(run.env.TASK_ENV_OVERRIDES_JSON);
  assert.deepEqual(fixed, { NODE_ENV: 'production' }, `${workflow}: the environment is NODE_ENV`);
  assert.equal(values.NODE_ENV, 'production', `${workflow}: NODE_ENV`);
  // A value edited onto the live definition does not outlive the code that
  // decides it: every name in TASK_ENV_REMOVALS is gone from the revision.
  for (const name of removals) {
    assert.equal(values[name], undefined, `${workflow}: ${name} survived its removal`);
  }
  assert.equal(values.KEPT_TASK_ENV, 'keep-me', `${workflow}: an untouched variable was dropped`);
  assert.deepEqual(
    secrets.sort(),
    Object.keys(JSON.parse(run.env.TASK_SECRET_OVERRIDES_JSON)).sort(),
    `${workflow}: secrets`,
  );
  // ORIGIN_COUNTRY_KEY joins the secrets only once sync-origin-country-key.sh says its parameter
  // exists: a task naming a parameter that does not exist cannot start.
  assert.equal(
    secrets.includes('ORIGIN_COUNTRY_KEY'),
    false,
    `${workflow}: an unbound ORIGIN_COUNTRY_KEY`,
  );
  const bound = render(workflow, { ORIGIN_COUNTRY_KEY_BOUND: 'true' });
  assert.equal(bound.status, 0, `${workflow}: the bound deploy step failed\n${bound.output}`);
  assert.deepEqual(
    environmentOf(bound.definition).secrets.sort(),
    [...Object.keys(JSON.parse(run.env.TASK_SECRET_OVERRIDES_JSON)), 'ORIGIN_COUNTRY_KEY'].sort(),
    `${workflow}: a bound ORIGIN_COUNTRY_KEY is one more secret`,
  );
  const bytes = Buffer.byteLength(run.definition);
  // Half of ECS's limit, since the live definition carries more than this one.
  assert.ok(
    bytes < ECS_TASK_DEFINITION_BYTES / 2,
    `${workflow}: the render alone is ${bytes} bytes of ECS's ${ECS_TASK_DEFINITION_BYTES}`,
  );
  console.log(
    `${workflow}: ${Object.keys(values).length} variables, ${secrets.length} secrets, ${bytes} bytes`,
  );
}

console.log('Task environment render tests passed.');
