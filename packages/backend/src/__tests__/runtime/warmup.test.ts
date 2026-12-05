import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../db/postgres', () => ({
  checkPostgresHealth: vi.fn(async () => true),
  getPostgresClient: vi.fn(),
}));

vi.mock('../../utils/redis', () => ({
  getRedisClient: vi.fn(),
  getRedisStats: vi.fn(() => ({ connected: true, status: 'ready' })),
}));

import healthRoutes from '../../routes/health.routes';
import { getPostgresClient } from '../../db/postgres';
import { getRedisStats } from '../../utils/redis';
import {
  productionWarmupSteps,
  runWarmup,
  WARMUP_DEADLINE_MS,
  WARMUP_POOL_CONNECTIONS,
  type WarmupStep,
} from '../../runtime/warmup';
import {
  markMigrationsComplete,
  markRuntimeReady,
  markRuntimeWarming,
  resetRuntimeHealthState,
} from '../../utils/runtimeHealth';

function deferred() {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('readiness waits for the warm-up', () => {
  const app = express();
  app.use(healthRoutes);

  beforeEach(() => resetRuntimeHealthState());

  it('is 503 while warming and 200 once the warm-up has finished; liveness answers throughout', async () => {
    markMigrationsComplete();
    markRuntimeWarming();

    const gate = deferred();
    const boot = (async () => {
      await runWarmup([{ name: 'slow', run: () => gate.promise }]);
      markRuntimeReady();
    })();

    const live = await request(app).get('/health/live').expect(200);
    expect(live.body).toEqual({ status: 'alive' });
    const warming = await request(app).get('/health/ready').expect(503);
    expect(warming.body).toMatchObject({ status: 'not_ready', phase: 'warming' });

    gate.resolve();
    await boot;

    const ready = await request(app).get('/health/ready').expect(200);
    expect(ready.body).toMatchObject({ status: 'ready', phase: 'ready' });
  });

  it('refuses to warm before migrations are confirmed', () => {
    expect(() => markRuntimeWarming()).toThrow(/migrations/);
  });
});

describe('runWarmup', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('reports each step and runs them concurrently', async () => {
    const order: string[] = [];
    const steps: WarmupStep[] = [
      { name: 'a', run: async () => order.push('a') },
      {
        name: 'b',
        run: async () => {
          throw new Error('nope');
        },
      },
    ];
    const report = await runWarmup(steps);
    expect(report.steps).toEqual([
      { name: 'a', outcome: 'ok', durationMs: expect.any(Number) },
      { name: 'b', outcome: 'failed', durationMs: expect.any(Number) },
    ]);
    expect(order).toEqual(['a']);
  });

  it('never outlasts its deadline, whatever a step does', async () => {
    let aborted = false;
    const hang: WarmupStep = {
      name: 'hang',
      run: (signal) =>
        new Promise(() => {
          signal.addEventListener('abort', () => {
            aborted = true;
          });
        }),
    };
    const result = runWarmup([hang, { name: 'fast', run: async () => {} }]);
    await vi.advanceTimersByTimeAsync(WARMUP_DEADLINE_MS);
    const report = await result;
    expect(report.steps.map((step) => [step.name, step.outcome])).toEqual([
      ['hang', 'timed_out'],
      ['fast', 'ok'],
    ]);
    expect(report.durationMs).toBeLessThanOrEqual(WARMUP_DEADLINE_MS);
    expect(aborted).toBe(true);
  });
});

describe('productionWarmupSteps', () => {
  it('opens a bounded number of pool connections, waits for Redis and mints the service token', async () => {
    const query = vi.fn(async () => [{ '?column?': 1 }]);
    vi.mocked(getPostgresClient).mockReturnValue(query as never);
    const serviceToken = vi.fn(async () => 'token');

    const report = await runWarmup(productionWarmupSteps({ serviceToken }), { deadlineMs: 1_000 });

    expect(report.steps.map((step) => [step.name, step.outcome])).toEqual([
      ['postgres_pool', 'ok'],
      ['redis', 'ok'],
      ['oxy_service_token', 'ok'],
    ]);
    expect(query).toHaveBeenCalledTimes(WARMUP_POOL_CONNECTIONS);
    expect(serviceToken).toHaveBeenCalledTimes(1);
  });

  it('gives up on a Redis that never connects at the deadline', async () => {
    vi.mocked(getRedisStats).mockReturnValue({ connected: false, status: 'connecting' } as never);
    vi.mocked(getPostgresClient).mockReturnValue((async () => []) as never);

    const report = await runWarmup(productionWarmupSteps({ serviceToken: async () => 't' }), {
      deadlineMs: 200,
    });

    expect(report.steps.find((step) => step.name === 'redis')?.outcome).toBe('timed_out');
    expect(report.steps.find((step) => step.name === 'postgres_pool')?.outcome).toBe('ok');
  });
});
