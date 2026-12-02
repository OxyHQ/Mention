import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { Server as SocketIOServer } from 'socket.io';
import { io as connectClient, type Socket as ClientSocket } from 'socket.io-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ARM_AFTER_CHECKS,
  type ClosableConnection,
  collectConnections,
  createDrainWatch,
  DEREGISTRATION_DELAY_MS,
  DRAIN_CLOSE_MARGIN_MS,
  DRAIN_SILENCE_MS,
  SHUTDOWN_CLOSE_SPREAD_MS,
  spreadCloses,
} from '../../runtime/socketDrain';

const ELB = 'ELB-HealthChecker/2.0';

function fakeConnections(count: number) {
  const closedAt: number[] = [];
  const connections: ClosableConnection[] = Array.from({ length: count }, () => ({
    close: () => closedAt.push(Date.now()),
  }));
  return { connections, closedAt };
}

describe('spreadCloses', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });
  afterEach(() => vi.useRealTimers());

  it('closes every connection within the window, spread across it', async () => {
    const { connections, closedAt } = fakeConnections(200);
    const spread = spreadCloses(connections, 10_000);
    expect(spread.scheduled).toBe(200);

    await vi.advanceTimersByTimeAsync(10_000);
    await spread.settled;
    expect(closedAt).toHaveLength(200);
    expect(Math.max(...closedAt)).toBeLessThanOrEqual(10_000);
    // Not all in the same second: the point of the exercise.
    const perSecond = new Map<number, number>();
    for (const at of closedAt)
      perSecond.set(Math.floor(at / 1000), (perSecond.get(Math.floor(at / 1000)) ?? 0) + 1);
    expect(perSecond.size).toBeGreaterThanOrEqual(8);
    expect(Math.max(...perSecond.values())).toBeLessThan(60);
  });

  it('never schedules past the window, even when random returns its maximum', async () => {
    const { connections, closedAt } = fakeConnections(3);
    spreadCloses(connections, SHUTDOWN_CLOSE_SPREAD_MS, { random: () => 0.999_999 });
    await vi.advanceTimersByTimeAsync(SHUTDOWN_CLOSE_SPREAD_MS);
    expect(closedAt).toHaveLength(3);
    expect(Math.max(...closedAt)).toBeLessThanOrEqual(SHUTDOWN_CLOSE_SPREAD_MS);
  });

  it('settles at once with nothing to close', async () => {
    const spread = spreadCloses([], SHUTDOWN_CLOSE_SPREAD_MS);
    await expect(spread.settled).resolves.toBeUndefined();
  });

  it('closes immediately when the window has already passed', async () => {
    const { connections, closedAt } = fakeConnections(2);
    spreadCloses(connections, -5_000);
    await vi.advanceTimersByTimeAsync(0);
    expect(closedAt).toEqual([0, 0]);
  });

  it('cancel stops the closes not yet made', async () => {
    const { connections, closedAt } = fakeConnections(10);
    let call = 0;
    const spread = spreadCloses(connections, 10_000, { random: () => (call++ % 10) / 10 });
    await vi.advanceTimersByTimeAsync(4_500);
    expect(closedAt).toHaveLength(5);
    spread.cancel();
    await spread.settled;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(closedAt).toHaveLength(5);
  });
});

describe('collectConnections', () => {
  it('counts a client once across the namespaces it joined', () => {
    const a = { close: vi.fn() };
    const b = { close: vi.fn() };
    const root = { sockets: new Map([['1', { conn: a }]]) };
    const notifications = {
      sockets: new Map([
        ['2', { conn: a }],
        ['3', { conn: b }],
      ]),
    };
    expect(collectConnections([root, notifications])).toEqual([a, b]);
  });
});

