/**
 * The stored casualty snapshots, as the notice reads them.
 *
 * A short in-process cache sits in front of the database read: a busy search
 * page asks for the same newest row many times a second and it changes a few
 * times a day. A failed read is not cached and fails the request that needed it,
 * which the route answers as "no notice", never with a figure of its own.
 */

import {
  type CasualtySnapshot,
  latestCasualtySnapshot,
} from '../../db/topicContext/casualtySnapshotRepository';

const SNAPSHOT_CACHE_MS = 60 * 1000;

export interface SnapshotReaderOptions {
  read?: (series: string) => Promise<CasualtySnapshot | null>;
  now?: () => number;
}

export function createSnapshotReader({
  read = latestCasualtySnapshot,
  now = Date.now,
}: SnapshotReaderOptions = {}) {
  const cache = new Map<string, { snapshot: CasualtySnapshot | null; at: number }>();
  const inFlight = new Map<string, Promise<CasualtySnapshot | null>>();

  return {
    async latest(series: string): Promise<CasualtySnapshot | null> {
      const hit = cache.get(series);
      if (hit && now() - hit.at < SNAPSHOT_CACHE_MS) return hit.snapshot;
      const pending =
        inFlight.get(series) ??
        read(series)
          .then((snapshot) => {
            cache.set(series, { snapshot, at: now() });
            return snapshot;
          })
          .finally(() => inFlight.delete(series));
      inFlight.set(series, pending);
      return pending;
    },
  };
}

export const casualtySnapshotReader = createSnapshotReader();
