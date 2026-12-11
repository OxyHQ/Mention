import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The Jetstream consumer against a fake stream: commits reach their collection's
 * handler in order, the cursor is saved only past handled work, a restart
 * resumes from the saved cursor, a dropped connection loses nothing it received,
 * a poison event is dead-lettered after a bounded number of attempts while the
 * rest of its batch is stored and the cursor moves past it, a full queue pauses
 * the stream instead of being dropped, a stream that falls behind live is left
 * for the next instance, and the lag behind live is published and alerted.
 */

import {
  JetstreamConsumer,
  type JetstreamCollectionHandler,
  type JetstreamTransport,
} from '../../../connectors/atproto/jetstream/JetstreamConsumer';
import type { JetstreamCommit } from '../../../connectors/atproto/jetstream/protocol';
import { logger } from '../../../utils/logger';
import { metrics } from '../../../utils/metrics';

const DID = 'did:plc:jetstreamconsumertest00000';
const BASE_MICROS = 1_793_800_000_000_000;

/** A Jetstream v2 commit frame, witnessed `offset` µs after the base time. */
function commitFrame(
  offset: number,
  operation: 'create' | 'delete',
  rkey: string,
  collection = 'app.bsky.feed.post',
): string {
  const micros = BASE_MICROS + offset;
  const seconds = Math.floor(micros / 1_000_000);
  const fraction = String(micros % 1_000_000).padStart(6, '0');
  const witnessedAt = `${new Date(seconds * 1_000).toISOString().slice(0, 19)}.${fraction}Z`;
  return JSON.stringify({
    $type: 'message',
    payload: {
      $type: 'network.bsky.jetstream.subscribeEvents#commit',
      did: DID,
      seq: offset,
      time: witnessedAt,
      witnessedAt,
      rev: '3mzijhlztdt2c',
      operation,
      collection,
      rkey,
      ...(operation === 'create'
        ? { cid: 'bafyrei', record: { $type: collection, text: rkey } }
        : {}),
    },
  });
}

/** A transport that records every connection and lets the test push frames into the open one. */
function fakeTransport() {
  const connections: Array<{
    url: string;
    closed: boolean;
    send(text: string): void;
    drop(): void;
  }> = [];
  const transport: JetstreamTransport = {
    connect(url, events) {
      const connection = {
        url,
        closed: false,
        send: (text: string) => events.onMessage(text),
        drop: () => events.onClose(1006, 'gone'),
      };
      connections.push(connection);
      events.onOpen();
      return {
        close: () => {
          connection.closed = true;
        },
      };
    },
  };
  return { transport, connections };
}

function recordingHandler(
  collection = 'app.bsky.feed.post',
): JetstreamCollectionHandler & { batches: JetstreamCommit[][] } {
  const batches: JetstreamCommit[][] = [];
  return {
    collection,
    batches,
    handle: vi.fn(async (commits: readonly JetstreamCommit[]) => {
      batches.push([...commits]);
    }),
  };
}

