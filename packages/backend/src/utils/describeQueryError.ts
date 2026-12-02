/**
 * A failed query as it is safe to put in a log.
 *
 * Drizzle's own message repeats the whole statement and every bound value, so a
 * batch over account or post ids logs all of them. What is kept: the facts
 * `@oxy.so/db`'s `describeDriverError` names (SQLSTATE, constraint, kind) and
 * the message of the failure underneath Drizzle's wrapper, bounded.
 */

import { describeDriverError } from '@oxy.so/db';

const MAX_CAUSE_LENGTH = 200;
const MAX_CAUSE_DEPTH = 8;

export function describeQueryError(error: unknown): ReturnType<typeof describeDriverError> & {
  cause?: string;
} {
  let root = error;
  for (let depth = 0; depth < MAX_CAUSE_DEPTH && root instanceof Error; depth += 1) {
    const cause: unknown = Reflect.get(root, 'cause');
    if (!(cause instanceof Error)) break;
    root = cause;
  }
  const message = root instanceof Error ? root.message : String(root);
  return {
    ...describeDriverError(error),
    // A wrapper with nothing underneath has only the statement to say.
    cause: message.startsWith('Failed query') ? undefined : message.slice(0, MAX_CAUSE_LENGTH),
  };
}
