/**
 * Retention for what federation copies into the shared database: old imported
 * posts nothing here depends on, and the backlog of mirrored follow edges whose
 * other end never became an account here. The operator's one-shot; the same post
 * retention runs by itself every night (`services/federation/retention/`).
 *
 * WHY
 *   `oxy-postgres` is shared by every Oxy app. Measured 2026-11-27/28: `mention`
 *   is 85.7 GiB, the federated post family about 63 GiB of it (`posts` 28.4 GiB,
 *   13.1M rows, ~98% federated), and `remote_follow_edges` 10.0 GiB in ~23 days.
 *
 * PHASE `posts` — the owner's rules (`services/federation/retention/policy.ts`):
 *   - kept for good: native posts; anything a local person interacted with
 *     (like, bookmark, reply, quote, repost, mention, notification, report,
 *     translation, a logged act, poll, event, …); the conversations around kept
 *     posts; and a reply linked to no parent and no thread, whose conversation
 *     cannot be read;
 *   - an account (or community) someone here follows: kept while it is followed,
 *     by `federated_follows` or by the Oxy follow graph;
 *   - unfollowed, passing the quality minimum or not determinable: 90 days;
 *   - unfollowed, below the minimum: 30 days.
 *   Age counts from when Mention imported the post. Anything not public and
 *   published is kept. A post is removed only once nothing points at it, so a
 *   thread goes from its leaves inward across passes.
 *
 *   "Local account" is decided by Oxy, not by this database: an account with no
 *   `federated_actors` row is local; one with a row is asked of Oxy
 *   (`type === 'federated'` or `isFederated`) because a Move or an identity
 *   projection points an actor row at a LOCAL person. When Oxy cannot answer,
 *   nothing is deleted.
 *
 * Two things no record here can show are kept through `post_retention_holds`
 * (`services/federation/retention/holds.ts`): community notes (CrowdSource has
 * them) and what the interaction log says a person did (its entries expire). An
 * unlinked reply somebody here touched holds the parent it names the same way.
 *
 * PHASE `holds` — imports the subjects of the community notes written before
 * holds were recorded, from an operator's export. A live `posts` run REFUSES to
 * start until the whole export is in (`docs/federation-behaviors.md`).
 *
 * PHASE `follow-edges` — drains the unknown-end expiry of
 *   `remote_follow_edges` (`expireUnknownRemoteFollowEdges`, the same statement
 *   the 30-minute sweep runs, 100k edges a run at most) off-peak, with a TTL the
 *   owner chooses (`RETENTION_EDGE_UNKNOWN_TTL_DAYS`, default 30 = the sweep's).
 *   An edge between two known accounts is never touched. The dry run measures
 *   the share of edges with an unknown end from a 0.1% block sample.
 *
 * SPACE
 *   DELETE frees space INSIDE the tables for reuse once autovacuum has passed:
 *   the tables stop growing for as long as the freed space lasts. It does not
 *   shrink the volume; that needs `VACUUM FULL` or `pg_repack`, an owner call.
 *
 * SAFETY
 *   - `DRY_RUN` defaults to true: it reports, per deadline, what it would delete
 *     and writes nothing, not even its cursors. A live run requires
 *     `CONFIRM_ADMIN_MUTATION=pruneFederatedRetention`.
 *   - A hard cap per night (`RETENTION_MAX_DELETES`, default 10 000, never over
 *     100 000), counted in the database and shared with the nightly job.
 *   - Small batches over a primary-key range, deleted by primary key, resumable
 *     from a cursor per deadline (`admin_script_cursors`).
 *   - Before every deletion: what people here did since is read again, and Oxy
 *     and the follows are asked again about the posts' authors and conversations.
 *   - Load control (`services/federation/retention/gate.ts`): batches run only
 *     inside `RETENTION_WINDOW_UTC` (default 02-07) and never 01:00-02:00 UTC,
 *     rest at least as long as they took, back off when slow or failing, and the
 *     run stops (exit 75) when that does not help.
 *   - A night's Oxy requests are bounded too; a run that reaches the bound stops.
 *
 * ENV
 *   DRY_RUN=false                       live run (default: dry run)
 *   CONFIRM_ADMIN_MUTATION              must equal `pruneFederatedRetention` for a live run
 *   RETENTION_PHASES                    `holds`, `posts`, `follow-edges` (default the last two)
 *   COMMUNITY_NOTE_SUBJECTS             phase `holds`: post ids, separated by commas or spaces
 *   COMMUNITY_NOTE_SUBJECTS_TOTAL       phase `holds`: how many the whole export holds
 *   COMMUNITY_NOTE_EXPORT_IS_EMPTY      phase `holds`: must be `true` for a total of 0
 *   RETENTION_POST_MAX_AGE_DAYS         the longer deadline: default and minimum 90
 *   RETENTION_SHORT_AGE_DAYS            the shorter deadline: default and minimum 30
 *   RETENTION_MAX_DELETES               posts deleted per night: default 10000, at most 100000
 *   RETENTION_LIMIT                     posts read this run (dry run default 20000)
 *   RETENTION_START_AT                  ISO date: walk from the posts imported then (sampling)
 *   RETENTION_EDGE_UNKNOWN_TTL_DAYS     default 30
 *   RETENTION_BATCH_SIZE                default 200 posts (at most 500) / 5000 edges per statement
 *   RETENTION_WINDOW_UTC                `HH-HH` or `always` (default 02-07)
 *   RETENTION_SLOW_BATCH_MS             default 10000
 *   RESET_CURSOR=1                      forget recorded progress
 *
 * RUN AS AN ECS ONE-SHOT (dry run first):
 *   bun packages/backend/dist/src/scripts/pruneFederatedRetention.js
 *   DRY_RUN=false CONFIRM_ADMIN_MUTATION=pruneFederatedRetention \
 *     bun packages/backend/dist/src/scripts/pruneFederatedRetention.js
 */

