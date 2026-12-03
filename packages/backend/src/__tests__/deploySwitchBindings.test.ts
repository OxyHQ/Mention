import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseRuntimeEnvironment } from '../config';

/**
 * The deploy renders every behaviour switch from the repository variable of its
 * name (`.github/scripts/optional-task-bindings.sh`), with the code default when
 * the variable is unset. A default or an accepted value that disagrees with the
 * config schema would change behaviour on a deploy nobody meant to change
 * anything, or crash-loop the release, so both are held to the schema here.
 */
const repositoryRoot = path.resolve(__dirname, '../../../..');
const read = (relative: string): string =>
  readFileSync(path.join(repositoryRoot, relative), 'utf8');

const bindingsScript = path.join(repositoryRoot, '.github/scripts/optional-task-bindings.sh');
const configSource = read('packages/backend/src/config/index.ts');

/** Every word any switch takes, plus the near misses an operator might type. */
const VOCABULARY = ['off', 'shadow', 'enforce', 'report', 'on', 'true', 'false', 'observe'];

function switchNames(workflow: string): string[] {
  const block =
    /SWITCH_TASK_ENV: (>-\n(?<folded>(?: {12}[A-Z0-9_]+\n)+)|(?<inline>[A-Z0-9_ ]+)\n)/.exec(
      read(`.github/workflows/${workflow}`),
    );
  const names = block?.groups?.folded ?? block?.groups?.inline ?? '';
  return names.split(/\s+/).filter(Boolean);
}

/** The value the deploy would put on the task for `name`, or `null` when it refuses. */
function render(name: string, value: string): string | null {
  const result = spawnSync('bash', [bindingsScript], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH ?? '',
      APP: 'mention',
      AWS_REGION: 'us-west-2',
      AWS_ACCOUNT_ID: '000000000000',
      SWITCH_TASK_ENV: name,
      [`SWITCH_ENV_${name}`]: value,
    },
  });
  if (result.status !== 0) return null;
  const rendered = JSON.parse(result.stdout) as { environment: Record<string, string> };
  return rendered.environment[name] ?? null;
}

type Parsed = Record<string, unknown>;

function schemaValue(name: string, value?: string): string | null {
  try {
    const parsed = parseRuntimeEnvironment(
      value === undefined ? {} : { [name]: value },
    ) as unknown as Parsed;
    return String(parsed[name]);
  } catch {
    return null;
  }
}

const defaults = parseRuntimeEnvironment({}) as unknown as Parsed;
const release = switchNames('deploy-aws.yml');

describe("the follow sync's breaker override", () => {
  const name = 'FEDERATION_FOLLOW_SYNC_OVERRIDE';
  /** Whether the deploy renders `value`, given as the optional repository variable. */
  const deploys = (value: string): boolean =>
    spawnSync('bash', [bindingsScript], {
      env: {
        PATH: process.env.PATH ?? '',
        APP: 'mention',
        AWS_REGION: 'us-west-2',
        AWS_ACCOUNT_ID: '000000000000',
        OPTIONAL_TASK_ENV: name,
        [`OPTIONAL_ENV_${name}`]: value,
      },
    }).status === 0;

  it.each(['deploy-aws.yml', 'deploy-backend-config.yml'])(
    'is read from its repository variable in %s',
    (workflow) => {
      expect(read(`.github/workflows/${workflow}`)).toContain(
        `OPTIONAL_ENV_${name}: \${{ vars.${name} }}`,
      );
    },
  );

  it.each([
    '1764500000000-2000-4000',
    '1764500000000-20000-0',
    '1764500000000-20001-0',
    '1764500000000-0-20001',
    '1764500000000-2000',
    'enforce',
  ])('is accepted by the deploy exactly as by the config schema: %s', (value) => {
    expect(deploys(value)).toBe(schemaValue(name, value) !== null);
  });

  it('names a held cursor and what it may take', () => {
    expect(
      parseRuntimeEnvironment({ [name]: '1764500000000-2000-4000' })
        .FEDERATION_FOLLOW_SYNC_OVERRIDE,
    ).toEqual({ heldAtMs: 1_764_500_000_000, maxRemovals: 2_000, maxFollows: 4_000 });
    expect(parseRuntimeEnvironment({}).FEDERATION_FOLLOW_SYNC_OVERRIDE).toBeUndefined();
  });
});

describe('the behaviour switches a deploy renders', () => {
  it('are the same list in the release and the configuration redeploy', () => {
    expect(release.length).toBeGreaterThan(0);
    expect(switchNames('deploy-backend-config.yml')).toEqual(release);
  });

  it.each(['deploy-aws.yml', 'deploy-backend-config.yml'])(
    'each read the repository variable of their own name in %s',
    (workflow) => {
      const source = read(`.github/workflows/${workflow}`);
      for (const name of release) {
        expect(source).toContain(`SWITCH_ENV_${name}: \${{ vars.${name} }}`);
      }
    },
  );

  it('include every off/shadow/report switch of the config schema', () => {
    const declared = [
      ...configSource.matchAll(
        /\n {4}([A-Z0-9_]+): z\.preprocess\(\s*emptyAsUndefined,\s*z\.enum\(\['off', '(?:shadow|report|on)'/g,
      ),
    ].map((match) => match[1]);
    expect(declared).toContain('FEDERATION_INBOUND_GATE');
    expect(release).toEqual(expect.arrayContaining(declared));
  });

  it.each(['BOOST_ENABLED', 'BOOST_LABEL_ENABLED'])(
    'retires the %s deployment and runtime override',
    (name) => {
      expect(release).not.toContain(name);
      expect(parseRuntimeEnvironment({ [name]: 'true' })).not.toHaveProperty(name);
      expect(render(name, 'true')).toBeNull();
    },
  );

  it('only renders the gold reputation check rollout switch for Mention Plus', () => {
    expect(release).toContain('MENTION_GOLD_REPUTATION_CHECK_ENABLED');
    expect(release).not.toContain('MENTION_INSIGHTS_PLUS_REQUIRED');
  });

  // A switch bound ahead of the code that reads it has no schema to agree with
  // yet; it joins these checks the moment the schema names it.
  const known = release.filter((name) => name in defaults);

  it.each(known)('render the code default of %s when its variable is empty', (name) => {
    expect(render(name, '')).toBe(schemaValue(name));
  });

  it.each(known)('accept for %s exactly what the config schema accepts', (name) => {
    for (const value of VOCABULARY) {
      expect({ value, accepted: render(name, value) !== null }).toEqual({
        value,
        accepted: schemaValue(name, value) !== null,
      });
    }
  });
});
