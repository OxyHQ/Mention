import { afterEach, describe, expect, it, vi } from 'vitest';

/** Origin totals reach the shared Redis and remote servers: off unless asked for. */

async function loadConfig(value?: string) {
  vi.resetModules();
  vi.stubEnv('ORIGIN_ENGAGEMENT_ENABLED', value ?? '');
  return (await import('../../config')).config;
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('ORIGIN_ENGAGEMENT_ENABLED', () => {
  it('is off with nothing set', async () => {
    expect((await loadConfig()).originEngagement.enabled).toBe(false);
  });

  it('turns on only when an operator says so', async () => {
    expect((await loadConfig('true')).originEngagement.enabled).toBe(true);
    expect((await loadConfig('false')).originEngagement.enabled).toBe(false);
  });
});