describe('createDrainWatch', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
  });
  afterEach(() => vi.useRealTimers());

  function watchWith(count: number) {
    const { connections, closedAt } = fakeConnections(count);
    const watch = createDrainWatch({ connections: () => connections });
    return { watch, closedAt };
  }

  function healthChecks(watch: ReturnType<typeof createDrainWatch>, count: number) {
    for (let i = 0; i < count; i += 1) {
      watch.observeHealthCheck(ELB);
      vi.advanceTimersByTime(4_000);
    }
  }

  it('never arms without the load balancer, so local runs and workers never drain', () => {
    const { watch } = watchWith(5);
    for (let i = 0; i < 10; i += 1) watch.observeHealthCheck('Wget');
    vi.advanceTimersByTime(DRAIN_SILENCE_MS * 3);
    watch.check();
    expect(watch.draining).toBe(false);
  });

  it('needs a few checks before it arms', () => {
    const { watch } = watchWith(5);
    healthChecks(watch, ARM_AFTER_CHECKS - 1);
    vi.advanceTimersByTime(DRAIN_SILENCE_MS * 3);
    watch.check();
    expect(watch.draining).toBe(false);
  });

  it('stays quiet while checks keep arriving', () => {
    const { watch } = watchWith(5);
    healthChecks(watch, 30);
    watch.check();
    expect(watch.draining).toBe(false);
  });

  it('spreads the closes once checks stop, finishing before the ALB would cut them', async () => {
    const { watch, closedAt } = watchWith(100);
    healthChecks(watch, 5);
    watch.observeHealthCheck(ELB);
    const lastCheckAt = Date.now();

    vi.advanceTimersByTime(DRAIN_SILENCE_MS - 1);
    watch.check();
    expect(watch.draining).toBe(false);

    vi.advanceTimersByTime(2_000);
    watch.check();
    expect(watch.draining).toBe(true);

    await vi.advanceTimersByTimeAsync(DEREGISTRATION_DELAY_MS);
    expect(closedAt).toHaveLength(100);
    const cutAt = lastCheckAt + DEREGISTRATION_DELAY_MS;
    expect(Math.max(...closedAt)).toBeLessThanOrEqual(cutAt - DRAIN_CLOSE_MARGIN_MS);
    // Spread over the time left, not dropped at once.
    expect(Math.max(...closedAt) - Math.min(...closedAt)).toBeGreaterThan(20_000);
  });

  it('cancels the remaining closes if health checks come back', async () => {
    const { watch, closedAt } = watchWith(100);
    healthChecks(watch, 5);
    vi.advanceTimersByTime(DRAIN_SILENCE_MS + 1);
    watch.check();
    await vi.advanceTimersByTimeAsync(3_000);
    const closedBeforeResume = closedAt.length;
    expect(closedBeforeResume).toBeLessThan(100);

    watch.observeHealthCheck(ELB);
    expect(watch.draining).toBe(false);
    await vi.advanceTimersByTimeAsync(DEREGISTRATION_DELAY_MS);
    expect(closedAt).toHaveLength(closedBeforeResume);
  });

  it('stop cancels a drain in progress (shutdown takes over)', async () => {
    const { watch, closedAt } = watchWith(50);
    healthChecks(watch, 5);
    vi.advanceTimersByTime(DRAIN_SILENCE_MS + 1);
    watch.check();
    watch.stop();
    await vi.advanceTimersByTimeAsync(DEREGISTRATION_DELAY_MS);
    expect(closedAt.length).toBeLessThan(50);
    watch.check();
    expect(watch.draining).toBe(false);
  });
});

/**
 * The close is made on the engine.io connection on purpose: the client reads it
 * as a transport close and reconnects by itself. A Socket.IO `disconnect()`
 * would read as "io server disconnect", after which the client does NOT retry.
 */
describe('a drained connection reconnects on its own', () => {
  let httpServer: http.Server;
  let io: SocketIOServer;
  let client: ClientSocket | undefined;

  beforeEach(async () => {
    httpServer = http.createServer();
    io = new SocketIOServer(httpServer, { transports: ['websocket'] });
    await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  });

  afterEach(async () => {
    client?.close();
    await new Promise<void>((resolve) => io.close(() => resolve()));
  });

  it('sees a transport close and connects again', async () => {
    const { port } = httpServer.address() as AddressInfo;
    client = connectClient(`http://127.0.0.1:${port}/notifications`, {
      transports: ['websocket'],
      reconnectionDelay: 10,
      reconnectionDelayMax: 20,
    });
    io.of('/notifications');
    await new Promise<void>((resolve) => client?.once('connect', () => resolve()));

    const reason = new Promise<string>((resolve) => client?.once('disconnect', resolve));
    const managerReconnected = new Promise<void>((resolve) =>
      client?.io.once('reconnect', () => resolve()),
    );
    const reconnected = reason.then(
      () => new Promise<void>((resolve) => client?.once('connect', () => resolve())),
    );
    const connections = collectConnections([io.of('/'), io.of('/notifications')]);
    expect(connections).toHaveLength(1);
    await spreadCloses(connections, 0).settled;

    expect(await reason).toBe('transport close');
    await Promise.all([managerReconnected, reconnected]);
    expect(client.connected).toBe(true);
  });
});
