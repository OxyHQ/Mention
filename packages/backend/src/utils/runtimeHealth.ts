/**
 * `warming` sits between boot and `ready`: the process is listening (so
 * `/health/live` answers) but is still opening the connections and minting the
 * token its first requests would otherwise pay for (`runtime/warmup.ts`).
 * Readiness stays 503 until it ends, so the load balancer does not route to a
 * cold task.
 */
export type RuntimePhase = 'starting' | 'warming' | 'ready' | 'shutting_down';

interface RuntimeHealthState {
  phase: RuntimePhase;
  migrationsComplete: boolean;
  reason?: string;
}

const state: RuntimeHealthState = {
  phase: 'starting',
  migrationsComplete: false,
};

export function markMigrationsComplete(): void {
  state.migrationsComplete = true;
}

export function markRuntimeReady(): void {
  if (!state.migrationsComplete) {
    throw new Error('Cannot mark runtime ready before migrations complete');
  }
  state.phase = 'ready';
  state.reason = undefined;
}

/** Listening, warm-up in progress; readiness stays false until {@link markRuntimeReady}. */
export function markRuntimeWarming(): void {
  if (!state.migrationsComplete) {
    throw new Error('Cannot warm the runtime before migrations complete');
  }
  state.phase = 'warming';
  state.reason = 'warming';
}

export function markRuntimeNotReady(reason: string): void {
  state.phase = 'starting';
  state.reason = reason;
}

export function markRuntimeShuttingDown(): void {
  state.phase = 'shutting_down';
  state.reason = 'shutdown';
}

export function getRuntimeHealthState(): Readonly<RuntimeHealthState> {
  return { ...state };
}

/** Test-only reset kept explicit so health-route tests cannot leak global state. */
export function resetRuntimeHealthState(): void {
  state.phase = 'starting';
  state.migrationsComplete = false;
  state.reason = undefined;
}