import { sql, type SQL } from 'drizzle-orm';
import { connectPostgres, getDb } from '../db/postgres';
import { expireUnknownRemoteFollowEdges } from '../db/federation/remoteGraphRepository';
import { unknownEdgeExpiryCutoff } from '../connectors/remoteGraphMirror';
import { BRIDGY_BSKY_ACTOR_PREFIX } from '../connectors/shared/bridgyActor';
import {
  createRetentionGate,
  parseRetentionWindow,
  RetentionStoppedError,
  type RetentionGate,
  type RetentionStopReason,
} from '../services/federation/retention/gate';
import {
  importCommunityNoteSubjects,
  type NoteImport,
} from '../services/federation/retention/holds';
import { RETENTION_SCRIPT_NAME } from '../services/federation/retention/night';
import { RETENTION_LANES } from '../services/federation/retention/policy';
import {
  prunePosts,
  type PostRetentionReport,
  type PrunePostsOptions,
} from '../services/federation/retention/prunePosts';
import { logger } from '../utils/logger';
import { closeAdminScriptResources } from './lib/adminScriptLifecycle';
import { assertAdminMutationAllowed } from './lib/adminScriptSafety';

export const SCRIPT_NAME = RETENTION_SCRIPT_NAME;

const DAY_MS = 24 * 60 * 60 * 1000;

export const DEFAULT_EDGE_UNKNOWN_TTL_DAYS = 30;
export const DEFAULT_EDGE_BATCH_SIZE = 5_000;
const MAX_POST_BATCH_SIZE = 500;
/** The exit code of a run the gate stopped: work is left, re-run it later. */
export const EXIT_RETENTION_STOPPED = 75;

const PHASES = ['holds', 'posts', 'follow-edges'] as const;
export type RetentionPhase = (typeof PHASES)[number];
const DEFAULT_PHASES: readonly RetentionPhase[] = ['posts', 'follow-edges'];

export interface FederatedRetentionOptions
  extends Omit<PrunePostsOptions, 'batchSize' | 'scanLimit' | 'gate'> {
  phases?: readonly RetentionPhase[];
  postBatchSize?: number;
  /** Posts read this run. */
  limit?: number;
  edgeUnknownTtlDays?: number;
  edgeBatchSize?: number;
  gate?: RetentionGate;
  /** Phase `holds`: some of the exported community-note subjects, and how many there are. */
  communityNotes?: { subjects: readonly string[]; total: number; confirmEmpty?: boolean };
}

export interface EdgeRetentionReport {
  cutoff: Date;
  estimatedEdges: number;
  sampled: number;
  sampledUnknownEnd: number;
  sampledExpirable: number;
  deleted: number;
  stopped?: RetentionStopReason;
}

export interface FederatedRetentionReport {
  dryRun: boolean;
  /** Phase `holds`. A dry run imports nothing. */
  holds?: { given: number; total: number } & Partial<NoteImport>;
  posts?: PostRetentionReport;
  followEdges?: EdgeRetentionReport;
}

/** No window, no rest and no giving up: in-process callers and the suites. */
const openGate: RetentionGate = { async beforeBatch() {}, failed() {} };

