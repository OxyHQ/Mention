/**
 * The account-erasure ledger: `account_erasures` and `oxy_account_event_cursors`.
 *
 * When a person deletes their Oxy account, Oxy tells every relying application
 * with a signed `account.deleted` event (OxyHQ/Mention#1169). It pushes the event
 * to a webhook and also serves it from a pull feed. Mention has to erase what it
 * holds for that person. These two tables record that the erasure happened.
 *
 * ## `account_erasures` is the idempotency ledger AND the job's durable state
 *
 * One row per Oxy EVENT, unique on `event_id`. Oxy delivers at least once, by push
 * and by pull, and the same event id arrives on every retry of either. The row is
 * written BEFORE the webhook answers 202, so the acknowledgement means the event is
 * durably recorded. A crash after that is recovered by the reconciliation sweep,
 * never lost.
 *
 * The row also holds the erasure job's progress (`status`, `attempts`,
 * `lease_until`, `last_error`), because the job is a multi-minute, resumable walk
 * over a person's whole footprint. A BullMQ job id alone would be lost with Redis.
 * The lease is what makes a run single-flight per event across ECS tasks:
 * `claimErasure` is one conditional UPDATE, so two tasks never erase the same
 * event at once.
 *
 * ## What the row keeps about a person who asked to be forgotten
 *
 * Their Oxy account id, the event id and per-category row COUNTS. Never content.
 * The id is the ledger's key: without it a replayed event could not be recognised
 * as done, and "was this account erased, and when" could not be answered. It is a
 * pseudonymous key into an account that no longer exists.
 *
 * `username` is the one field that is more than that, and it is TEMPORARY. Mention
 * mints ActivityPub ids from the handle (`/ap/users/<username>`), and the queued
 * `Delete` activities are signed with a key addressed by it. Oxy has deleted the
 * account, so this is the only place the handle still exists. The delivery worker
 * reads it here to sign the Deletes that are still retrying. The reconciliation
 * sweep clears it once {@link ERASURE_USERNAME_RETENTION_DAYS} have passed since
 * completion, which is longer than the delivery queue's full retry budget.
 */

import { sql } from 'drizzle-orm';
import { boolean, check, index, integer, jsonb, pgTable, text, unique } from 'drizzle-orm/pg-core';
import { createdAt, generatedId, timestamptz, updatedAt } from '@oxy.so/db';

/**
 * Where an erasure request came from. Stated so an operator reading the ledger can
 * tell a push that arrived from a pull that caught up from a hand-run script.
 */
export const ACCOUNT_ERASURE_SOURCES = ['webhook', 'reconciliation', 'operator'] as const;
export type AccountErasureSource = (typeof ACCOUNT_ERASURE_SOURCES)[number];

/**
 * `pending`: recorded, not yet run. `running`: a task holds the lease.
 * `completed`: every step converged. `failed`: the last attempt threw; the
 * reconciliation sweep retries it once its backoff (`lease_until`) has passed.
 * A `failed` row with `attempts` at the retry ceiling is not retried on its own:
 * it waits for an operator (`services/accounts/accountErasure/erasureRetry.ts`).
 * That is a condition, not a status of its own, so the check constraint and the
 * code that reads the status stay as they were.
 */
export const ACCOUNT_ERASURE_STATUSES = ['pending', 'running', 'completed', 'failed'] as const;
export type AccountErasureStatus = (typeof ACCOUNT_ERASURE_STATUSES)[number];

/**
 * How long `username` outlives a completed erasure. The outbound delivery queue
 * retries a `Delete` for about 63 hours (1m, 5m, 30m, 2h, 12h, 48h), so 14 days
 * leaves margin for a slow drain and for the durable fallback queue.
 */
export const ERASURE_USERNAME_RETENTION_DAYS = 14;

function inList(values: readonly string[]): string {
  return values.map((value) => `'${value}'`).join(', ');
}

