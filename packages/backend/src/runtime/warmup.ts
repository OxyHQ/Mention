/**
 * What a new task does between `listen` and readiness, so the load balancer
 * does not route traffic to a cold process.
 *
 * ## What is cold, measured
 *
 * The 2026-11-30 07:16 UTC rollout (`oxy-mention:1070`) put two new tasks in
 * service at 07:17:02. In their first minute the edge target group's p95 was
 * 1,111 ms (it is 200 to 260 ms otherwise), and the new tasks' own request logs
 * say where it went:
 *
 * - The first requests that called Oxy waited on it: `/notifications/_viewer/unread-count`
 *   536 ms for 2 Oxy calls, `POST /posts/documents` 643 ms for 2,
 *   `/.well-known/webfinger` 1,118 ms for 4, `/recommendations` 1,292 ms. A warm
 *   task answers the same routes in tens of milliseconds: the first service call
 *   mints the workload service token (oxy ADR 0026) and opens the connection.
 * - The first `/feed/mtn` spent 1,711 ms in Postgres, one `posts` select taking
 *   1,076 ms, on a pool that boot had opened ONE connection of.
 *
 * Those are what this primes: a few pool connections, the Redis client, and the
 * Oxy service token. Each is one bounded call.
 *
 * ## What it does not prime, and why
 *
 * The shared caches are already warm on a new task: the user summaries posts are
 * hydrated with (`userSummaryCache`), the anonymous feed and trending are in
 * Redis, which every task reads. Their in-process fronts live 15 to 60 s, which is
 * about how long a task takes to pass its first health checks, so priming those
 * would expire before the first request. The OAuth client info in the edge logs is
 * a browser reading `api.oxy.so`, not this process, and the backend fetches no
 * feature configuration from Oxy. A crawl of hot content to fill caches would be
 * unbounded and is deliberately absent.
 *
 * ## Bounds
 *
 * Every step shares one deadline ({@link WARMUP_DEADLINE_MS}). A step that fails
 * or runs past it is logged and skipped: a slow Oxy or Redis must not stop a
 * deploy, it only means that task's first requests pay what they paid before.
 * Warm-up never throws.
 */

import type { OxyServer } from '@oxy.so/core/server';
import { config } from '../config';
import { getPostgresClient } from '../db/postgres';
import { logger } from '../utils/logger';
import { getRedisClient, getRedisStats } from '../utils/redis';

/**
 * The whole warm-up's ceiling. The slowest cold call measured was 1.3 s; five
 * seconds absorbs a slow Oxy without holding a deploy for long. A task is
 * usually listening several seconds before ECS registers it in the target group
 * (07:16:59 listening, 07:17:02 registered, measured), so in the normal case this
 * adds nothing to a rollout; at the ceiling it can cost one 10 s health-check
 * interval per task.
 */
export const WARMUP_DEADLINE_MS = 5_000;

/** How many pool connections to open up front; the pool grows past this on demand. */
export const WARMUP_POOL_CONNECTIONS = 4;

const REDIS_POLL_MS = 50;

export type WarmupOutcome = 'ok' | 'failed' | 'timed_out';

export interface WarmupStep {
  name: string;
  /** One bounded piece of work. `signal` aborts when the deadline passes. */
  run: (signal: AbortSignal) => Promise<unknown>;
}

export interface WarmupStepReport {
  name: string;
  outcome: WarmupOutcome;
  durationMs: number;
}

export interface WarmupReport {
  durationMs: number;
  steps: WarmupStepReport[];
}

/**
 * Run every step concurrently under one deadline and report how each ended.
 * Resolves no later than `deadlineMs` after it starts, whatever the steps do.
 */
export async function runWarmup(
  steps: readonly WarmupStep[],
  options: { deadlineMs?: number; now?: () => number } = {},
): Promise<WarmupReport> {
  const deadlineMs = options.deadlineMs ?? WARMUP_DEADLINE_MS;
  const now = options.now ?? Date.now;
  const startedAt = now();
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<'timed_out'>((resolve) => {
    timer = setTimeout(() => {
      controller.abort();
      resolve('timed_out');
    }, deadlineMs);
  });

  try {
    const reports = await Promise.all(
      steps.map(async (step): Promise<WarmupStepReport> => {
        const stepStartedAt = now();
        const work = (async (): Promise<WarmupOutcome> => {
          try {
            await step.run(controller.signal);
            return 'ok';
          } catch (error) {
            if (!controller.signal.aborted) {
              logger.warn('Runtime warm-up step failed', { step: step.name, error });
            }
            return 'failed';
          }
        })();
        const outcome = await Promise.race([work, deadline]);
        return { name: step.name, outcome, durationMs: now() - stepStartedAt };
      }),
    );
    return { durationMs: now() - startedAt, steps: reports };
  } finally {
    clearTimeout(timer);
  }
}

/** Wait for the shared Redis client to be ready, or for `signal` to abort. */
async function waitForRedis(signal: AbortSignal): Promise<void> {
  getRedisClient();
  while (!getRedisStats().connected) {
    if (signal.aborted) throw new Error('Redis did not connect before the warm-up deadline');
    await new Promise((resolve) => setTimeout(resolve, REDIS_POLL_MS));
  }
}

/**
 * The production warm-up: pool connections, Redis, and the Oxy service token.
 *
 * `select 1` run concurrently makes postgres.js open that many connections (it
 * opens one per query while the others are busy, up to `max`), each paying its
 * TCP, TLS and startup round trips now rather than inside a request.
 */
export function productionWarmupSteps(oxy: Pick<OxyServer, 'serviceToken'>): WarmupStep[] {
  const poolConnections = Math.max(
    1,
    Math.min(WARMUP_POOL_CONNECTIONS, config.postgres.maxPoolSize),
  );
  return [
    {
      name: 'postgres_pool',
      run: async () => {
        const client = getPostgresClient();
        await Promise.all(Array.from({ length: poolConnections }, () => client`select 1`));
      },
    },
    { name: 'redis', run: waitForRedis },
    // Mints (and caches) the workload service token every service call uses,
    // and opens the connection to Oxy the first request would otherwise open.
    { name: 'oxy_service_token', run: () => oxy.serviceToken() },
  ];
}

/**
 * Warm this process before it reports ready. Outside production there is no
 * workload identity to attest and nothing to warm, so it returns at once.
 */
export async function warmUpRuntime(
  oxy: Pick<OxyServer, 'serviceToken'>,
): Promise<WarmupReport | null> {
  if (!config.runtime.isProduction) return null;
  const report = await runWarmup(productionWarmupSteps(oxy));
  logger.info('Runtime warm-up finished', {
    durationMs: report.durationMs,
    steps: report.steps,
  });
  return report;
}
