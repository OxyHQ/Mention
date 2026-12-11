/**
 * A long-running Jetstream subscription that feeds record commits to collection
 * handlers in batches and keeps a durable resume cursor.
 *
 * ## One connection, filtered by collection, never by account
 *
 * It subscribes to the union of its handlers' collections and filters accounts
 * itself. Jetstream can filter by `dids` server-side, but the public instances
 * sit behind a proxy that refuses a request line over about 8 KB (measured:
 * 414 at ~215 DIDs), so a DID filter caps a connection at ~200 accounts, not
 * the 10,000 the lexicon allows. A DID-filtered design would need dozens of
 * connections, re-sharding and a reconnect on every follow. And the handlers
 * that are coming next cannot be expressed as a DID filter at all: a like or a
 * follow is relevant when its SUBJECT is ours, and its author can be anyone.
 * The full post stream is ~70 events/s (~65 KB/s), which is cheap to read and
 * discard.
 *
 * ## The cursor only covers work that is done, and always moves
 *
 * Frames are parsed as they arrive; commits for a handled collection are queued
 * and handed to the handlers every `flushIntervalMs`, in stream order, grouped
 * by collection, the handlers called in the order they were given. After a
 * batch has been handled, the cursor of the newest frame received before the
 * batch was taken is the resume position, saved at most every
 * `cursorSaveIntervalMs` and on stop.
 *
 * One event can never hold the stream. A handler that throws on a batch is
 * called again one commit at a time, so the rest of the batch is stored; a
 * commit that still throws is retried in place with a backoff, up to
 * `maxEventAttempts` attempts, and then dead-lettered: logged as an error with
 * its did, collection, rkey and `time_us`, counted in
 * `jetstream_dead_letter_total`, offered to the handler's `skipped` hook, and
 * passed. Until 2026-12 a throw dropped the connection and replayed the batch
 * from the last cursor, without a bound: an event that always fails (a follow
 * batch holding the same edge twice failed its `ON CONFLICT` write every time)
 * replayed forever and the cursor never moved again.
 *
 * Nothing received is ever thrown away. A queue that reaches
 * `maxPendingCommits` pauses the stream (closes the connection) until it is
 * handled, and resumes after the newest frame received, at once and on the same
 * instance; a dropped connection resumes there too. Until 2026-12 both dropped
 * the queue and replayed it after an exponential backoff that never reset, so
 * a stream that fell more than a minute behind (a deploy, an outage) advanced
 * a few seconds of stream time a minute and never caught up.
 *
 * Reconnects after a close or a stall back off exponentially (`reconnect*`
 * options), reset once a connection has stayed up, and move to the next of the
 * `endpoints` each time, so one degraded Jetstream instance is left behind (the
 * timestamp cursor is valid on every instance).
 *
 * ## A stream that falls behind live is a dead stream
 *
 * A Jetstream instance can stay connected while delivering a trickle of old
 * events (seen on us-east, 2026-11-04: 1 event/s against 50/s on us-west, then
 * nothing). Silence alone does not catch that, so the watchdog asks a stronger
 * question every `stallWindowMs`: did the stream's own clock (the newest
 * `witnessedAt` received) advance by at least half the wall-clock time that
 * passed? A live tail advances one-for-one and a replay faster; a stream that
 * cannot keep pace with real time will never catch up, and is reconnected
 * elsewhere. The post collection is always subscribed, so a healthy stream is
 * never quiet for minutes.
 *
 * Whatever the cause, how far the handled cursor is behind live is published
 * every tick as `jetstream_lag_seconds`, and past `maxLagMs` (the lag at which
 * `health.ts` calls the stream unhealthy) an error is logged once a minute
 * until it catches up.
 */

import { logger } from '../../../utils/logger';
import { metrics } from '../../../utils/metrics';
import { type JetstreamCommit, parseFrame, subscribeUrl } from './protocol';
import { backoffDelayMs } from '../../../utils/backoff';

/**
 * A handler for one record collection. It receives every commit of that
 * collection — creates, updates and deletes, from every account — in stream
 * order, and decides itself which are relevant. Delivery is at-least-once, so a
 * handler must be idempotent on `commit.uri`. Throwing makes the consumer
 * retry the commits one at a time, a few times; a handler should throw only for
 * a failure that may pass.
 */
