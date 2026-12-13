import { describe, expect, it } from 'bun:test';
import { Readable } from 'node:stream';
import {
  BodyTooLargeError,
  LargeBodyBusyError,
  LargeBodyGate,
  readJsonBody,
} from '../lib/request-body.js';

const KB = 1024;

function body(bytes: number): Readable {
  return Readable.from([Buffer.from(JSON.stringify({ data: 'x'.repeat(bytes) }))]);
}

describe('an MCP request body', () => {
  it('is read past the small limit only when the call may carry a file and a slot is free', async () => {
    const gate = new LargeBodyGate(1);
    const small = { smallLimit: 4 * KB, limit: 4 * KB, gate };
    const media = { smallLimit: 4 * KB, limit: 64 * KB, gate };

    expect(await readJsonBody(body(KB), small)).toEqual({ data: 'x'.repeat(KB) });
    await expect(readJsonBody(body(8 * KB), small)).rejects.toBeInstanceOf(BodyTooLargeError);
    expect(await readJsonBody(body(8 * KB), media)).toEqual({ data: 'x'.repeat(8 * KB) });
    expect(gate.inUse).toBe(0);
    await expect(readJsonBody(body(80 * KB), media)).rejects.toBeInstanceOf(BodyTooLargeError);

    // A slot held by another large body: the next one is refused, and taken once it is free.
    expect(gate.tryAcquire()).toBe(true);
    await expect(readJsonBody(body(8 * KB), media)).rejects.toBeInstanceOf(LargeBodyBusyError);
    gate.release();
    expect(await readJsonBody(body(8 * KB), media)).toEqual({ data: 'x'.repeat(8 * KB) });
  });
});
