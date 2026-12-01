import { afterEach, describe, expect, it } from 'bun:test';
import {
  WEB_SHELL_PROFILE_LANE,
  clearRuntimeOxyClient,
  getRuntimeOxyClient,
  getWebShellProfileOxyClient,
  setRuntimeOxyClient,
} from '../runtime/oxyClient';
import {
  clearRuntimeSocketServer,
  getRuntimeSocketServer,
  setRuntimeSocketServer,
} from '../runtime/socketServer';

afterEach(() => {
  clearRuntimeOxyClient();
  clearRuntimeSocketServer();
});

describe('runtime service seams', () => {
  it('returns the explicitly registered Oxy client without booting the server', () => {
    const client = { getUserById: async () => ({ id: 'u1' }) };
    setRuntimeOxyClient(client as never);

    expect(getRuntimeOxyClient()).toBe(client);
  });

  it('gives the profile page a client of its own, whose request queue no other call waits in', () => {
    const queueOf = (client: unknown) =>
      (client as { http: { requestQueue: { maxConcurrent: number; maxQueueSize: number } } }).http
        .requestQueue;

    const lane = getWebShellProfileOxyClient();
    expect(getWebShellProfileOxyClient()).toBe(lane);
    expect(lane).not.toBe(getRuntimeOxyClient());
    expect(queueOf(lane)).not.toBe(queueOf(getRuntimeOxyClient()));
    expect(queueOf(lane)).toMatchObject({
      maxConcurrent: WEB_SHELL_PROFILE_LANE.maxConcurrentRequests,
      maxQueueSize: WEB_SHELL_PROFILE_LANE.requestQueueSize,
    });

    clearRuntimeOxyClient();
    expect(getWebShellProfileOxyClient()).not.toBe(lane);
  });

  it('only clears the Socket.IO server owned by the caller', () => {
    const first = { emit: () => undefined };
    const second = { emit: () => undefined };

    setRuntimeSocketServer(first as never);
    clearRuntimeSocketServer(second as never);
    expect(getRuntimeSocketServer()).toBe(first);

    clearRuntimeSocketServer(first as never);
    expect(getRuntimeSocketServer()).toBeUndefined();
  });
});
