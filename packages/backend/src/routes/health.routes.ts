import { config } from '../config';
import { getQueueConnection } from '../queue/connection';
import { observeHealthCheck } from '../runtime/socketDrain';
import { isSocketRedisAdapterReady } from '../runtime/socketRedisAdapter';
import { Router } from 'express';
import { checkPostgresHealth } from '../db/postgres';
import { getRedisStats } from '../utils/redis';
import { getRuntimeHealthState } from '../utils/runtimeHealth';

const router = Router();

router.get('/health/live', (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  // A process that can answer this request is alive. Draining is represented
  // exclusively by readiness so an orchestrator does not mistake a graceful
  // shutdown for a wedged process.
  res.status(200).json({ status: 'alive' });
});

/**
 * Readiness gates on POSTGRES, and on nothing else that is a data store.
 *
 * Postgres is checked with `checkPostgresHealth()`, which issues a real
 * `select 1` rather than reading a connection flag: the failure this exists to
 * catch is a task whose database has become UNREACHABLE, and a pool object
 * survives that. `isPostgresConnected()` would answer "was a pool ever built",
 * which is true of exactly the task that is failing every request.
 *
 * Split backend/worker processes additionally require their queue and realtime
 * Redis transports; without them, work or events cannot reach the other process.
 *
 * ## Combined mode keeps Redis degradation non-blocking
 *
 * `dependencies` reports only stores this process actually opens; reporting one
 * it never opens would be inventing a status, and gating on one would let a
 * store no request touches drain the fleet through `/health/ready`.
 *
 * ## Warm-up
 *
 * A new task listens before it is warm (`runtime/warmup.ts`): `phase` is
 * `warming` and this answers 503 until the warm-up ends, while `/health/live`
 * answers 200 throughout. The edge target group checks this path.
 *
 * Every check is also reported to the drain watch (`runtime/socketDrain.ts`),
 * which reads the ALB going quiet as the start of a deregistration.
 */
router.get('/health/ready', async (req, res) => {
  observeHealthCheck(req.get('user-agent'));
  const runtime = getRuntimeHealthState();
  const postgresReady = await checkPostgresHealth();
  const redis = getRedisStats();
  const splitProcess = config.runtime.processRole !== 'combined';
  const transportReady =
    !splitProcess || (isSocketRedisAdapterReady() && getQueueConnection().status === 'ready');
  const ready =
    runtime.phase === 'ready' && runtime.migrationsComplete && postgresReady && transportReady;

  res.setHeader('Cache-Control', 'no-store');
  res.status(ready ? 200 : 503).json({
    status: ready ? 'ready' : 'not_ready',
    phase: runtime.phase,
    dependencies: {
      ...(splitProcess ? { workerTransport: transportReady ? 'ready' : 'unavailable' } : {}),
      postgres: postgresReady ? 'ready' : 'unavailable',
      migrations: runtime.migrationsComplete ? 'ready' : 'pending',
      // Redis is intentionally non-blocking for HTTP readiness. Singleton jobs
      // independently fail closed when they cannot hold the Redis lease.
      redis: redis.connected ? 'ready' : 'degraded',
    },
  });
});

export default router;
