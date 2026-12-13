/**
 * Reading an MCP request's JSON body with a bound on its size, and on how many large ones a task holds at
 * once.
 *
 * Most calls are a few kilobytes and are held to `smallLimit` (1 MiB). An authenticated call may carry an
 * inline file (`upload-media`, up to `INLINE_MEDIA_MAX_JSON_BYTES` of base64), so it is read up to `limit`;
 * once a body passes `smallLimit` it takes one of the gate's slots for as long as it is read, and a body
 * that finds none free is refused (503, the client retries), so a burst of uploads never holds more than
 * the gate's few in memory.
 */

import type { Readable } from 'node:stream';

export class BodyTooLargeError extends Error {
  constructor(readonly limit: number) {
    super(`Request body exceeds ${limit} bytes`);
    this.name = 'BodyTooLargeError';
  }
}

/** Every slot for a large body is taken: the request may be sent again shortly. */
export class LargeBodyBusyError extends Error {
  constructor() {
    super('The server is reading other large requests; send it again shortly.');
    this.name = 'LargeBodyBusyError';
  }
}

/** At most `slots` large bodies read at once. */
export class LargeBodyGate {
  private held = 0;

  constructor(readonly slots: number) {}

  /** Takes a slot; false when none is free. */
  tryAcquire(): boolean {
    if (this.held >= this.slots) return false;
    this.held += 1;
    return true;
  }

  release(): void {
    this.held = Math.max(0, this.held - 1);
  }

  get inUse(): number {
    return this.held;
  }
}

export interface BodyLimits {
  /** What any request may send. */
  smallLimit: number;
  /** What this request may send (an authenticated call's inline file); at least `smallLimit`. */
  limit: number;
  /** The slots a body past `smallLimit` takes one of. */
  gate: LargeBodyGate;
}

/** The request's body as JSON (`undefined` when empty), read within `limits`. */
export function readJsonBody(req: Readable, limits: BodyLimits): Promise<unknown> {
  const limit = Math.max(limits.smallLimit, limits.limit);
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let large = false;
    let settled = false;
    const finish = (error: Error | null, value?: unknown) => {
      if (settled) return;
      settled = true;
      if (large) limits.gate.release();
      chunks.length = 0;
      if (error) reject(error);
      else resolve(value);
    };
    req.on('data', (chunk: Buffer) => {
      if (settled) return;
      size += chunk.byteLength;
      if (size > limit) {
        finish(new BodyTooLargeError(limit));
        return;
      }
      if (!large && size > limits.smallLimit) {
        if (limit === limits.smallLimit) {
          finish(new BodyTooLargeError(limit));
          return;
        }
        if (!limits.gate.tryAcquire()) {
          finish(new LargeBodyBusyError());
          return;
        }
        large = true;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      try {
        const raw = Buffer.concat(chunks).toString();
        finish(null, raw ? JSON.parse(raw) : undefined);
      } catch (error) {
        finish(error as Error);
      }
    });
    req.on('error', (error) => finish(error));
    req.on('close', () => finish(new Error('Request closed before its body was read')));
  });
}