export interface JetstreamCollectionHandler {
  /** The record collection's NSID, e.g. `app.bsky.feed.post`. */
  readonly collection: string;
  handle(commits: readonly JetstreamCommit[]): Promise<void>;
  /**
   * The commits given up on after every attempt failed (dead-lettered), so the
   * handler can leave a way back for them. Best-effort: a throw is logged.
   */
  skipped?(commits: readonly JetstreamCommit[]): Promise<void>;
}

/** The durable resume position. */
export interface JetstreamCursorStore {
  read(): Promise<number | undefined>;
  write(cursor: number): Promise<void>;
}

/** A WebSocket, reduced to what the consumer uses (injected by tests). */
export interface JetstreamTransport {
  connect(
    url: string,
    events: {
      onOpen(): void;
      onMessage(text: string): void;
      onClose(code: number, reason: string): void;
    },
  ): { close(): void };
}

/** The runtime's WHATWG WebSocket (Bun, Node ≥ 22). */
export const webSocketTransport: JetstreamTransport = {
  connect(url, events) {
    const socket = new WebSocket(url);
    socket.onopen = () => events.onOpen();
    socket.onmessage = (event) => {
      if (typeof event.data === 'string') events.onMessage(event.data);
    };
    // Every error is followed by a close, which is where reconnecting happens.
    socket.onerror = () => undefined;
    socket.onclose = (event) => events.onClose(event.code, event.reason);
    return { close: () => socket.close() };
  },
};

export interface JetstreamConsumerOptions {
  /** Jetstream v2 origins, tried in order and rotated on every reconnect. */
  endpoints: readonly string[];
  handlers: readonly JetstreamCollectionHandler[];
  cursors: JetstreamCursorStore;
  transport?: JetstreamTransport;
  flushIntervalMs?: number;
  cursorSaveIntervalMs?: number;
  maxPendingCommits?: number;
  stallWindowMs?: number;
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  /** Attempts one commit gets, alone, before it is dead-lettered. */
  maxEventAttempts?: number;
  /** The backoff between those attempts. */
  retryBaseMs?: number;
  retryMaxMs?: number;
  /** A handled cursor further behind live than this is an alert. */
  maxLagMs?: number;
}

const DEFAULTS = {
  flushIntervalMs: 1_000,
  cursorSaveIntervalMs: 5_000,
  // About a minute of the four subscribed collections (~500 commits/s).
  maxPendingCommits: 30_000,
  stallWindowMs: 2 * 60_000,
  reconnectBaseMs: 1_000,
  reconnectMaxMs: 60_000,
  // 2 + 4 + 8 + 16 s: a blip of the AppView, Oxy or the database passes; an
  // event that fails for half a minute alone is not going to pass.
  maxEventAttempts: 5,
  retryBaseMs: 2_000,
  retryMaxMs: 30_000,
  maxLagMs: 5 * 60_000,
};

/** How long {@link JetstreamConsumer.stop} waits for an in-flight batch. */
const STOP_DRAIN_MS = 5_000;

/** A connection that stayed up this long resets the reconnect backoff. */
const STABLE_CONNECTION_MS = 60_000;

/** How often the behind-live error is repeated while it lasts. */
const LAG_ALERT_EVERY_MS = 60_000;

/** The batch stopped part-way because the consumer is stopping: the cursor stays. */
class StoppedError extends Error {}

