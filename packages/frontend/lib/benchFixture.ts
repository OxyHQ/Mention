/**
 * The bench builds (Bloom ADR 0003, P4): `EXPO_PUBLIC_BLOOM_FIXTURE=1` draws Notifications from a
 * seeded file (`components/bench/NotificationsBench`), and `=videos` opens the app's Videos tab on
 * seeded reels (`components/bench/videosFixture`), with no sign-in and no network, under their own
 * app id (`m1/bin/fixture-build.sh`). Inlined at bundle time: every other build drops all of it.
 *
 * In that build, JS reaches no network at all: `fetch`, `XMLHttpRequest` and `WebSocket` refuse
 * every request, and each refusal is logged once per host as `BLOOM_BENCH net-blocked <host>`, so
 * a run can show it stayed offline. Imported first by the root layout, before anything that reads
 * at module scope (the home feed's boot read).
 */
import { BENCH_FIXTURE, BENCH_VIDEOS } from '@/config';

export { BENCH_FIXTURE, BENCH_VIDEOS };

function hostOf(url: unknown): string {
  const text = String(url ?? '');
  const match = /^[a-z]+:\/\/([^/?#]+)/i.exec(text);
  return match?.[1] ?? text.slice(0, 40);
}

const reported = new Set<string>();
function refuse(url: unknown): Error {
  const host = hostOf(url);
  if (!reported.has(host)) {
    reported.add(host);
    console.log(`BLOOM_BENCH net-blocked ${host}`);
  }
  return new Error(`bench fixture: no network (${host})`);
}

function installNetworkBlock(): void {
  const scope = globalThis as unknown as {
    fetch?: unknown;
    XMLHttpRequest?: { prototype: { open: (...args: unknown[]) => void } };
    WebSocket?: unknown;
  };
  scope.fetch = (input: unknown) => {
    const url =
      typeof input === 'object' && input && 'url' in input ? (input as { url: string }).url : input;
    return Promise.reject(refuse(url));
  };
  if (scope.XMLHttpRequest) {
    scope.XMLHttpRequest.prototype.open = (_method: unknown, url: unknown) => {
      throw refuse(url);
    };
  }
  /** A socket that never opens: closed, with its error and close reported after the caller subscribed. */
  class RefusedSocket {
    static readonly CONNECTING = 0;
    static readonly OPEN = 1;
    static readonly CLOSING = 2;
    static readonly CLOSED = 3;
    readyState = 3;
    onopen: (() => void) | null = null;
    onerror: ((event: { message: string }) => void) | null = null;
    onclose: ((event: { code: number; reason: string }) => void) | null = null;
    onmessage: (() => void) | null = null;
    constructor(url: unknown) {
      const error = refuse(url);
      setTimeout(() => {
        this.onerror?.({ message: error.message });
        this.onclose?.({ code: 1006, reason: error.message });
      }, 0);
    }
    send(): void {}
    close(): void {}
    addEventListener(): void {}
    removeEventListener(): void {}
  }
  scope.WebSocket = RefusedSocket;
}

if (BENCH_FIXTURE) installNetworkBlock();
