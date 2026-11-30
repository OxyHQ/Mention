/**
 * What the origin totals are doing, for somebody with only the public API
 * (`GET /health/origin-engagement`): the two switches, how large the table is,
 * and the fleet's hourly counts. Aggregates only.
 *
 * Costs one catalog read and one Redis script per process per
 * {@link CACHE_MS}, however often it is asked.
 */

import { config } from '../../config';
import { readOriginTableSize } from '../../db/posts/originEngagementRepository';
import { type OriginTally, readOriginTally } from './tally';

export const CACHE_MS = 15_000;

export interface OriginStatus {
  switches: { totals: string; display: string };
  /** Postgres' own estimate of the rows (`null` before its first analyze) and the size. */
  table: { estimatedRows: number | null; bytes: number } | null;
  /** Keys are `<mode>:<import|view|request>:<source>:<result>`; `null` without Redis. */
  counts: OriginTally | null;
  generatedAt: string;
}

let cached: { at: number; status: Promise<OriginStatus> } | undefined;

/** Test seam. */
export function resetOriginStatus(): void {
  cached = undefined;
}

async function read(): Promise<OriginStatus> {
  const [table, counts] = await Promise.all([
    readOriginTableSize().catch(() => null),
    readOriginTally(),
  ]);
  return {
    switches: {
      totals: config.federation.originTotals,
      display: config.federation.originTotalsDisplay,
    },
    table,
    counts,
    generatedAt: new Date().toISOString(),
  };
}

export function originStatus(now = Date.now()): Promise<OriginStatus> {
  if (!cached || now - cached.at >= CACHE_MS) cached = { at: now, status: read() };
  return cached.status;
}