/** Measure (dry run) or drain (live) the unknown-end expiry of `remote_follow_edges`. */
export async function pruneFollowEdges(
  opts: FederatedRetentionOptions,
): Promise<EdgeRetentionReport> {
  const now = opts.now ?? new Date();
  const ttlDays = opts.edgeUnknownTtlDays ?? DEFAULT_EDGE_UNKNOWN_TTL_DAYS;
  if (!(ttlDays >= 1)) throw new Error(`[${SCRIPT_NAME}] edge TTL must be at least 1 day`);
  const cutoff = unknownEdgeExpiryCutoff(now, ttlDays * DAY_MS);
  const batchSize = opts.edgeBatchSize ?? DEFAULT_EDGE_BATCH_SIZE;
  const gate = opts.gate ?? openGate;

  const [estimate] = await getDb().execute<{ estimate: number }>(sql`
    select greatest(reltuples, 0)::bigint::int as estimate from pg_class
    where oid = 'remote_follow_edges'::regclass
  `);
  // A 0.1% block sample: about 550 pages of the production heap, never the whole table.
  const [sample] = await getDb().execute<{
    sampled: number;
    unknown_end: number;
    expirable: number;
  }>(sql`
    with s as (
      select e.last_seen_at,
        not (${knownNode(sql`src.uri`)} and ${knownNode(sql`dst.uri`)}) as unknown_end
      from remote_follow_edges e tablesample system (0.1)
      join remote_actor_refs src on src.id = e.source_id
      join remote_actor_refs dst on dst.id = e.target_id
    )
    select count(*)::int as sampled,
      count(*) filter (where unknown_end)::int as unknown_end,
      count(*) filter (where unknown_end and last_seen_at < ${cutoff.toISOString()}::timestamptz)::int as expirable
    from s
  `);
  const report: EdgeRetentionReport = {
    cutoff,
    estimatedEdges: Number(estimate?.estimate ?? 0),
    sampled: Number(sample?.sampled ?? 0),
    sampledUnknownEnd: Number(sample?.unknown_end ?? 0),
    sampledExpirable: Number(sample?.expirable ?? 0),
    deleted: 0,
  };
  if (opts.dryRun) return report;

  try {
    for (;;) {
      await gate.beforeBatch();
      const deleted = await expireUnknownRemoteFollowEdges(cutoff, batchSize);
      report.deleted += deleted;
      if (deleted < batchSize) break;
    }
  } catch (error) {
    if (!(error instanceof RetentionStoppedError)) throw error;
    report.stopped = error.reason;
  }
  return report;
}

/** The same known-account test as `remoteGraphRepository`'s `knownNodeSql`. */
function knownNode(node: SQL): SQL {
  return sql`exists (select 1 from federated_actors fa
    where fa.uri = any(array[${node}, ${BRIDGY_BSKY_ACTOR_PREFIX} || ${node}])
      and fa.oxy_user_id is not null)`;
}

/** Every phase asked for. The CALLER owns the connection lifecycle, so a test can run it in-process. */
export async function pruneFederatedRetention(
  opts: FederatedRetentionOptions,
): Promise<FederatedRetentionReport> {
  const phases = opts.phases ?? DEFAULT_PHASES;
  const report: FederatedRetentionReport = { dryRun: opts.dryRun };
  if (phases.includes('holds')) {
    if (!opts.communityNotes) {
      throw new Error(`[${SCRIPT_NAME}] phase holds needs the exported community-note subjects`);
    }
    const { subjects, total, confirmEmpty } = opts.communityNotes;
    report.holds = {
      given: subjects.length,
      total,
      ...(opts.dryRun ? {} : await importCommunityNoteSubjects(subjects, total, { confirmEmpty })),
    };
  }
  if (phases.includes('posts')) {
    const { postBatchSize, limit, gate = openGate, ...options } = opts;
    report.posts = await prunePosts({
      ...options,
      batchSize: postBatchSize,
      scanLimit: limit,
      gate,
    });
    // A cap reached leaves the edges their turn; a gate that closed does not.
    const { stopped } = report.posts;
    if (stopped && stopped !== 'night-cap' && stopped !== 'scan-cap') return report;
  }
  if (phases.includes('follow-edges')) report.followEdges = await pruneFollowEdges(opts);
  return report;
}

// ── CLI ─────────────────────────────────────────────────────────────────────

function positiveIntEnv(name: string): number | undefined {
  const raw = process.env[name]?.trim();
  if (!raw) return undefined;
  const value = Number.parseInt(raw, 10);
  if (!Number.isFinite(value) || value <= 0 || String(value) !== raw) {
    throw new Error(`${name} must be a positive integer (got "${raw}")`);
  }
  return value;
}

function readPhases(): readonly RetentionPhase[] {
  const raw = process.env.RETENTION_PHASES?.trim();
  if (!raw) return DEFAULT_PHASES;
  return raw.split(',').map((name) => {
    const phase = PHASES.find((known) => known === name.trim());
    if (!phase) throw new Error(`RETENTION_PHASES: unknown phase "${name.trim()}"`);
    return phase;
  });
}

