import { readFileSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import express from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

/**
 * A crawler burst on federated profiles (`/@user@instance`), measured locally.
 *
 * On 2026-12-01 03:23Z a crawler fetched ~12,700 DISTINCT federated profiles in
 * about 100 s from ~1,800 addresses. Each one missed the page cache and asked Oxy
 * for the profile through the process's one Oxy client, whose request queue
 * holds 10 calls in flight and 100 waiting. The queue filled: 4,853 pages
 * answered 503 ("Request queue is full"), and the same queue refused the rest
 * of Mention's Oxy calls (post pages, hydration, media) for those two minutes.
 *
 * This file replays that shape against the real route, with Postgres for the
 * page's own reads and Oxy replaced by a model of that client: the same
 * 10/100 queue, a fixed latency per call. It reports, per scenario, what the
 * crawler got, what the OTHER Oxy traffic of the process got meanwhile, the
 * latency and the CPU per page.
 *
 * Off by default (it takes a while and asserts little): run it with
 *   WEBSHELL_LOAD=1 bun run test:vitest src/__tests__/load/webShellRemoteProfileBurst.load.test.ts
 */
const RUN = process.env.WEBSHELL_LOAD === '1';

/** Oxy's answer time for one profile read, as measured during the burst (~60-150 ms). */
const OXY_LATENCY_MS = Number(process.env.WEBSHELL_LOAD_OXY_MS ?? 80);

const model = vi.hoisted(() => {
  /** The SDK's `RequestQueue`: `maxConcurrent` in flight, `maxQueue` waiting, then a throw. */
  function requestQueue(maxConcurrent: number, maxQueue: number) {
    let running = 0;
    const waiting: Array<() => void> = [];
    const next = () => {
      if (running >= maxConcurrent) return;
      const start = waiting.shift();
      if (start) {
        running += 1;
        start();
      }
    };
    return {
      async run<T>(work: () => Promise<T>): Promise<T> {
        if (waiting.length >= maxQueue) throw new Error('Request queue is full');
        return new Promise<T>((resolve, reject) => {
          waiting.push(() => {
            work()
              .then(resolve, reject)
              .finally(() => {
                running -= 1;
                next();
              });
          });
          next();
        });
      },
    };
  }
  const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  const state = {
    latencyMs: 80,
    shared: requestQueue(10, 100),
    calls: 0,
  };
  const profileFor = (handle: string) => {
    const [user, domain] = handle.split('@');
    return {
      id: `fed-${handle}`,
      username: handle,
      name: { displayName: `${user} on ${domain}` },
      bio: 'A federated account',
      avatar: `https://${domain}/avatars/${user}.png`,
      isFederated: true,
      type: 'federated',
    };
  };
  /** One Oxy call through a queue; unknown handles (`ghost…`) are a 404. */
  const oxyCall = (queue: ReturnType<typeof requestQueue>, handle: string) =>
    queue.run(async () => {
      state.calls += 1;
      await delay(state.latencyMs);
      if (handle.startsWith('ghost')) {
        throw Object.assign(new Error('HTTP 404'), { status: 404 });
      }
      return profileFor(handle);
    });
  return { requestQueue, delay, state, oxyCall };
});

const memory = vi.hoisted(() => ({ redis: undefined as unknown }));

vi.mock('../../utils/redis', async () => {
  const { createMemoryRedis } = await import('../helpers/memoryRedis');
  // `eval` runs the profile read budget's bucket as its script does (a build
  // without that budget never calls it).
  const bucket = { tokens: Number.NaN, at: 0 };
  memory.redis = Object.assign(createMemoryRedis(), {
    eval: async (_script: string, options: { arguments: string[] }) => {
      const { takeToken } = await import('../../services/webshell/profileReadBudget');
      const [capacity, perMs] = options.arguments.map(Number);
      return takeToken(bucket, Date.now(), capacity, perMs) ? 1 : 0;
    },
  });
  return {
    getRedisClient: () => memory.redis,
    closeRedisConnection: async () => undefined,
    reportRedisConnectionFailure: () => undefined,
  };
});

// 1,800 addresses in production: no per-address limit applied.
vi.mock('../../middleware/security', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../middleware/security')>()),
  webShellRateLimiter: (_req: unknown, _res: unknown, next: () => void) => next(),
}));