/** The error's class, and its SQLSTATE when it is a database error, e.g. `PostgresError.21000`. */
export function errorClass(error: unknown): string {
  if (!(error instanceof Error)) return typeof error;
  const cause = (error as { cause?: unknown }).cause;
  const code =
    (error as { code?: unknown }).code ??
    (cause && typeof cause === 'object' ? (cause as { code?: unknown }).code : undefined);
  const name = error.name && error.name !== 'Error' ? error.name : error.constructor.name;
  return typeof code === 'string' && code.length > 0 ? `${name}.${code}` : name;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** One commit, as the dedupe at a resume point compares it. */
function commitKey(commit: JetstreamCommit): string {
  return `${commit.cursor} ${commit.operation} ${commit.uri} ${commit.cid ?? ''}`;
}

export class JetstreamConsumer {
  private readonly handlers: ReadonlyMap<string, JetstreamCollectionHandler>;
  private readonly options: typeof DEFAULTS & JetstreamConsumerOptions;
  private readonly transport: JetstreamTransport;

  private running = false;
  private connection: { close(): void } | undefined;
  /** Bumped per connection, so a late event from a closed one is ignored. */
  private generation = 0;
  private openedAt: number | undefined;
  private endpointIndex = 0;
  /** Where the stream's clock stood at the start of the current stall window. */
  private stallCheck: { at: number; cursor: number | undefined } = { at: 0, cursor: undefined };
  private reconnectAttempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private flushTimer: ReturnType<typeof setInterval> | undefined;
  /** The stream is closed until the queue is handled (backpressure). */
  private paused = false;

  private pending: JetstreamCommit[] = [];
  /** The newest frame received: everything up to here is queued or for no handler. */
  private receivedCursor: number | undefined;
  /**
   * The commits at the cursor a connection resumed from, which Jetstream sends
   * again (its cursor is inclusive) while they may still be queued.
   */
  private resumeBoundary: { cursor: number; keys: Set<string> } | undefined;
  /** Everything up to here has been handled. */
  private handledCursor: number | undefined;
  private savedCursor: number | undefined;
  private savedAt = 0;
  private flushing: Promise<void> | undefined;
  private lagAlertAt: number | undefined;

  constructor(options: JetstreamConsumerOptions) {
    const handlers = new Map<string, JetstreamCollectionHandler>();
    for (const handler of options.handlers) {
      if (handlers.has(handler.collection)) {
        throw new Error(`Two Jetstream handlers for ${handler.collection}`);
      }
      handlers.set(handler.collection, handler);
    }
    this.handlers = handlers;
    this.options = { ...DEFAULTS, ...options };
    this.transport = options.transport ?? webSocketTransport;
  }

  /** Read the saved cursor and connect. Resolves once the first connection is opening. */
  async start(): Promise<void> {
    if (this.running || this.handlers.size === 0) return;
    this.running = true;
    this.savedCursor = await this.options.cursors.read();
    this.handledCursor = this.savedCursor;
    this.flushTimer = setInterval(() => void this.tick(), this.options.flushIntervalMs);
    this.flushTimer.unref?.();
    this.connect();
  }

  /** Disconnect, let an in-flight batch finish, and save how far it got. */
  async stop(): Promise<void> {
    if (!this.running) return;
    this.running = false;
    clearInterval(this.flushTimer);
    clearTimeout(this.reconnectTimer);
    this.generation += 1;
    this.connection?.close();
    this.connection = undefined;
    // Bounded: shutdown has its own deadline. A batch still running when this
    // gives up has not moved the cursor, so it is simply delivered again.
    let drained: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      this.flushing,
      new Promise<void>((resolve) => {
        drained = setTimeout(resolve, STOP_DRAIN_MS);
      }),
    ]);
    clearTimeout(drained);
    await this.saveCursor(true);
  }

  /**
   * Hand every queued commit to its handler and advance the cursor past them.
   * Single-flight; also what the flush timer calls.
   */
  flush(): Promise<void> {
    this.flushing ??= this.runFlush().finally(() => {
      this.flushing = undefined;
    });
    return this.flushing;
  }

  /** Where the next connection starts: after everything received, else after what was handled. */
  private resumeCursor(): number | undefined {
    return this.receivedCursor ?? this.handledCursor;
  }

  private connect(): void {
    if (!this.running || this.connection) return;
    const generation = ++this.generation;
    this.paused = false;
    this.openedAt = undefined;
    const cursor = this.resumeCursor();
    this.stallCheck = { at: Date.now(), cursor: this.receivedCursor };
    this.resumeBoundary =
      cursor === undefined
        ? undefined
        : {
            cursor,
            keys: new Set(this.pending.filter((commit) => commit.cursor === cursor).map(commitKey)),
          };
    const endpoint = this.options.endpoints[this.endpointIndex % this.options.endpoints.length];
    const url = subscribeUrl(endpoint, [...this.handlers.keys()], cursor);
    logger.info('[jetstream] connecting', { endpoint, resumes: cursor !== undefined });
    this.connection = this.transport.connect(url, {
      onOpen: () => {
        if (generation === this.generation) this.openedAt = Date.now();
      },
      onMessage: (text) => {
        if (generation === this.generation) this.receive(text);
      },
      onClose: (code, reason) => {
        if (generation === this.generation) this.disconnected(code, reason, 'closed');
      },
    });
  }

  private receive(text: string): void {
    const frame = parseFrame(text);
    switch (frame.kind) {
      case 'commit': {
        const { commit } = frame;
        if (this.isResentAtResume(commit)) return;
        this.receivedCursor = commit.cursor;
        if (!this.handlers.has(commit.collection)) return;
        this.pending.push(commit);
        if (this.pending.length >= this.options.maxPendingCommits) this.pause();
        return;
      }
      case 'info':
        // OutdatedCursor: the outage outlasted the replay window and events in
        // between are gone; the periodic author-feed sync is what covers them.
        logger.warn('[jetstream] stream notice', { name: frame.name, message: frame.message });
        return;
      case 'error':
        logger.warn('[jetstream] stream error', { error: frame.error, message: frame.message });
        return;
      case 'ignored':
        return;
    }
  }

  /** A commit at the resume cursor that is already queued (Jetstream's cursor is inclusive). */
  private isResentAtResume(commit: JetstreamCommit): boolean {
    const boundary = this.resumeBoundary;
    if (!boundary) return false;
    if (commit.cursor > boundary.cursor) {
      this.resumeBoundary = undefined;
      return false;
    }
    return commit.cursor === boundary.cursor && boundary.keys.delete(commitKey(commit));
  }

  private async runFlush(): Promise<void> {
    const batch = this.pending;
    const upTo = this.receivedCursor;
    this.pending = [];
    const byCollection = new Map<string, JetstreamCommit[]>();
    for (const commit of batch) {
      const group = byCollection.get(commit.collection);
      if (group) group.push(commit);
      else byCollection.set(commit.collection, [commit]);
    }
    try {
      // In handler order, so a collection can rely on an earlier one's writes.
      for (const [collection, handler] of this.handlers) {
        const commits = byCollection.get(collection);
        if (commits) await this.handleGroup(handler, commits);
      }
    } catch (error) {
      if (!(error instanceof StoppedError)) throw error;
      // Stopping: the batch was not finished, so the cursor stays and it comes again.
      return;
    }
    // Everything received up to `upTo` was either in this batch or for no handler.
    if (upTo !== undefined) this.handledCursor = upTo;
    await this.saveCursor(false);
  }

  /**
   * One collection's commits of a batch. Whole first; if that throws, one at a
   * time, so a poison commit fails alone; a commit that keeps failing is retried
   * with a backoff and then dead-lettered. Never throws but to stop.
   */
  private async handleGroup(
    handler: JetstreamCollectionHandler,
    commits: readonly JetstreamCommit[],
  ): Promise<void> {
    try {
      await handler.handle(commits);
      return;
    } catch (error) {
      logger.warn('[jetstream] handler failed; handling its batch one event at a time', {
        collection: handler.collection,
        commits: commits.length,
        errorClass: errorClass(error),
        error: errorMessage(error),
      });
    }

    let failing: Array<{ commit: JetstreamCommit; error: unknown }> = [];
    for (let attempt = 1; attempt <= this.options.maxEventAttempts; attempt++) {
      const round = attempt === 1 ? commits : failing.map(({ commit }) => commit);
      if (attempt > 1) {
        await this.wait(
          backoffDelayMs(attempt - 2, {
            baseMs: this.options.retryBaseMs,
            maxMs: this.options.retryMaxMs,
          }),
        );
      }
      failing = [];
      for (const commit of round) {
        if (!this.running) throw new StoppedError();
        try {
          await handler.handle([commit]);
        } catch (error) {
          failing.push({ commit, error });
        }
      }
      if (failing.length === 0) return;
    }

    for (const { commit, error } of failing) this.deadLetter(commit, error);
    try {
      await handler.skipped?.(failing.map(({ commit }) => commit));
    } catch (error) {
      logger.warn('[jetstream] could not leave a way back for skipped events', {
        collection: handler.collection,
        error: errorMessage(error),
      });
    }
  }

  /** Give up on one commit: say which and why, count it, and move on. */
  private deadLetter(commit: JetstreamCommit, error: unknown): void {
    const reason = errorClass(error);
    metrics.incrementCounter('jetstream_dead_letter_total', 1, {
      collection: commit.collection,
      reason,
    });
    logger.error('[jetstream] dead-lettered an event that kept failing', {
      did: commit.did,
      collection: commit.collection,
      rkey: commit.rkey,
      operation: commit.operation,
      timeUs: commit.cursor,
      attempts: this.options.maxEventAttempts,
      errorClass: reason,
      error: errorMessage(error),
    });
  }

  /** A pause between attempts that a stop cuts short. */
  private wait(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      timer.unref?.();
    }).then(() => {
      if (!this.running) throw new StoppedError();
    });
  }

  private async saveCursor(force: boolean): Promise<void> {
    const cursor = this.handledCursor;
    if (cursor === undefined || cursor === this.savedCursor) return;
    if (!force && Date.now() - this.savedAt < this.options.cursorSaveIntervalMs) return;
    try {
      await this.options.cursors.write(cursor);
      this.savedCursor = cursor;
      this.savedAt = Date.now();
    } catch (err) {
      logger.warn('[jetstream] cursor save failed', { error: errorMessage(err) });
    }
  }

  private async tick(): Promise<void> {
    this.reportLag(Date.now());
    if (this.connection && this.isStalled()) {
      this.reconnect('stream is falling behind live');
      return;
    }
    await this.flush();
  }

  /**
   * Publish how far the handled cursor is behind live, and log an error (once a
   * minute) while that is past `maxLagMs`: a stream that is down, stalled,
   * replaying slower than live or whose batches do not finish.
   */
  private reportLag(now: number): void {
    const cursor = this.handledCursor;
    if (cursor === undefined) return;
    const lagMs = Math.max(0, now - cursor / 1_000);
    metrics.setGauge('jetstream_lag_seconds', Math.round(lagMs / 1_000));
    if (lagMs <= this.options.maxLagMs) {
      if (this.lagAlertAt !== undefined) {
        logger.info('[jetstream] caught up with live', { lagMs: Math.round(lagMs) });
        this.lagAlertAt = undefined;
      }
      return;
    }
    if (this.lagAlertAt !== undefined && now - this.lagAlertAt < LAG_ALERT_EVERY_MS) return;
    this.lagAlertAt = now;
    logger.error('[jetstream] ingestion is behind live', {
      lagMs: Math.round(lagMs),
      handledTimeUs: cursor,
      receivedTimeUs: this.receivedCursor,
      pending: this.pending.length,
      connected: this.connection !== undefined,
      paused: this.paused,
      handling: this.flushing !== undefined,
    });
  }

  /**
   * True once a whole stall window passed in which the stream's clock advanced by
   * less than half of it (or not at all). Starts a new window either way.
   */
  private isStalled(): boolean {
    const now = Date.now();
    const elapsed = now - this.stallCheck.at;
    if (elapsed < this.options.stallWindowMs) return false;
    const from = this.stallCheck.cursor;
    const to = this.receivedCursor;
    this.stallCheck = { at: now, cursor: to };
    if (to === undefined) return true;
    // The window's first frame sets its baseline; judge the next window.
    if (from === undefined) return false;
    return (to - from) / 1_000 < elapsed / 2;
  }

  /**
   * Backpressure: close the stream, keeping everything received, and open it
   * again after the newest frame once the queue is handled. Not a failure: no
   * backoff, same instance.
   */
  private pause(): void {
    const connection = this.connection;
    if (!connection) return;
    logger.info('[jetstream] pausing the stream until its queue is handled', {
      pending: this.pending.length,
    });
    metrics.incrementCounter('jetstream_reconnect_total', 1, { reason: 'backpressure' });
    this.generation += 1;
    this.connection = undefined;
    this.paused = true;
    connection.close();
    void this.resumeWhenDrained();
  }

  private async resumeWhenDrained(): Promise<void> {
    try {
      while (this.running && this.pending.length > 0) await this.flush();
    } catch (error) {
      logger.error('[jetstream] could not handle the queue before resuming', {
        errorClass: errorClass(error),
        error: errorMessage(error),
      });
    }
    this.connect();
  }

  /** Drop the current connection; {@link disconnected} schedules the next one. */
  private reconnect(reason: string): void {
    const connection = this.connection;
    if (!connection) return;
    logger.info('[jetstream] reconnecting', { reason });
    this.disconnected(undefined, reason, 'stalled');
    connection.close();
  }

  private disconnected(
    code: number | undefined,
    reason: string,
    cause: 'closed' | 'stalled',
  ): void {
    this.generation += 1;
    this.connection = undefined;
    // What was received stays queued: the next connection starts after it.
    if (!this.running) return;
    metrics.incrementCounter('jetstream_reconnect_total', 1, { reason: cause });
    if (this.openedAt !== undefined && Date.now() - this.openedAt >= STABLE_CONNECTION_MS) {
      this.reconnectAttempt = 0;
    }
    const delay = backoffDelayMs(this.reconnectAttempt, {
      baseMs: this.options.reconnectBaseMs,
      maxMs: this.options.reconnectMaxMs,
    });
    this.reconnectAttempt += 1;
    this.endpointIndex += 1;
    logger.info('[jetstream] disconnected', { code, reason, retryInMs: delay });
    clearTimeout(this.reconnectTimer);
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
    this.reconnectTimer.unref?.();
  }
}
