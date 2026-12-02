/**
 * What one process holds on to when Redis cannot: the cache Redis is shared and
 * evicts keys with a TTL under memory pressure, and every limit and backoff in
 * `limits.ts` is such a key. A lost key would reset the fleet's budget, or send
 * the next request straight back to a host that asked to be left alone.
 *
 * So each process also holds the same ceilings here, and the backoffs in
 * `hostHold.ts`. With
 * Redis intact these never bind first (one process cannot out-spend the fleet).
 * With every key lost, a host is sent at most the fleet's budget once per
 * process, and a process that was told to wait still waits.
 */

import type { PostOriginSource } from '../../db/schema/engagement';
import { resetHostHolds } from './hostHold';
import { CLAIMS_PER_HOUR, REQUESTS_PER_MINUTE } from './limits';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** Expired windows are dropped once the map holds this many. */
const PRUNE_AT = 500;

interface Window {
  endsAt: number;
  used: number;
}

const windows = new Map<string, Window>();

/** Test seam. */
export function resetLocalGuard(): void {
  windows.clear();
  resetHostHolds();
}

function windowOf(key: string, lengthMs: number, now: number): Window {
  const held = windows.get(key);
  if (held && held.endsAt > now) return held;
  if (windows.size >= PRUNE_AT) {
    for (const [other, window] of windows) if (window.endsAt <= now) windows.delete(other);
  }
  const fresh = { endsAt: now + lengthMs, used: 0 };
  windows.set(key, fresh);
  return fresh;
}

export interface ProcessLimits {
  perHost: number;
  perNetwork: number;
  claimsPerHour: number;
}

export type ProcessReservation =
  /** `claims` of those wanted may be claimed; `refund` what is not used. */
  | { status: 'ok'; claims: number; refund: (claims: number, request: boolean) => void }
  | { status: 'host-rate' | 'network-rate' | 'allowance' };

/**
 * Take, from this process's own windows, one request to `host` and up to
 * `wanted` claims. Taken before the fleet claim, so two workers cannot both see
 * the same room.
 */
export function reserveProcessRead(
  source: PostOriginSource,
  host: string,
  wanted: number,
  limits: ProcessLimits = { ...REQUESTS_PER_MINUTE[source], claimsPerHour: CLAIMS_PER_HOUR },
  now = Date.now(),
): ProcessReservation {
  const hostRate = windowOf(`host:${host}`, MINUTE_MS, now);
  if (hostRate.used >= limits.perHost) return { status: 'host-rate' };
  const networkRate = windowOf(`network:${source}`, MINUTE_MS, now);
  if (networkRate.used >= limits.perNetwork) return { status: 'network-rate' };
  const allowance = windowOf('allowance', HOUR_MS, now);
  const claims = Math.min(wanted, limits.claimsPerHour - allowance.used);
  if (claims <= 0) return { status: 'allowance' };
  hostRate.used += 1;
  networkRate.used += 1;
  allowance.used += claims;
  return {
    status: 'ok',
    claims,
    refund: (unused, request) => {
      allowance.used = Math.max(0, allowance.used - unused);
      if (!request) return;
      hostRate.used = Math.max(0, hostRate.used - 1);
      networkRate.used = Math.max(0, networkRate.used - 1);
    },
  };
}
