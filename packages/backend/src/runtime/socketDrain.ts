/**
 * Spread the closing of this task's realtime connections over time, instead of
 * dropping them all in the same second when the task leaves the fleet.
 *
 * ## Why the closes are not done on SIGTERM
 *
 * Measured on the 2026-11-30 07:16 UTC rollout. ECS deregistered the old tasks
 * from the edge target group at 07:18:02 and 07:18:03 and sent SIGTERM at
 * 07:19:13 and 07:19:14, after the target group's 60 s deregistration delay. The
 * edge ALB's access log shows every WebSocket on those two tasks closed at
 * 07:19:03 to 07:19:06: the ALB cuts a draining target's connections when the
 * delay runs out, ten seconds BEFORE the process is told anything. By SIGTERM
 * there is nothing left to close, so spreading closes after SIGTERM spreads
 * nothing; every client reconnects at the moment the ALB chose.
 *
 * ## So the drain is detected from the load balancer
 *
 * The ALB stops health-checking a target it is draining. Each old task received
 * 14 `/health/ready` checks a minute (10 s interval, from every ALB node) until
 * its deregistration, then 2 in the whole minute after it. A gap of
 * {@link DRAIN_SILENCE_MS} without one — two full intervals from every node —
 * means the target is being drained, and the ALB will cut what is left at about
 * the last check plus the deregistration delay. Connections are closed at random
 * moments before that cut, {@link DRAIN_CLOSE_MARGIN_MS} ahead of it, so their
 * clients reconnect (to the healthy tasks) one by one.
 *
 * This only arms behind a load balancer: it needs {@link ARM_AFTER_CHECKS}
 * requests carrying the ALB's `ELB-HealthChecker` user agent first, so local
 * runs, the worker, and a container health check never trigger it. If checks
 * come back (a false alarm), the closes not yet made are cancelled. A missed
 * detection costs nothing: the ALB cuts the connections as it does today.
 *
 * The closes are made on the engine.io connection, which the client sees as a
 * transport close and reconnects from on its own. A Socket.IO `disconnect()`
 * would tell the client the server meant it, and the client would NOT reconnect.
 */

import { logger } from '../utils/logger';

/**
 * The edge target group's `deregistration_delay` (oxy-infra
 * `modules/app-service`, default 60, measured on `oxy-mention-edge`). If the
 * infrastructure changes it, change this with it.
 */
export const DEREGISTRATION_DELAY_MS = 60_000;

/** No ALB health check for this long means the target is draining. */
export const DRAIN_SILENCE_MS = 20_000;

/** Finish closing this long before the ALB would cut the connections itself. */
export const DRAIN_CLOSE_MARGIN_MS = 10_000;

/** How often the silence is checked. */
export const DRAIN_CHECK_INTERVAL_MS = 2_000;

/** Health checks seen before the watch arms: proof the task is behind an ALB. */
export const ARM_AFTER_CHECKS = 3;

/**
 * Connections still open when SIGTERM arrives are spread over this window. The
 * ALB has normally closed them all already, so this usually costs nothing; it
 * is bounded well inside the 10 s shutdown deadline and ECS's 30 s stop timeout.
 */
export const SHUTDOWN_CLOSE_SPREAD_MS = 5_000;

const ELB_HEALTH_CHECKER = /^ELB-HealthChecker\//;

/** The part of an engine.io connection this module uses. */
export interface ClosableConnection {
  close(): void;
}

/** The part of a Socket.IO namespace this module uses. */
export interface NamespaceLike {
  sockets: ReadonlyMap<string, { conn: ClosableConnection }>;
}

/**
 * Every distinct engine.io connection under these namespaces. One client
 * connection carries a socket per namespace it joined, so this dedupes.
 */
export function collectConnections(namespaces: Iterable<NamespaceLike>): ClosableConnection[] {
  const connections = new Set<ClosableConnection>();
  for (const namespace of namespaces) {
    for (const socket of namespace.sockets.values()) connections.add(socket.conn);
  }
  return [...connections];
}

export interface SpreadCloses {
  /** How many closes were scheduled. */
  scheduled: number;
  /** Resolves once every close has run or been cancelled. */
  settled: Promise<void>;
  /** Cancel the closes that have not run yet. */
  cancel(): void;
}

export interface SpreadOptions {
  random?: () => number;
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
}

/**
 * Close each connection at an independent, uniformly random moment within
 * `windowMs` from now. Never later than `windowMs`.
 */
