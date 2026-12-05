/**
 * The feed bench's network (`EXPO_PUBLIC_BLOOM_FIXTURE=feed`), installed by `benchBoot` before
 * any other module of the app runs, and only in that build.
 *
 * JS reaches no network. `fetch` answers the few reads the seeded home feed makes from
 * `feedFixture` (its pages, the trends, and the cards' Mention, Homiio, Vibbr and Syra lookups)
 * and refuses everything else; `XMLHttpRequest` and `WebSocket` refuse every request. A refusal is
 * logged once per host as `BLOOM_BENCH net-blocked <host>` and each feed page the first time it is
 * served as `BLOOM_BENCH feed-page <n>`, so a run shows it stayed offline and when the rows arrived.
 *
 * It imports nothing from the app but the fixture, so requiring it first changes no other module's
 * order.
 */
import { answerBenchRequest } from './feedFixture';

function urlOf(input: unknown): string {
  if (typeof input === 'string') return input;
  if (input && typeof input === 'object') {
    if ('url' in input && typeof (input as { url: unknown }).url === 'string') {
      return (input as { url: string }).url;
    }
    if ('href' in input && typeof (input as { href: unknown }).href === 'string') {
      return (input as { href: string }).href;
    }
  }
  return String(input ?? '');
}

function hostOf(url: string): string {
  const match = /^[a-z]+:\/\/([^/?#]+)/i.exec(url);
  return match?.[1] ?? url.slice(0, 40);
}

const reported = new Set<string>();
function refuse(url: string): Error {
  const host = hostOf(url);
  if (!reported.has(host)) {
    reported.add(host);
    console.log(`BLOOM_BENCH net-blocked ${host}`);
  }
  return new Error(`feed bench: no network (${host})`);
}

const servedPages = new Set<number>();

/** The bench's `fetch`: a seeded answer for the feed's own reads, a refusal for anything else. */
export function benchFetch(input: unknown, init?: { method?: string; body?: unknown }) {
  const url = urlOf(input);
  const method =
    init?.method ??
    (input && typeof input === 'object' && 'method' in input
      ? String((input as { method: unknown }).method)
      : 'GET');
  const answer = answerBenchRequest(method, url, init?.body);
  if (!answer) return Promise.reject(refuse(url));
  if (answer.page !== undefined && !servedPages.has(answer.page)) {
    servedPages.add(answer.page);
    console.log(`BLOOM_BENCH feed-page ${answer.page}`);
  }
  return Promise.resolve(
    new Response(JSON.stringify(answer.body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  );
}

/** A socket that never opens: closed, its error and close reported once the caller subscribed. */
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
    const error = refuse(urlOf(url));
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

export function installFeedBenchNetwork(): void {
  const scope = globalThis as unknown as {
    fetch?: unknown;
    XMLHttpRequest?: { prototype: { open: (...args: unknown[]) => void } };
    WebSocket?: unknown;
  };
  scope.fetch = benchFetch;
  if (scope.XMLHttpRequest) {
    scope.XMLHttpRequest.prototype.open = (_method: unknown, url: unknown) => {
      throw refuse(urlOf(url));
    };
  }
  scope.WebSocket = RefusedSocket;
}
