/**
 * The expiry sweep — the TTL replacement.
 *
 * Three things are checked, and the third is the one a convention could not give
 * you: that every swept column has the btree its predicate needs. A sweep whose
 * `column <= now() - N` cannot use an index is a full table scan on a schedule,
 * which is exactly the obligation the legacy store's TTL index carried implicitly.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PostType, PostVisibility } from '@mention/shared-types';
import { getTableName, inArray, sql } from 'drizzle-orm';
import { closePostgres, connectPostgres, type Database } from '../../db/postgres';
import { sqlColumnName } from '@oxy.so/db';
import { sweepExpiredRows } from '@oxy.so/db/expiry';
import {
  EXPIRY_SWEEP_TARGETS,
  SCHEDULED_EXPIRY_SWEEP_TARGETS,
  sweepProcessedEngagementOutbox,
} from '../../db/expiry';
import { deletePostRecord, insertPostRecord } from '../../db/posts/postRepository';
import { NOTIFICATION_RETENTION_SECONDS, notifications } from '../../db/schema/discovery';
import { engagementOutbox } from '../../db/schema/outbox';

let db: Database;
const createdNotificationIds: string[] = [];

beforeAll(async () => {
  db = await connectPostgres();
});

afterEach(async () => {
  if (createdNotificationIds.length > 0) {
    // `inArray`, never `= any(${jsArray})` in raw `sql`: a JS array interpolated
    // into a tagged template binds as a ROW CONSTRUCTOR, and Postgres answers
    // `op ANY/ALL (array) requires array on right side`.
    await db.delete(notifications).where(inArray(notifications.id, createdNotificationIds));
    createdNotificationIds.length = 0;
  }
});

afterAll(async () => {
  await closePostgres();
});

/**
 * The retention constants no longer have a second side to be compared against.
 *
 * Three cases lived here — notifications, trending, engagement outbox — each
 * asserting a Postgres constant still equalled its legacy-ODM model's
 * `expireAfterSeconds`, because both stores were live and a window changed on
 * one side only would have given the two different lifetimes. The legacy store is gone, so
 * every one of those numbers is now declared exactly once, beside the table it
 * bounds, and there is nothing left that could disagree with it. The same
 * reasoning retired the `moderation_outbox` and `moderation_events` cases
 * earlier, when their models went.
 *
 * A walk over `src/models/` for `expireAfterSeconds` stood here too, deriving
 * the registry's size rather than restating it, so a model that gained a TTL
 * index in a directory nobody thought of could not silently go unswept. It
 * cannot be ported: there are no models, and no ODM to declare a TTL with.
 * What it protected passes to the exact list below, which is exact in BOTH
 * directions and is now the only thing standing between every table here and
 * unbounded growth.
 */
