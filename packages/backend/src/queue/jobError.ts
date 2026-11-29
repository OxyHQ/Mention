/**
 * What a failed job stores in Redis of its failure. BullMQ keeps the message and
 * the stack of what a processor threw, and a database error can carry the whole
 * statement with its parameters.
 */

import { JOB_ERROR_MESSAGE_MAX_CHARS, JOB_ERROR_STACK_MAX_CHARS } from './constants';

/**
 * Cut `error`'s message and stack where it stands, so its class (which BullMQ
 * reads: `UnrecoverableError`, `DelayedError`), name, code and cause stay what
 * they were. Never throws: some errors, a `DOMException` among them, expose these
 * as read-only accessors, and one that cannot be changed is stored as it is.
 */
export function shortenJobError(error: unknown): void {
  if (!(error instanceof Error)) return;
  shorten(error, 'message', JOB_ERROR_MESSAGE_MAX_CHARS);
  shorten(error, 'stack', JOB_ERROR_STACK_MAX_CHARS);
}

function shorten(error: Error, key: 'message' | 'stack', maxChars: number): void {
  try {
    const value = error[key];
    if (typeof value !== 'string' || value.length <= maxChars) return;
    Object.defineProperty(error, key, {
      value: value.slice(0, maxChars),
      writable: true,
      configurable: true,
    });
  } catch {
    // Keeping the real failure matters more than keeping it short.
  }
}

/** A worker processor whose failures are stored short. */
export function withShortFailures<Job, Result>(
  processor: (job: Job, token?: string) => Promise<Result>,
): (job: Job, token?: string) => Promise<Result> {
  return async (job, token) => {
    try {
      return await processor(job, token);
    } catch (error) {
      shortenJobError(error);
      throw error;
    }
  };
}
