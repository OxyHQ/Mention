import { Manager } from 'socket.io-client';
import {
  RECONNECT_BASE_DELAY_MAX_MS,
  RECONNECT_BASE_DELAY_MIN_MS,
  RECONNECT_DELAY_MAX_MS,
  RECONNECT_RANDOMIZATION_FACTOR,
  socketReconnectOptions,
} from '../socketReconnect';

/** The delay Socket.IO's own backoff picks for this Manager's next retry. */
function nextRetryDelay(manager: Manager): number {
  return (manager as unknown as { backoff: { duration(): number } }).backoff.duration();
}

function busiestSecond(delays: number[]): number {
  const perSecond = new Map<number, number>();
  for (const ms of delays) {
    const second = Math.floor(ms / 1_000);
    perSecond.set(second, (perSecond.get(second) ?? 0) + 1);
  }
  return Math.max(...perSecond.values());
}

function manager(options: Partial<ReturnType<typeof socketReconnectOptions>> = {}) {
  return new Manager('http://127.0.0.1:9', { autoConnect: false, ...options });
}

describe('socketReconnectOptions', () => {
  it('draws the base delay from 1 to 5 s and backs off to 30 s, randomized by half', () => {
    expect(socketReconnectOptions(() => 0)).toEqual({
      reconnection: true,
      reconnectionAttempts: Number.POSITIVE_INFINITY,
      reconnectionDelay: RECONNECT_BASE_DELAY_MIN_MS,
      reconnectionDelayMax: RECONNECT_DELAY_MAX_MS,
      randomizationFactor: RECONNECT_RANDOMIZATION_FACTOR,
    });
    expect(socketReconnectOptions(() => 1).reconnectionDelay).toBe(RECONNECT_BASE_DELAY_MAX_MS);
    expect(socketReconnectOptions(() => 0.5).reconnectionDelay).toBe(3_000);
    expect(RECONNECT_BASE_DELAY_MIN_MS).toBe(1_000);
    expect(RECONNECT_BASE_DELAY_MAX_MS).toBe(5_000);
    expect(RECONNECT_DELAY_MAX_MS).toBe(30_000);
    expect(RECONNECT_RANDOMIZATION_FACTOR).toBe(0.5);
  });

  it('is applied by a real Socket.IO Manager', () => {
    const m = manager(socketReconnectOptions(() => 0.25));
    expect(m.reconnection()).toBe(true);
    expect(m.reconnectionAttempts()).toBe(Number.POSITIVE_INFINITY);
    expect(m.reconnectionDelay()).toBe(2_000);
    expect(m.reconnectionDelayMax()).toBe(RECONNECT_DELAY_MAX_MS);
    expect(m.randomizationFactor()).toBe(RECONNECT_RANDOMIZATION_FACTOR);
  });

  /**
   * The deploy case: every client's socket drops in the same second. With
   * Socket.IO's defaults their first retries land within one second of each
   * other; with these they spread over seven.
   */
  it('spreads the first retry of many clients over seconds, not one second', () => {
    const clients = 2_000;
    const seconds = (delays: number[]) => new Set(delays.map((ms) => Math.floor(ms / 1_000)));

    const defaults = Array.from({ length: clients }, () => nextRetryDelay(manager()));
    expect(Math.min(...defaults)).toBeGreaterThanOrEqual(500);
    expect(Math.max(...defaults)).toBeLessThanOrEqual(1_500);
    expect(seconds(defaults).size).toBeLessThanOrEqual(2);

    const jittered = Array.from({ length: clients }, () =>
      nextRetryDelay(manager(socketReconnectOptions())),
    );
    expect(Math.min(...jittered)).toBeGreaterThanOrEqual(500);
    expect(Math.max(...jittered)).toBeLessThanOrEqual(7_500);
    expect(seconds(jittered).size).toBeGreaterThanOrEqual(7);
    // The busiest second: half the audience or more with the defaults, under a
    // third with the jitter.
    expect(busiestSecond(defaults)).toBeGreaterThanOrEqual(clients / 2);
    expect(busiestSecond(jittered)).toBeLessThan(clients / 3);
  });

  it('backs off exponentially and never waits longer than the cap', () => {
    const m = manager(socketReconnectOptions(() => 1));
    const delays = Array.from({ length: 12 }, () => nextRetryDelay(m));
    expect(Math.max(...delays)).toBeLessThanOrEqual(RECONNECT_DELAY_MAX_MS);
    expect(delays.at(-1)).toBe(RECONNECT_DELAY_MAX_MS);
  });
});