function readCommunityNotes(): FederatedRetentionOptions['communityNotes'] {
  const total = process.env.COMMUNITY_NOTE_SUBJECTS_TOTAL?.trim();
  if (!total) return undefined;
  if (!/^(0|[1-9][0-9]*)$/.test(total)) {
    throw new Error(`COMMUNITY_NOTE_SUBJECTS_TOTAL must be a whole number (got "${total}")`);
  }
  const subjects = (process.env.COMMUNITY_NOTE_SUBJECTS ?? '').split(/[\s,]+/).filter(Boolean);
  const confirmEmpty = process.env.COMMUNITY_NOTE_EXPORT_IS_EMPTY?.trim() === 'true';
  return { subjects, total: Number(total), confirmEmpty };
}

/** A run stopped by its gate leaves work to resume; a reached cap is a finished run. */
function exitCode(report: FederatedRetentionReport): number {
  const stopped = report.posts?.stopped ?? report.followEdges?.stopped;
  // Resuming does not help: the import comes first.
  if (stopped === 'backfill-required' || report.holds?.contradicts) return 1;
  if (stopped && stopped !== 'night-cap' && stopped !== 'scan-cap') return EXIT_RETENTION_STOPPED;
  const lanes = report.posts ? Object.values(report.posts.lanes) : [];
  if (lanes.some((lane) => lane.preflightBlocked > 0)) return 1;
  return (report.posts?.cursorWriteFailed ?? 0) > 0 ? 1 : 0;
}

async function main(): Promise<number> {
  const dryRun = (process.env.DRY_RUN ?? 'true').trim().toLowerCase() !== 'false';
  assertAdminMutationAllowed({ scriptName: SCRIPT_NAME, dryRun });
  const startRaw = process.env.RETENTION_START_AT?.trim();
  const startAt = startRaw ? new Date(startRaw) : undefined;
  if (startAt && Number.isNaN(startAt.getTime())) {
    throw new Error(`RETENTION_START_AT=${startRaw} is not a date`);
  }
  const batchSize = positiveIntEnv('RETENTION_BATCH_SIZE');
  const options: FederatedRetentionOptions = {
    dryRun,
    phases: readPhases(),
    communityNotes: readCommunityNotes(),
    standardAgeDays: positiveIntEnv('RETENTION_POST_MAX_AGE_DAYS'),
    shortAgeDays: positiveIntEnv('RETENTION_SHORT_AGE_DAYS'),
    maxDeletes: positiveIntEnv('RETENTION_MAX_DELETES'),
    edgeUnknownTtlDays: positiveIntEnv('RETENTION_EDGE_UNKNOWN_TTL_DAYS'),
    postBatchSize: batchSize && Math.min(batchSize, MAX_POST_BATCH_SIZE),
    edgeBatchSize: batchSize,
    limit: positiveIntEnv('RETENTION_LIMIT'),
    startAt,
    resetCursor: ['1', 'true', 'yes'].includes(
      (process.env.RESET_CURSOR ?? '').trim().toLowerCase(),
    ),
    gate: createRetentionGate({
      window: parseRetentionWindow(process.env.RETENTION_WINDOW_UTC),
      slowBatchMs: positiveIntEnv('RETENTION_SLOW_BATCH_MS'),
    }),
  };

  await connectPostgres();
  logger.info(`[${SCRIPT_NAME}] starting`, { dryRun, phases: options.phases });
  const report = await pruneFederatedRetention(options);
  if (report.holds) logger.info(`[${SCRIPT_NAME}] community-note holds`, { ...report.holds });
  if (report.posts) {
    const { lanes, ...totals } = report.posts;
    logger.info(`[${SCRIPT_NAME}] posts`, totals);
    // Per deadline. `deletableByType` is counted at selection: on a dry run these
    // would go, on a live run they were offered to the delete.
    for (const lane of RETENTION_LANES) {
      const { keptBy, deletableByType, ...counts } = lanes[lane];
      logger.info(`[${SCRIPT_NAME}] deadline`, counts);
      logger.info(`[${SCRIPT_NAME}] deadline kept by reason`, { lane, ...keptBy });
      logger.info(`[${SCRIPT_NAME}] deadline deletable by type`, { lane, ...deletableByType });
    }
  }
  if (report.followEdges) logger.info(`[${SCRIPT_NAME}] follow edges`, { ...report.followEdges });
  return exitCode(report);
}

if (require.main === module) {
  main()
    .then(async (code) => {
      await closeAdminScriptResources();
      process.exit(code);
    })
    .catch(async (error) => {
      logger.error(`[${SCRIPT_NAME}] failed`, {
        reason: error instanceof Error ? error.message : 'unknown',
      });
      await closeAdminScriptResources().catch(() => undefined);
      process.exit(1);
    });
}
