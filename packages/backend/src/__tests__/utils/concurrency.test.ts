import { describe, expect, it } from 'bun:test';

import {
  createKeyedSerializer,
  DEFAULT_CONCURRENCY,
  MAX_CONCURRENCY,
  mapWithConcurrency,
  mapWithConcurrencyByKey,
} from '../../utils/concurrency';

/**
 * The shared bounded-concurrency pool that the one-shot repair sweeps
 * (`reingestBlueskyPosts`, `pruneGoneFederatedActors`, `syncBlueskyStarterPacks`)
 * and the runtime atproto starter-pack member resolution run their work through.
 * The properties that matter for a live prod sweep:
 *
 *  - it never runs more than `concurrency` workers at once (that cap is the only
 *    thing keeping the sweep from hammering oxy-api / the remote servers);
 *  - every item is processed exactly once, and the results stay index-aligned
 *    with the input (the scan tallies counters off `results[i]`);
 *  - a single throwing worker surfaces as THAT item's failure and never aborts
 *    the batch (one bad post/actor must not sink the whole page);
 *  - combined with the caller pre-slicing each page to the remaining `--limit`,
 *    the pool processes exactly the items handed to it — no overshoot.
 */

/** A deferred that lets a test hold a worker "in flight" until it chooses to release it. */
function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

describe('mapWithConcurrency', () => {
  it('never exceeds the concurrency cap and processes every item exactly once', async () => {
    const items = Array.from({ length: 25 }, (_, i) => i);
    const CONCURRENCY = 4;

    let inFlight = 0;
    let peak = 0;
    const startCount = new Map<number, number>();

    const results = await mapWithConcurrency(items, CONCURRENCY, async (item) => {
      startCount.set(item, (startCount.get(item) ?? 0) + 1);
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      // Yield across a microtask boundary so overlapping workers actually overlap.
      await Promise.resolve();
      await Promise.resolve();
      inFlight -= 1;
      return item * 2;
    });

    // Cap respected: at no point were more than CONCURRENCY workers in flight.
    expect(peak).toBeLessThanOrEqual(CONCURRENCY);
    expect(peak).toBe(CONCURRENCY); // ...and the pool actually saturated.

    // Every item processed exactly once.
    expect(startCount.size).toBe(items.length);
    for (const item of items) expect(startCount.get(item)).toBe(1);

    // Results are index-aligned with the input.
    expect(results).toHaveLength(items.length);
    for (let i = 0; i < items.length; i++) {
      const settled = results[i];
      expect(settled.status).toBe('fulfilled');
      if (settled.status === 'fulfilled') expect(settled.value).toBe(items[i] * 2);
    }
  });

  it('holds the pool at exactly `concurrency` in flight until slots free up', async () => {
    const gates = [deferred(), deferred(), deferred(), deferred()];
    let started = 0;

    const run = mapWithConcurrency(gates, 2, async (gate) => {
      started += 1;
      await gate.promise;
      return 'ok' as const;
    });

    // Two workers should be running; the other two blocked behind the cap.
    await Promise.resolve();
    expect(started).toBe(2);

    // Releasing one in-flight worker frees exactly one slot.
    gates[0].resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(started).toBe(3);

    gates[1].resolve();
    gates[2].resolve();
    gates[3].resolve();
    const results = await run;
    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    expect(started).toBe(4);
  });

  it('surfaces a per-item rejection as that item’s failure without aborting the batch', async () => {
    const items = [0, 1, 2, 3, 4];
    const boom = new Error('item 2 blew up');

    const results = await mapWithConcurrency(items, 3, async (item) => {
      if (item === 2) throw boom;
      return item;
    });

    expect(results).toHaveLength(items.length);
    for (const item of items) {
      const settled = results[item];
      if (item === 2) {
        expect(settled.status).toBe('rejected');
        if (settled.status === 'rejected') expect(settled.reason).toBe(boom);
      } else {
        expect(settled.status).toBe('fulfilled');
        if (settled.status === 'fulfilled') expect(settled.value).toBe(item);
      }
    }
  });

  it('processes exactly the items it is given — the caller pre-slices to the --limit budget', async () => {
    // The scan loop slices each page to `min(PAGE_SIZE, remaining)` BEFORE calling
    // the pool, so a budget of 3 hands the pool a 3-item page and the pool touches
    // no more than those 3 — never overshooting by up to `concurrency`.
    const remainingBudget = 3;
    const fullPage = [10, 11, 12, 13, 14, 15, 16, 17];
    const page = fullPage.slice(0, remainingBudget);

    const processed: number[] = [];
    const results = await mapWithConcurrency(page, 8, async (item) => {
      processed.push(item);
      return item;
    });

    expect(processed.sort((a, b) => a - b)).toEqual([10, 11, 12]);
    expect(results).toHaveLength(remainingBudget);
  });

  it('handles an empty batch without spawning any worker', async () => {
    let calls = 0;
    const results = await mapWithConcurrency<number, number>([], 8, async (item) => {
      calls += 1;
      return item;
    });
    expect(calls).toBe(0);
    expect(results).toEqual([]);
  });

  it('caps the pool at the item count when concurrency exceeds it', async () => {
    const items = [1, 2];
    let inFlight = 0;
    let peak = 0;
    await mapWithConcurrency(items, 16, async (item) => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await Promise.resolve();
      inFlight -= 1;
      return item;
    });
    // Only 2 items exist, so the pool must never spawn more than 2 workers.
    expect(peak).toBeLessThanOrEqual(2);
  });

  it('exposes conservative default and max concurrency constants', () => {
    expect(DEFAULT_CONCURRENCY).toBe(8);
    expect(MAX_CONCURRENCY).toBe(32);
  });
});