export function spreadCloses(
  connections: readonly ClosableConnection[],
  windowMs: number,
  options: SpreadOptions = {},
): SpreadCloses {
  const random = options.random ?? Math.random;
  const setTimer = options.setTimer ?? ((callback, ms) => setTimeout(callback, ms));
  const clearTimer =
    options.clearTimer ?? ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const window = Math.max(0, windowMs);
  const timers = new Set<unknown>();
  let remaining = connections.length;
  let resolveSettled: () => void = () => {};
  const settled = new Promise<void>((resolve) => {
    resolveSettled = resolve;
  });
  if (remaining === 0) resolveSettled();

  for (const connection of connections) {
    const delay = Math.min(window, Math.floor(random() * window));
    const handle = setTimer(() => {
      timers.delete(handle);
      try {
        connection.close();
      } catch (error) {
        logger.debug('Closing a draining socket connection failed', { error });
      }
      remaining -= 1;
      if (remaining === 0) resolveSettled();
    }, delay);
    timers.add(handle);
  }

  return {
    scheduled: connections.length,
    settled,
    cancel: () => {
      for (const handle of timers) clearTimer(handle);
      timers.clear();
      remaining = 0;
      resolveSettled();
    },
  };
}

export interface DrainWatchOptions {
  /** The connections to close once a drain is detected. */
  connections: () => readonly ClosableConnection[];
  now?: () => number;
  random?: () => number;
  setTimer?: SpreadOptions['setTimer'];
  clearTimer?: SpreadOptions['clearTimer'];
}

export interface DrainWatch {
  /** Record an inbound health check by its user agent. */
  observeHealthCheck(userAgent: string | undefined): void;
  /** Evaluate the silence now; the interval calls this. */
  check(): void;
  /** Whether a drain is in progress. */
  readonly draining: boolean;
  /** Stop watching and cancel any closes not yet made. */
  stop(): void;
}

/** The drain watch's logic, without timers of its own (see {@link startDrainWatch}). */
export function createDrainWatch(options: DrainWatchOptions): DrainWatch {
  const now = options.now ?? Date.now;
  let checksSeen = 0;
  let lastCheckAt = 0;
  let spread: SpreadCloses | null = null;
  let stopped = false;

  const cancelSpread = () => {
    spread?.cancel();
    spread = null;
  };

  return {
    observeHealthCheck(userAgent) {
      if (stopped || !userAgent || !ELB_HEALTH_CHECKER.test(userAgent)) return;
      checksSeen += 1;
      lastCheckAt = now();
      if (spread) {
        logger.warn('Load balancer health checks resumed; cancelling the socket drain');
        cancelSpread();
      }
    },
    check() {
      if (stopped || spread || checksSeen < ARM_AFTER_CHECKS) return;
      const at = now();
      if (at - lastCheckAt < DRAIN_SILENCE_MS) return;
      // The ALB cuts at about the last check plus its deregistration delay.
      const windowMs = lastCheckAt + DEREGISTRATION_DELAY_MS - DRAIN_CLOSE_MARGIN_MS - at;
      const connections = options.connections();
      spread = spreadCloses(connections, windowMs, options);
      logger.info('Load balancer stopped health-checking this task; spreading socket closes', {
        connections: spread.scheduled,
        windowMs: Math.max(0, windowMs),
        silentForMs: at - lastCheckAt,
      });
    },
    get draining() {
      return spread !== null;
    },
    stop() {
      stopped = true;
      cancelSpread();
    },
  };
}

let activeWatch: DrainWatch | null = null;
let activeInterval: ReturnType<typeof setInterval> | null = null;

/** Start the process's drain watch. HTTP roles only, once the task is ready. */
export function startDrainWatch(connections: () => readonly ClosableConnection[]): DrainWatch {
  stopDrainWatch();
  const watch = createDrainWatch({ connections });
  activeWatch = watch;
  activeInterval = setInterval(() => watch.check(), DRAIN_CHECK_INTERVAL_MS);
  activeInterval.unref?.();
  return watch;
}

/** Health routes call this for every readiness check. A no-op until started. */
export function observeHealthCheck(userAgent: string | undefined): void {
  activeWatch?.observeHealthCheck(userAgent);
}

/** Stop the watch (shutdown takes over the remaining connections). */
export function stopDrainWatch(): void {
  if (activeInterval) clearInterval(activeInterval);
  activeInterval = null;
  activeWatch?.stop();
  activeWatch = null;
}