function memoryCursors(initial?: number) {
  const store = { value: initial, writes: [] as number[] };
  return {
    store,
    cursors: {
      read: async () => store.value,
      write: async (cursor: number) => {
        store.value = cursor;
        store.writes.push(cursor);
      },
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  metrics.reset();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('JetstreamConsumer', () => {
  it('hands creates and deletes to their handler in order and saves the cursor after', async () => {
    const { transport, connections } = fakeTransport();
    const handler = recordingHandler();
    const { store, cursors } = memoryCursors();
    const consumer = new JetstreamConsumer({
      endpoints: ['wss://jetstream.test'],
      handlers: [handler],
      cursors,
      transport,
      cursorSaveIntervalMs: 0,
    });

    await consumer.start();
    expect(connections[0].url).toBe(
      'wss://jetstream.test/xrpc/network.bsky.jetstream.subscribeEvents?kinds=commit&collections=app.bsky.feed.post',
    );

    connections[0].send(commitFrame(1, 'create', 'one'));
    connections[0].send(commitFrame(2, 'delete', 'zero'));
    connections[0].send('{"$type":"message","payload":{"$type":"something#else"}}');
    await consumer.flush();

    expect(handler.batches).toHaveLength(1);
    expect(handler.batches[0].map((c) => [c.operation, c.uri])).toEqual([
      ['create', `at://${DID}/app.bsky.feed.post/one`],
      ['delete', `at://${DID}/app.bsky.feed.post/zero`],
    ]);
    expect(store.value).toBe(BASE_MICROS + 2);
    await consumer.stop();
  });

  it('moves to the next instance when the stream falls behind live', async () => {
    const { transport, connections } = fakeTransport();
    const { cursors } = memoryCursors();
    const consumer = new JetstreamConsumer({
      endpoints: ['wss://east.test', 'wss://west.test'],
      handlers: [recordingHandler()],
      cursors,
      transport,
      stallWindowMs: 60_000,
      reconnectBaseMs: 10,
    });

    await consumer.start();
    // A trickle: one frame a minute, each one second newer than the last.
    for (let minute = 1; minute <= 2; minute++) {
      connections[0].send(commitFrame(minute * 1_000_000, 'create', `t${minute}`));
      await vi.advanceTimersByTimeAsync(60_000);
    }
    await vi.advanceTimersByTimeAsync(100);

    expect(connections.map((c) => new URL(c.url).host)).toEqual(['east.test', 'west.test']);
    await consumer.stop();
  });

  it('resumes from the saved cursor, and after the newest frame received when the connection drops', async () => {
    const { transport, connections } = fakeTransport();
    const handler = recordingHandler();
    const { store, cursors } = memoryCursors(BASE_MICROS);
    const consumer = new JetstreamConsumer({
      endpoints: ['wss://jetstream.test'],
      handlers: [handler],
      cursors,
      transport,
      cursorSaveIntervalMs: 0,
      reconnectBaseMs: 10,
    });

    await consumer.start();
    expect(new URL(connections[0].url).searchParams.get('cursor')).toBe(String(BASE_MICROS));

    // Received, not handled yet, when the connection drops: kept, not replayed.
    connections[0].send(commitFrame(5, 'create', 'five'));
    connections[0].drop();
    await vi.advanceTimersByTimeAsync(50);
    expect(connections).toHaveLength(2);
    expect(new URL(connections[1].url).searchParams.get('cursor')).toBe(String(BASE_MICROS + 5));

    // Jetstream's cursor is inclusive: the frame it sends again is not queued twice.
    connections[1].send(commitFrame(5, 'create', 'five'));
    connections[1].send(commitFrame(6, 'create', 'six'));
    await consumer.flush();
    expect(handler.batches.map((batch) => batch.map((c) => c.rkey))).toEqual([['five', 'six']]);
    expect(store.value).toBe(BASE_MICROS + 6);
    await consumer.stop();
  });

  describe('a poison event', () => {
    class PoisonError extends Error {
      override name = 'PoisonError';
      code = '21000';
    }

    /** A handler that throws on any batch holding `poison`, and records what it stored. */
    function poisonedHandler(poison: string) {
      const stored: string[] = [];
      const calls: string[][] = [];
      const handler: JetstreamCollectionHandler = {
        collection: 'app.bsky.feed.post',
        handle: vi.fn(async (commits: readonly JetstreamCommit[]) => {
          calls.push(commits.map((c) => c.rkey));
          if (commits.some((c) => c.rkey === poison)) throw new PoisonError('bad event');
          stored.push(...commits.map((c) => c.rkey));
        }),
        skipped: vi.fn(async () => undefined),
      };
      return { handler, stored, calls };
    }

    function consumerWith(handler: JetstreamCollectionHandler, initialCursor?: number) {
      const { transport, connections } = fakeTransport();
      const memory = memoryCursors(initialCursor);
      const consumer = new JetstreamConsumer({
        endpoints: ['wss://jetstream.test'],
        handlers: [handler],
        cursors: memory.cursors,
        transport,
        cursorSaveIntervalMs: 0,
        retryBaseMs: 10,
        retryMaxMs: 10,
        maxEventAttempts: 3,
      });
      return { consumer, connections, store: memory.store };
    }

    async function settle(flushed: Promise<void>): Promise<void> {
      await vi.advanceTimersByTimeAsync(1_000);
      await flushed;
    }

    it('is skipped and dead-lettered, the rest of its batch is stored and the cursor moves past it', async () => {
      const errorLog = vi.spyOn(logger, 'error');
      const { handler, stored } = poisonedHandler('bad');
      const { consumer, connections, store } = consumerWith(handler, BASE_MICROS);
      await consumer.start();

      connections[0].send(commitFrame(1, 'create', 'before'));
      connections[0].send(commitFrame(2, 'create', 'bad'));
      connections[0].send(commitFrame(3, 'create', 'after'));
      await settle(consumer.flush());

      expect(stored).toEqual(['before', 'after']);
      expect(store.value).toBe(BASE_MICROS + 3);
      expect(handler.skipped).toHaveBeenCalledWith([
        expect.objectContaining({ rkey: 'bad', uri: `at://${DID}/app.bsky.feed.post/bad` }),
      ]);
      expect(errorLog).toHaveBeenCalledWith(
        '[jetstream] dead-lettered an event that kept failing',
        expect.objectContaining({
          did: DID,
          collection: 'app.bsky.feed.post',
          rkey: 'bad',
          timeUs: BASE_MICROS + 2,
          errorClass: 'PoisonError.21000',
        }),
      );
      expect(
        metrics.getCounter('jetstream_dead_letter_total', {
          collection: 'app.bsky.feed.post',
          reason: 'PoisonError.21000',
        }),
      ).toBe(1);

      // The stream goes on: later events are handled as a whole batch again.
      connections[0].send(commitFrame(4, 'create', 'later'));
      await consumer.flush();
      expect(stored).toEqual(['before', 'after', 'later']);
      expect(store.value).toBe(BASE_MICROS + 4);
      await consumer.stop();
    });

    it('that keeps failing is tried a bounded number of times, never by replaying the stream', async () => {
      const { handler, calls } = poisonedHandler('bad');
      const { consumer, connections, store } = consumerWith(handler, BASE_MICROS);
      await consumer.start();

      connections[0].send(commitFrame(1, 'create', 'bad'));
      await settle(consumer.flush());
      // A minute later nothing has run again.
      await vi.advanceTimersByTimeAsync(60_000);

      // The batch once, then the event alone `maxEventAttempts` times.
      expect(calls).toEqual([['bad'], ['bad'], ['bad'], ['bad']]);
      expect(connections).toHaveLength(1);
      expect(store.value).toBe(BASE_MICROS + 1);
      await consumer.stop();
    });

    it('that passes on a retry is stored, not dead-lettered', async () => {
      const { handler, stored } = poisonedHandler('flaky');
      vi.mocked(handler.handle)
        .mockRejectedValueOnce(new Error('appview down'))
        .mockRejectedValueOnce(new Error('appview down'));
      vi.mocked(handler.handle).mockImplementation(async (commits) => {
        stored.push(...commits.map((c) => c.rkey));
      });
      const { consumer, connections, store } = consumerWith(handler, BASE_MICROS);
      await consumer.start();

      connections[0].send(commitFrame(1, 'create', 'flaky'));
      await settle(consumer.flush());

      expect(stored).toEqual(['flaky']);
      expect(handler.skipped).not.toHaveBeenCalled();
      expect(metrics.getSeries('jetstream_dead_letter_total')).toEqual([]);
      expect(store.value).toBe(BASE_MICROS + 1);
      await consumer.stop();
    });
  });

  it('pauses a full queue instead of dropping it, and resumes after it at once', async () => {
    const { transport, connections } = fakeTransport();
    const handler = recordingHandler();
    let release: () => void = () => undefined;
    vi.mocked(handler.handle).mockImplementationOnce(
      (commits) =>
        new Promise<void>((resolve) => {
          handler.batches.push([...commits]);
          release = resolve;
        }),
    );
    const { store, cursors } = memoryCursors(BASE_MICROS);
    const consumer = new JetstreamConsumer({
      endpoints: ['wss://east.test', 'wss://west.test'],
      handlers: [handler],
      cursors,
      transport,
      cursorSaveIntervalMs: 0,
      maxPendingCommits: 3,
      reconnectBaseMs: 60_000,
    });
    await consumer.start();

    connections[0].send(commitFrame(1, 'create', 'one'));
    const slow = consumer.flush();
    // The handler is slow; the queue fills while it works.
    for (let n = 2; n <= 4; n++) connections[0].send(commitFrame(n, 'create', `n${n}`));
    expect(connections[0].closed).toBe(true);
    // Paused: what arrives on the old connection is not read.
    connections[0].send(commitFrame(5, 'create', 'late'));

    release();
    await slow;
    await vi.advanceTimersByTimeAsync(0);

    expect(handler.batches.map((batch) => batch.map((c) => c.rkey))).toEqual([
      ['one'],
      ['n2', 'n3', 'n4'],
    ]);
    expect(store.value).toBe(BASE_MICROS + 4);
    // Resumed at once (no 60 s backoff), on the same instance, after the queue.
    expect(connections).toHaveLength(2);
    expect(new URL(connections[1].url).host).toBe('east.test');
    expect(new URL(connections[1].url).searchParams.get('cursor')).toBe(String(BASE_MICROS + 4));
    expect(metrics.getCounter('jetstream_reconnect_total', { reason: 'backpressure' })).toBe(1);
    await consumer.stop();
  });

  it('reports how far it is behind live, and alerts while that is too far', async () => {
    const errorLog = vi.spyOn(logger, 'error');
    const infoLog = vi.spyOn(logger, 'info');
    const { transport, connections } = fakeTransport();
    const handler = recordingHandler();
    const { cursors } = memoryCursors(BASE_MICROS);
    // Ten minutes after the saved cursor: the stream is stuck there.
    vi.setSystemTime(BASE_MICROS / 1_000 + 10 * 60_000);
    const consumer = new JetstreamConsumer({
      endpoints: ['wss://jetstream.test'],
      handlers: [handler],
      cursors,
      transport,
      cursorSaveIntervalMs: 0,
      maxLagMs: 5 * 60_000,
    });
    await consumer.start();

    await vi.advanceTimersByTimeAsync(1_000);
    expect(metrics.getGauge('jetstream_lag_seconds')).toBe(601);
    expect(errorLog).toHaveBeenCalledWith(
      '[jetstream] ingestion is behind live',
      expect.objectContaining({ lagMs: 601_000, handledTimeUs: BASE_MICROS }),
    );
    // Once a minute, not once a tick.
    await vi.advanceTimersByTimeAsync(30_000);
    expect(errorLog).toHaveBeenCalledTimes(1);

    // Live again: the gauge drops and the recovery is said once.
    const live = Date.now() * 1_000 - BASE_MICROS;
    connections[0].send(commitFrame(live, 'create', 'live'));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(metrics.getGauge('jetstream_lag_seconds')).toBeLessThan(5);
    expect(infoLog).toHaveBeenCalledWith('[jetstream] caught up with live', expect.anything());
    await consumer.stop();
  });
});