/**
 * The process's Oxy clients: every namespace call takes a slot of its client's
 * queue. The profile page's own client (`getWebShellProfileClient`) gets a
 * queue of the size `runtime/oxyClient.ts` gives it; a build without that
 * client reads profiles through the shared one.
 */
vi.mock('../../utils/oxyHelpers', async () => {
  const { WEB_SHELL_PROFILE_LANE } = await import('../../runtime/oxyClient');
  const lane = model.requestQueue(
    WEB_SHELL_PROFILE_LANE.maxConcurrentRequests,
    WEB_SHELL_PROFILE_LANE.requestQueueSize,
  );
  const client = (queue: ReturnType<typeof model.requestQueue>) => {
    const users = { byUsername: (handle: string) => model.oxyCall(queue, handle) };
    return { users, withCallOptions: () => ({ users }) };
  };
  return {
    getServiceOxyClient: () => client(model.state.shared),
    getWebShellProfileClient: () => client(lane),
  };
});

import webShellRoutes from '../../routes/webShell.routes';
import { closePostgres, connectPostgres } from '../../db/postgres';

/**
 * The app's document. `WEBSHELL_LOAD_SHELL` names a saved copy of the real one
 * (`curl https://mention.org/explore`, ~50 KB); otherwise a stand-in of the same
 * size and shape: a theme style, an inline script, the entry bundle.
 */
const SHELL = process.env.WEBSHELL_LOAD_SHELL
  ? readFileSync(path.resolve(process.env.WEBSHELL_LOAD_SHELL), 'utf8')
  : '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">' +
    `<style data-bloom-theme-bootstrap>${':root{--background:rgb(227 239 255)}'.repeat(1200)}</style>` +
    '<script>document.documentElement.dataset.theme="light"</script><title>Mention</title></head>' +
    '<body><div id="root"></div><script src="/_expo/static/js/web/entry.js" defer></script></body></html>';

let baseUrl = '';
let server: ReturnType<ReturnType<typeof express>['listen']> | undefined;

beforeAll(async () => {
  if (!RUN) return;
  model.state.latencyMs = OXY_LATENCY_MS;
  await connectPostgres();
  const realFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
    const href = String(url);
    if (href.startsWith(baseUrl)) return realFetch(url, init);
    return new Response(SHELL, { status: 200, headers: { 'content-type': 'text/html' } });
  });
  const app = express();
  app.use('/', webShellRoutes);
  const listening = await new Promise<ReturnType<typeof app.listen>>((resolve) => {
    const started = app.listen(0, '127.0.0.1', () => resolve(started));
  });
  server = listening;
  baseUrl = `http://127.0.0.1:${(listening.address() as AddressInfo).port}`;
});

afterAll(async () => {
  if (!RUN) return;
  await new Promise((resolve) => server?.close(resolve));
  await closePostgres();
});

