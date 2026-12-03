import { describe, expect, it } from 'vitest';

import {
  booleanArg,
  parseScriptArgs,
  RETIRED_SCRIPT_ENV,
  refuseRetiredScriptEnv,
} from '../../scripts/lib/scriptArgs';

describe('one-shot script arguments', () => {
  it('reads named arguments and refuses anything else', () => {
    const parse = (...argv: string[]) => parseScriptArgs(['dry-run', 'max'], argv, {});

    expect(parse('--dry-run', '--max=5', '--confirm=x')).toEqual({
      'dry-run': 'true',
      max: '5',
      confirm: 'x',
    });
    expect(() => parse('--dryrun=false')).toThrow(/Unknown argument/);
    expect(() => parse('--dry-run', 'false')).toThrow(/Unknown argument/);
    expect(() => parse('--max=1', '--max=2')).toThrow(/twice/);
    expect(() => booleanArg('dry-run', 'no', true)).toThrow(/true or false/);
  });

  it('refuses every retired variable, even when empty', () => {
    for (const name of RETIRED_SCRIPT_ENV) {
      expect(() => refuseRetiredScriptEnv({ [name]: '' })).toThrow(name);
    }
    expect(() => parseScriptArgs([], [], { DRY_RUN: 'false' })).toThrow(/DRY_RUN/);
  });
});
