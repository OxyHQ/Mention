/**
 * A minimal, dependency-free bounded-concurrency map.
 *
 * WHY
 *   Shared by the I/O-bound one-shot repair sweeps (`reingestBlueskyPosts`,
 *   `pruneGoneFederatedActors`, `syncBlueskyStarterPacks`) AND the runtime atproto
 *   connector's starter-pack member resolution. Each item does a remote fetch plus
 *   oxy-api round-trips, so processing one item at a time leaves the CPU idle
 *   waiting on the network. Overlapping a small pool recovers roughly an order of
 *   magnitude of wall-clock time while keeping the load on the remote / oxy-api
 *   endpoints bounded (oxy-api's service endpoints are per-IP rate-limited, and
 *   Mention's federation traffic egresses from one NAT IP).
 */

/** Default in-flight pool size — conservative so a sweep never hammers oxy-api. */
export const DEFAULT_CONCURRENCY = 8;

/** Upper bound the `--concurrency` flag is clamped to (guards against a fat-finger). */
export const MAX_CONCURRENCY = 32;

/**
 * Run `worker` over `items` with at most `concurrency` calls in flight at once,
 * resolving once EVERY item has settled. A simple index-cursor promise pool: it
 * starts `min(concurrency, items.length)` worker loops that each pull the next
 * index off a shared cursor and process it until the list is drained, so the
 * number of concurrent `worker` calls never exceeds `concurrency`. The returned
 * array is index-aligned with `items`.
 *
 * Robust like `Promise.allSettled`: a `worker` that REJECTS never aborts the
 * batch or the other in-flight items — its rejection is captured as that item's
 * `{ status: 'rejected', reason }` slot, and every other item still runs to
 * completion. Callers that already convert their own failures into a value never
 * see a rejected slot; callers that let the worker throw get a per-item failure
 * they can classify.
 *
 * Reading and advancing the shared cursor is a synchronous, await-free critical
 * section, so in single-threaded JS each index is dispatched exactly once.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array<PromiseSettledResult<R>>(items.length);
  let cursor = 0;

  const runWorker = async (): Promise<void> => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      try {
        results[index] = { status: 'fulfilled', value: await worker(items[index], index) };
      } catch (reason) {
        results[index] = { status: 'rejected', reason };
      }
    }
  };

  const poolSize = Math.min(Math.max(1, concurrency), items.length);
  const pool: Promise<void>[] = [];
  for (let i = 0; i < poolSize; i++) pool.push(runWorker());
  await Promise.all(pool);
  return results;
}

/**
 * {@link mapWithConcurrency}, with one more rule: two items whose `keyOf` is the
 * same never run at the same time. Items with one key run one after another, in
 * input order; items with different keys share the `concurrency` slots. An item
 * whose key is null or undefined has no key and runs on its own.
 *
 * WHY
 *   A post's insert upserts its author's `author_post_counts` row in a trigger,
 *   and that row stays locked until the post's transaction commits. Two writes by
 *   one author at once therefore wait for each other inside Postgres
 *   (`Lock:transactionid`), each holding a pool connection while it waits. Writing
 *   them one after another stores the same rows in the same time, without the
 *   wait or the idle connections.
 *
 * Settled like `Promise.allSettled` and index-aligned with `items`, exactly as
 * {@link mapWithConcurrency}: one item that throws is that item's
 * `{ status: 'rejected' }` slot, and the items after it with the same key still run.
 */
export async function mapWithConcurrencyByKey<T, R>(
  items: readonly T[],
  concurrency: number,
  keyOf: (item: T) => string | null | undefined,
  worker: (item: T, index: number) => Promise<R>,
): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = new Array<PromiseSettledResult<R>>(items.length);
  // One lane per key, in the order each key first appears.
  const lanes: number[][] = [];
  const laneByKey = new Map<string, number[]>();
  items.forEach((item, index) => {
    const key = keyOf(item);
    if (key == null) {
      lanes.push([index]);
      return;
    }
    let lane = laneByKey.get(key);
    if (!lane) {
      lane = [];
      laneByKey.set(key, lane);
      lanes.push(lane);
    }
    lane.push(index);
  });

  await mapWithConcurrency(lanes, concurrency, async (lane) => {
    for (const index of lane) {
      try {
        results[index] = { status: 'fulfilled', value: await worker(items[index], index) };
      } catch (reason) {
        results[index] = { status: 'rejected', reason };
      }
    }
  });
  return results;
}

/**
 * Run `task` only after every earlier `task` given the same `key` in this
 * process has settled. Different keys do not wait for each other. A task that
 * throws still lets the next one run. A key with nothing queued holds no memory.
 *
 * For writes that would otherwise wait on each other's row lock inside Postgres
 * (see {@link mapWithConcurrencyByKey}). The task must not itself wait for the
 * same key, or it waits forever.
 */
export function createKeyedSerializer(): <R>(key: string, task: () => Promise<R>) => Promise<R> {
  const tails = new Map<string, Promise<void>>();
  return async <R>(key: string, task: () => Promise<R>): Promise<R> => {
    const previous = tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const done = new Promise<void>((resolve) => {
      release = resolve;
    });
    // `previous` never rejects: every tail is a `done` promise, resolved in `finally`.
    const tail = previous.then(() => done);
    tails.set(key, tail);
    await previous;
    try {
      return await task();
    } finally {
      release();
      if (tails.get(key) === tail) tails.delete(key);
    }
  };
}
