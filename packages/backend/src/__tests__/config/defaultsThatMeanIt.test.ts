import { describe, expect, it } from 'vitest';
import { config } from '../../config';

/**
 * Behaviours that are on and have no switch: they were variables a deployment set
 * to the value the code should have had, and are constants now. Asserts the
 * RESOLVED config, so a constant that is turned off shows up here.
 */
describe('behaviour that is on, with nothing to set', () => {
  it('reads atproto discovery as enabled', () => {
    expect(config.atproto.enabled).toBe(true);
    expect(config.atproto.jetstream.enabled).toBe(true);
  });

  it('reads the federation media cache write side as enabled', () => {
    expect(config.federation.mediaCacheWriteEnabled).toBe(true);
  });
});