/** Lets every pending continuation run, so in-flight workers reach their next await. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

/**
 * Tracks, per key, how many workers are running at once, and the peak overall.
 * A worker waits on its own gate, so the test decides when each one finishes.
 */
function laneTracker() {
  const inFlight = new Map<string, number>();
  const peakPerKey = new Map<string, number>();
  let running = 0;
  let peak = 0;
  const started: string[] = [];
  return {
    started,
    peakPerKey,
    get peak() {
      return peak;
    },
    get running() {
      return running;
    },
    async run<R>(key: string, label: string, work: () => Promise<R>): Promise<R> {
      started.push(label);
      inFlight.set(key, (inFlight.get(key) ?? 0) + 1);
      peakPerKey.set(key, Math.max(peakPerKey.get(key) ?? 0, inFlight.get(key) ?? 0));
      running += 1;
      peak = Math.max(peak, running);
      try {
        return await work();
      } finally {
        inFlight.set(key, (inFlight.get(key) ?? 1) - 1);
        running -= 1;
      }
    },
  };
}

describe('mapWithConcurrencyByKey', () => {
  it('never runs two items with one key at once, and runs them in input order', async () => {
    const items = Array.from({ length: 12 }, (_, i) => ({ key: `k${i % 3}`, i }));
    const tracker = laneTracker();

    const results = await mapWithConcurrencyByKey(
      items,
      4,
      (item) => item.key,
      (item) =>
        tracker.run(item.key, String(item.i), async () => {
          await settle();
          return item.i * 2;
        }),
    );

    for (const key of ['k0', 'k1', 'k2']) expect(tracker.peakPerKey.get(key)).toBe(1);
    // Within a key, input order.
    for (const key of ['k0', 'k1', 'k2']) {
      const order = tracker.started.filter((label) => items[Number(label)].key === key);
      expect(order).toEqual([...order].sort((a, b) => Number(a) - Number(b)));
    }
    // Index-aligned with the input, as before.
    expect(results.map((r) => (r.status === 'fulfilled' ? r.value : null))).toEqual(
      items.map((item) => item.i * 2),
    );
  });

  it('runs different keys at once, up to the cap and no further', async () => {
    const gates = Array.from({ length: 6 }, () => deferred());
    const tracker = laneTracker();

    const run = mapWithConcurrencyByKey(
      gates.map((gate, i) => ({ gate, key: `author-${i}` })),
      4,
      (item) => item.key,
      (item) => tracker.run(item.key, item.key, () => item.gate.promise),
    );

    await settle();
    expect(tracker.running).toBe(4);
    for (const gate of gates) gate.resolve();
    await run;
    expect(tracker.peak).toBe(4);
  });

  it('runs other keys while one key waits, and holds that key back', async () => {
    const first = deferred();
    const tracker = laneTracker();
    const items = [
      { key: 'a', gate: first.promise },
      { key: 'a', gate: Promise.resolve() },
      { key: 'b', gate: Promise.resolve() },
      { key: 'c', gate: Promise.resolve() },
    ];

    const run = mapWithConcurrencyByKey(
      items,
      4,
      (item) => item.key,
      (item) => tracker.run(item.key, item.key, () => item.gate),
    );

    await settle();
    // The second `a` has not started; `b` and `c` are already done.
    expect(tracker.started).toEqual(['a', 'b', 'c']);
    first.resolve();
    await run;
    expect(tracker.started).toEqual(['a', 'b', 'c', 'a']);
  });

  it('fails only the item that threw; the rest of its key still runs', async () => {
    const items = [
      { key: 'a', fail: false },
      { key: 'a', fail: true },
      { key: 'a', fail: false },
      { key: 'b', fail: true },
    ];

    const results = await mapWithConcurrencyByKey(
      items,
      4,
      (item) => item.key,
      async (item, index) => {
        if (item.fail) throw new Error(`boom ${index}`);
        return index;
      },
    );

    expect(results.map((r) => r.status)).toEqual([
      'fulfilled',
      'rejected',
      'fulfilled',
      'rejected',
    ]);
    const rejected = results[1];
    expect(rejected.status === 'rejected' && (rejected.reason as Error).message).toBe('boom 1');
  });

  it('does not hold back items without a key', async () => {
    const gates = [deferred(), deferred(), deferred()];
    let started = 0;

    const run = mapWithConcurrencyByKey(
      gates,
      4,
      () => null,
      async (gate) => {
        started += 1;
        await gate.promise;
      },
    );

    await settle();
    expect(started).toBe(3);
    for (const gate of gates) gate.resolve();
    await run;
  });

  it('settles an empty batch to an empty array', async () => {
    expect(
      await mapWithConcurrencyByKey(
        [],
        4,
        () => 'k',
        async () => 1,
      ),
    ).toEqual([]);
  });
});

describe('createKeyedSerializer', () => {
  it('runs one key one task at a time, in call order, and other keys at once', async () => {
    const serialize = createKeyedSerializer();
    const gates = [deferred(), deferred(), deferred()];
    const tracker = laneTracker();

    const runs = [
      serialize('a', () => tracker.run('a', 'a0', () => gates[0].promise)),
      serialize('a', () => tracker.run('a', 'a1', () => gates[1].promise)),
      serialize('b', () => tracker.run('b', 'b0', () => gates[2].promise)),
    ];

    await settle();
    expect(tracker.started).toEqual(['a0', 'b0']);
    gates[0].resolve();
    await settle();
    expect(tracker.started).toEqual(['a0', 'b0', 'a1']);
    gates[1].resolve();
    gates[2].resolve();
    await Promise.all(runs);
    expect(tracker.peakPerKey.get('a')).toBe(1);
    expect(tracker.peak).toBe(2);
  });

  it('passes a failure to its own caller and still runs the next task', async () => {
    const serialize = createKeyedSerializer();
    const failed = serialize('a', async () => {
      throw new Error('first');
    });
    const next = serialize('a', async () => 'second');

    await expect(failed).rejects.toThrow('first');
    expect(await next).toBe('second');
  });
});