describe('the sweep registry', () => {
  it('covers every table that has no other bound on its growth', () => {
    // The list is EXACT rather than a floor, and exact in BOTH directions: a
    // table that lost its sweep grows forever with nothing to notice, and one
    // that was never given a sweep is the same failure a merge later. Two of
    // these arrived exactly that way — `mcp_auth_codes` and `trend_graphs`, on
    // separate merges, each a TTL'd collection ported without a registry entry
    // until this file said so.
    //
    // Every entry is one the legacy store used to reap for free, and each is named with
    // what makes it unbounded now, because the obvious repair when a table's
    // last writer is deleted — dropping its entry too — is exactly the failure
    // this file exists to prevent. The sweep is about the TABLE, never about
    // any code that happened to write it.
    expect(EXPIRY_SWEEP_TARGETS.map((target) => getTableName(target.table)).sort()).toEqual([
      // One activity summary per tracked account per UTC day, kept 13 months.
      'account_activity_daily',
      // The accounts that summary is kept for, until they stop asking.
      'account_activity_rollup_accounts',
      // One follower count per sampled account per UTC day, kept 13 months.
      'account_follower_daily',
      // One note per account the quality judge read; dormant ones must go.
      'account_quality',
      // One follower-count sample per author per run, so it only grows.
      'author_follower_snapshots',
      // A hard ceiling so a stalled dispatcher cannot make it unbounded.
      'engagement_outbox',
      // One row per impression.
      'feed_interactions',
      // One count per catalog film, day, backdrop variant, surface and event, kept 13 months.
      'film_artwork_stats',
      // The MCP OAuth surface; the legacy store reaped these for free, nothing else does.
      'mcp_auth_codes',
      // One bounded, hash-only deduplication receipt per external MCP effect.
      'mcp_effect_receipts',
      // Every row is a webhook dedupe claim, written once per delivery and never
      // revisited after its handler runs; the id IS the primary key.
      'moderation_events',
      // A `dead_letter` row is deliberately kept for a human to read and is
      // never claimed again, so nothing else will ever remove one.
      'moderation_outbox',
      'notifications',
      // Oxy file events: the takedown audit and the redelivery dedupe.
      'oxy_file_events',
      // A nightly run history, read only for its latest start.
      'oxy_file_reference_reconciliations',
      // The reference outbox: every settled pair, kept a week for the replay.
      'oxy_file_reference_sync',
      // Released file states, kept a month to order late redeliveries.
      'oxy_file_states',
      // Anonymous daily traffic counters, kept thirteen months (#2371).
      'post_daily_link_metrics',
      'profile_daily_metrics',
      // Not `stories`: a story that came down is its author's archive (and maybe in a highlight),
      // kept like a post until they delete it or the account is erased.
      // A trigger-maintained 30-day read model; the triggers only ever add.
      'topic_affinity_posts',
      // The largest rows in the schema — a whole batch of nodes and edges in two
      // jsonb columns.
      'trend_graphs',
      'trend_summaries',
      // Append-only: a full batch every 30 minutes.
      'trending',
    ]);
  });

  it('gives every entry a reason', () => {
    const missing = EXPIRY_SWEEP_TARGETS.filter((target) => target.reason.trim().length < 40).map(
      (target) => getTableName(target.table),
    );
    expect(missing).toEqual([]);
  });

  it('backs every swept column with a btree index', async () => {
    const rows = await db.execute<{ table_name: string; column_name: string }>(sql`
      select t.relname as table_name, a.attname as column_name
      from pg_index x
      join pg_class i on i.oid = x.indexrelid
      join pg_class t on t.oid = x.indrelid
      join pg_am am on am.oid = i.relam
      join pg_attribute a on a.attrelid = t.oid and a.attnum = x.indkey[0]
      where am.amname = 'btree'
    `);
    const indexed = new Set(rows.map((row) => `${row.table_name}.${row.column_name}`));

    const unindexed = EXPIRY_SWEEP_TARGETS.map(
      (target) => `${getTableName(target.table)}.${sqlColumnName(target.column)}`,
    ).filter((label) => !indexed.has(label));

    // Without a LEADING btree on the swept column the delete predicate is a
    // sequential scan, which is the obligation the legacy store's TTL index carried too.
    expect(unindexed).toEqual([]);
  });
});

describe('sweepExpiredRows', () => {
  /**
   * Inserted through `db.insert(...)`, deliberately NOT through
   * `db.execute(sql\`...\`)`.
   *
   * `db.execute` bypasses drizzle's column mappers, so a `Date` reaches
   * postgres.js unconverted and the driver throws `ERR_INVALID_ARG_TYPE`
   * mid-test. That is the friendly half of the same trap: on the READ side the
   * bypass is SILENT — a `timestamptz` comes back as a raw string and
   * `res.json` ships it as happily as a Date, changing the wire format with
   * nothing to notice.
   */
  async function insertNotification(createdAt: Date): Promise<string> {
    const id = `sweep-${createdAt.getTime()}-${Math.random().toString(16).slice(2)}`;
    await db.insert(notifications).values({
      id,
      recipientId: `r-${id}`,
      actorId: `a-${id}`,
      type: 'like',
      entityId: `e-${id}`,
      entityType: 'post',
      createdAt,
      updatedAt: createdAt,
    });
    createdNotificationIds.push(id);
    return id;
  }

  it('deletes rows past the retention window and keeps the rest', async () => {
    const target = EXPIRY_SWEEP_TARGETS.find(
      (entry) => getTableName(entry.table) === 'notifications',
    );
    if (!target) throw new Error('notifications is not a sweep target');

    const past = new Date(Date.now() - (NOTIFICATION_RETENTION_SECONDS + 3600) * 1000);
    const recent = new Date();
    const expiredId = await insertNotification(past);
    const liveId = await insertNotification(recent);

    const result = await sweepExpiredRows(db, target);
    expect(result.table).toBe('notifications');
    expect(result.deleted).toBeGreaterThanOrEqual(1);

    const remaining = await db.execute<{ id: string }>(
      sql`select id from notifications where id in (${expiredId}, ${liveId})`,
    );
    expect(remaining.map((row) => row.id)).toEqual([liveId]);
  });

  it('reports `truncated` when the batch ceiling is reached', async () => {
    const target = EXPIRY_SWEEP_TARGETS.find(
      (entry) => getTableName(entry.table) === 'notifications',
    );
    if (!target) throw new Error('notifications is not a sweep target');

    const past = new Date(Date.now() - (NOTIFICATION_RETENTION_SECONDS + 3600) * 1000);
    await insertNotification(past);
    await insertNotification(past);
    await insertNotification(past);

    // Batching exists so a backlog cannot hold one long transaction open; the
    // remainder has to be visible to the caller rather than silently left.
    const result = await sweepExpiredRows(db, target, { batchSize: 1, maxBatches: 2 });
    expect(result.deleted).toBe(2);
    expect(result.truncated).toBe(true);
  });

  it('deletes nothing when no row is past its deadline', async () => {
    const target = EXPIRY_SWEEP_TARGETS.find(
      (entry) => getTableName(entry.table) === 'notifications',
    );
    if (!target) throw new Error('notifications is not a sweep target');

    await insertNotification(new Date());
    const result = await sweepExpiredRows(db, target);
    expect(result.deleted).toBe(0);
    expect(result.truncated).toBe(false);

    const rows = await db.select({ id: notifications.id }).from(notifications);
    expect(rows.length).toBeGreaterThanOrEqual(1);
  });
});