export const accountErasures = pgTable(
  'account_erasures',
  {
    id: generatedId(),
    /** The erased Oxy account. No foreign key: Oxy owns identity (CONVENTIONS.md). */
    oxyUserId: text().notNull(),
    /**
     * The Oxy account-event id (`jti`), or `operator:<uuid>` for a hand-run
     * erasure. UNIQUE: this is the dedupe key for at-least-once delivery.
     */
    eventId: text().notNull(),
    source: text({ enum: ACCOUNT_ERASURE_SOURCES }).notNull(),
    /** Why the erasure ran, e.g. `account.deleted`. A label, never free text from a user. */
    reason: text().notNull(),
    /** When Oxy committed the deletion, as the event states it. */
    occurredAt: timestamptz(),
    /** `true` when Oxy archived the row to keep financial records. Erased either way. */
    retained: boolean().notNull().default(false),
    /** The handle at deletion time. TEMPORARY; see the module comment. */
    username: text(),
    status: text({ enum: ACCOUNT_ERASURE_STATUSES }).notNull().default('pending'),
    attempts: integer().notNull().default(0),
    /**
     * No task may claim the row before this. While `running`, the task's lease (a
     * lapsed one can be reclaimed); while `failed`, the retry backoff; null when
     * nothing holds it, including a failed row at the retry ceiling.
     */
    leaseUntil: timestamptz(),
    startedAt: timestamptz(),
    completedAt: timestamptz(),
    /**
     * Rows affected per category (`likes.userId: 12`), from the last completed run.
     * `jsonb` because the key set is the erasure map's, not the schema's. A column
     * per category would be a migration for every new table the map covers.
     */
    counts: jsonb().$type<Record<string, number>>(),
    /**
     * The last failure: the step, the Postgres SQLSTATE and message, the
     * statement without its bound parameters. Never content, never the account id.
     */
    lastError: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    unique('account_erasures_event_id_key').on(t.eventId),
    check(
      'account_erasures_source_check',
      sql`${t.source} in (${sql.raw(inList(ACCOUNT_ERASURE_SOURCES))})`,
    ),
    check(
      'account_erasures_status_check',
      sql`${t.status} in (${sql.raw(inList(ACCOUNT_ERASURE_STATUSES))})`,
    ),
    check('account_erasures_attempts_check', sql`${t.attempts} >= 0`),
    // "Was this account erased?" (the profile routes) and "is another run of this
    // account in flight?" (the claim) both read by account.
    index('account_erasures_oxy_user_id_idx').on(t.oxyUserId),
    // The sweep's retry scan: unfinished rows whose lease has lapsed.
    index('account_erasures_status_idx').on(t.status),
  ],
);

/**
 * `oxy_account_event_cursors` — how far a leader job has read one of Oxy's pull
 * feeds. One row per feed: `account-events` (the reconciliation sweep), and the
 * follow sync's `follow-changes`, `follow-changes:shadow` and
 * `follow-changes:watermark` (where enforce started;
 * `services/federation/followSync/FollowSyncJob.ts`). A follow cursor is moved
 * under that job's own rules, not this one's.
 *
 * The media change sync keeps `media-changes` (Oxy's feed cursor) and
 * `video-reconciliation` (the last file id a bounded pass read) here.
 *
 * The follow sync also keeps two kinds of its own state here, in the same
 * key/value shape: `follow-changes:budget` (what it has spent this hour and the
 * breaker's latch, `followSync/budget.ts`) and one `follow-sync:sending:<hash>`
 * per Follow not yet seen into a delivery queue (`followSync/sendMarkers.ts`).
 *
 * Kept in Postgres, not Redis, because losing it is not harmless in either
 * direction. A cursor reset to the start re-reads every event since launch, and a
 * cursor that raced ahead would skip events. The cursor only advances after every
 * event on a page has been recorded in `account_erasures`.
 */
export const oxyAccountEventCursors = pgTable('oxy_account_event_cursors', {
  /** The feed's name. A natural key: there is exactly one row per feed. */
  id: text().primaryKey(),
  /** The feed's opaque cursor, exactly as Oxy returned it. */
  cursor: text().notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});
