/**
 * Kept free of imports: the inbox router reads it, and must not pull the queue's
 * admission layer and its Redis client in with it.
 */

export type RefusalReason = 'backlog' | 'payload-budget' | 'payload-size';

/** A producer's way of saying a queue is full, where `false` would mean something else. */
export class QueueFullError extends Error {
  constructor(
    readonly queueName: string,
    readonly reason: RefusalReason,
  ) {
    super(`Queue ${queueName} is full (${reason})`);
    this.name = 'QueueFullError';
  }
}