describe('the schedule', () => {
  it('sweeps every registry entry by deadline except engagement_outbox', () => {
    // `engagement_outbox`'s deadline covers unprocessed work, so the schedule
    // must never hand it to `sweepExpiredRows`. Every other entry it must.
    const scheduled = SCHEDULED_EXPIRY_SWEEP_TARGETS.map((target) => getTableName(target.table));
    const all = EXPIRY_SWEEP_TARGETS.map((target) => getTableName(target.table));
    expect(all.filter((table) => !scheduled.includes(table))).toEqual(['engagement_outbox']);
  });
});

describe('sweepProcessedEngagementOutbox', () => {
  const OWNER = 'oxy-expiry-outbox-owner';
  let postId: string;
  const outboxIds: string[] = [];

  beforeAll(async () => {
    const record = await insertPostRecord({
      oxyUserId: OWNER,
      authorship: [{ oxyUserId: OWNER, role: 'owner', status: 'accepted' }],
      type: PostType.TEXT,
      visibility: PostVisibility.PUBLIC,
      status: 'published',
      content: { variants: [{ source: 'author', text: 'outbox sweep', tag: 'en' }] },
    });
    postId = record.id;
  });

  afterEach(async () => {
    if (outboxIds.length > 0) {
      await db.delete(engagementOutbox).where(inArray(engagementOutbox.id, outboxIds));
      outboxIds.length = 0;
    }
  });

  afterAll(async () => {
    await deletePostRecord(postId, undefined);
  });

  async function insertEvent(
    status: 'pending' | 'processing' | 'processed',
    expiresAt: Date,
  ): Promise<string> {
    const id = `outbox-sweep-${status}-${expiresAt.getTime()}-${Math.random().toString(16).slice(2)}`;
    await db.insert(engagementOutbox).values({
      id,
      kind: 'post.like',
      revision: 1,
      payloadActorOxyUserId: 'oxy-expiry-outbox-actor',
      payloadPostId: postId,
      payloadRelationshipId: `rel-${id}`,
      status,
      expiresAt,
    });
    outboxIds.push(id);
    return id;
  }

  it('deletes processed events past the deadline and keeps unprocessed work', async () => {
    const past = new Date(Date.now() - 3600 * 1000);
    const future = new Date(Date.now() + 3600 * 1000);
    const expiredProcessed = await insertEvent('processed', past);
    const expiredPending = await insertEvent('pending', past);
    const expiredProcessing = await insertEvent('processing', past);
    const liveProcessed = await insertEvent('processed', future);

    const result = await sweepProcessedEngagementOutbox(db);
    expect(result).toEqual({ table: 'engagement_outbox', deleted: 1, truncated: false });

    const remaining = await db
      .select({ id: engagementOutbox.id })
      .from(engagementOutbox)
      .where(inArray(engagementOutbox.id, outboxIds));
    expect(remaining.map((row) => row.id).sort()).toEqual(
      [expiredPending, expiredProcessing, liveProcessed].sort(),
    );
    expect(remaining.map((row) => row.id)).not.toContain(expiredProcessed);
  });

  it('reports `truncated` when the batch ceiling is reached', async () => {
    const past = new Date(Date.now() - 3600 * 1000);
    await insertEvent('processed', past);
    await insertEvent('processed', past);
    await insertEvent('processed', past);

    const result = await sweepProcessedEngagementOutbox(db, { batchSize: 1, maxBatches: 2 });
    expect(result.deleted).toBe(2);
    expect(result.truncated).toBe(true);
  });
});