interface Outcome {
  status: number;
  ms: number;
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

/**
 * Fire `paths`, at most `concurrency` at a time, while the process's OTHER Oxy
 * traffic (feeds, hydration, media) sends `otherPerSecond` calls through the
 * same client. Returns what each side got and the CPU the process spent.
 */
async function burst(
  paths: string[],
  concurrency: number,
  otherPerSecond = 40,
  arrivalsPerSecond?: number,
) {
  const outcomes: Outcome[] = [];
  const other = { ok: 0, refused: 0 };
  let stop = false;
  const otherLoop = (async () => {
    const gap = 1000 / otherPerSecond;
    const pending: Promise<void>[] = [];
    while (!stop) {
      pending.push(
        model.state.shared
          .run(() => model.delay(model.state.latencyMs))
          .then(
            () => {
              other.ok += 1;
            },
            () => {
              other.refused += 1;
            },
          ),
      );
      await model.delay(gap);
    }
    await Promise.all(pending);
  })();

  const cpuStart = process.cpuUsage();
  const started = performance.now();
  const page = async (target: string) => {
    const t0 = performance.now();
    const response = await fetch(`${baseUrl}${target}`, { headers: { accept: 'text/html' } });
    await response.text();
    outcomes.push({ status: response.status, ms: performance.now() - t0 });
  };
  if (arrivalsPerSecond) {
    // Open loop, as a crawler from many addresses: each page starts on time,
    // whether or not the earlier ones have been answered.
    const sent: Promise<void>[] = [];
    for (const target of paths) {
      sent.push(page(target));
      await model.delay(1000 / arrivalsPerSecond);
    }
    await Promise.all(sent);
  } else {
    let next = 0;
    const worker = async () => {
      while (next < paths.length) await page(paths[next++]);
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
  }
  const wallMs = performance.now() - started;
  const cpu = process.cpuUsage(cpuStart);
  stop = true;
  await otherLoop;

  const statuses: Record<number, number> = {};
  for (const { status } of outcomes) statuses[status] = (statuses[status] ?? 0) + 1;
  const latencies = outcomes.map((o) => o.ms).sort((a, b) => a - b);
  return {
    pages: outcomes.length,
    statuses,
    p50: Math.round(percentile(latencies, 0.5)),
    p95: Math.round(percentile(latencies, 0.95)),
    max: Math.round(latencies[latencies.length - 1] ?? 0),
    wallMs: Math.round(wallMs),
    cpuMsPerPage: Number(((cpu.user + cpu.system) / 1000 / outcomes.length).toFixed(2)),
    otherOxyCalls: other,
  };
}

let run = 0;
const handles = (count: number, prefix = 'user') => {
  run += 1;
  return Array.from(
    { length: count },
    (_, i) => `/@${prefix}${run}x${i}@instance${i % 50}.example`,
  );
};

// Always run: the harness's model of the SDK queue is what the numbers rest on.
describe("the load harness's Oxy queue model", () => {
  it('holds the SDK queue to its slots and its waiting room, then refuses', async () => {
    const queue = model.requestQueue(2, 1);
    let running = 0;
    let peak = 0;
    const work = () =>
      queue.run(async () => {
        running += 1;
        peak = Math.max(peak, running);
        await model.delay(5);
        running -= 1;
        return 'done';
      });
    const settled = await Promise.allSettled([work(), work(), work(), work()]);
    expect(peak).toBe(2);
    expect(settled.map((result) => result.status)).toEqual([
      'fulfilled',
      'fulfilled',
      'fulfilled',
      'rejected',
    ]);
    expect((settled[3] as PromiseRejectedResult).reason.message).toBe('Request queue is full');
  });
});

describe.skipIf(!RUN)('web shell: a crawler burst on federated profiles', () => {
  it('reports each scenario', async () => {
    const results: Record<string, unknown> = {};

    // Warm the shell document and the database pool.
    await burst(handles(5, 'warm'), 5, 1);

    // 200 at once, every one a different, never-seen account.
    model.state.calls = 0;
    results['200 concurrent, distinct'] = {
      ...(await burst(handles(200), 200)),
      oxyCalls: model.state.calls,
    };

    // 200 at once on 20 accounts (10 each), cold.
    model.state.calls = 0;
    const twenty = handles(20);
    const repeated = Array.from({ length: 200 }, (_, i) => twenty[i % 20]);
    results['200 concurrent, 20 accounts x10 (cold)'] = {
      ...(await burst(repeated, 200)),
      oxyCalls: model.state.calls,
    };

    // The same 200 again: every page now in the cache.
    model.state.calls = 0;
    results['200 concurrent, 20 accounts x10 (warm)'] = {
      ...(await burst(repeated, 200)),
      oxyCalls: model.state.calls,
    };

    // 200 at once on accounts Oxy does not know.
    model.state.calls = 0;
    results['200 concurrent, unknown accounts'] = {
      ...(await burst(handles(200, 'ghost'), 200)),
      oxyCalls: model.state.calls,
    };

    // The production shape: ~70 new pages a second per process, all distinct, for ~15 s.
    model.state.calls = 0;
    results['open loop, 1,000 distinct at 70/s'] = {
      ...(await burst(handles(1000), 0, 40, 70)),
      oxyCalls: model.state.calls,
    };

    const report = JSON.stringify({ oxyLatencyMs: OXY_LATENCY_MS, results }, null, 2);
    // The suite's setup silences the console; `WEBSHELL_LOAD_OUT` keeps the report.
    if (process.env.WEBSHELL_LOAD_OUT) writeFileSync(process.env.WEBSHELL_LOAD_OUT, report);
    process.stdout.write(`${report}\n`);
    expect(Object.keys(results)).toHaveLength(5);
  }, 300_000);
});
