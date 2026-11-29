/**
 * What a failed job stores in Redis of its failure. BullMQ keeps the message and
 * the stack of what a processor threw, and a database error can carry the whole
 * statement with its parameters.
 */

import { JOB_ERROR_MESSAGE_MAX_CHARS, JOB_ERROR_STACK_MAX_CHARS } from './constants';

/**
 * Cut `error`'s message and stack in place, so its class (which BullMQ reads:
 * `UnrecoverableError`, `DelayedError`) stays what it was.
 */
export function shortenJobError(error: unknown): void {
  if (!(error instanceof Error)) return;
  error.message = error.message.slice(0, JOB_ERROR_MESSAGE_MAX_CHARS);
  error.stack = error.stack?.slice(0, JOB_ERROR_STACK_MAX_CHARS);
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
