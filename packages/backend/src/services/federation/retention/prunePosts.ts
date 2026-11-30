/**
 * ONE RETENTION RUN over imported federated posts: walk each deadline's posts in
 * import order, decide each batch (`./policy.ts` states the rules) and delete
 * what nothing keeps (`./removal.ts`).
 *
 * The walk is a range scan of the primary key (`./policy.ts`, the id space), so
 * it needs no index of its own and reads no post outside a deadline's range. The
 * two deadlines take turns, batch by batch. Each keeps its own cursor in
 * `admin_script_cursors`, moved after every batch: a run that stops resumes there,
 * and the standard deadline starts over once it has walked its whole range. A dry
 * run keeps no cursor: it reads runs of posts spread over each deadline's range.
 *
 * A live run first reads what people here did (`./sweep.ts`), and asks again
 * before every deletion. It refuses to start until the community notes written
 * before holds were recorded have been imported (`./holds.ts`).
 *
 * A batch that fails (a statement or lock timeout, a lost connection, Oxy not
 * answering) is retried smaller after a rest; one post that still fails is left
 * behind, kept. Too many failures or slow batches in a row stop the run.
 */

import { sqlStateOf } from '@oxy.so/db';
import { chunk } from '@oxy.so/utils/text';
import { sql } from 'drizzle-orm';
import { invalidateMany } from '../../posts/postDetailCache';
import { DeletionPreflightError } from '../../../scripts/lib/adminDeletionPreflight';
import {
  clearAdminScriptCursor,
  readAdminScriptCursor,
  recordAdminScriptCursor,
} from '../../../scripts/lib/adminScriptCursor';
import { logger } from '../../../utils/logger';
import type { lookupOxyUsers } from '../../../utils/oxyUserLookup';
import { withStatementTimeout } from '../../../utils/withStatementTimeout';
import {
  type AccountReader,
  createAccountReader,
  RetentionAccountsUnknownError,
  RetentionOxyBudgetError,
} from './accounts';
import {
  type ConversationReader,
  type Conversations,
  createConversationReader,
} from './conversation';
import { loadFacts, type PostFacts } from './facts';
import {
  isTransientDatabaseError,
  type RetentionGate,
  RetentionStoppedError,
  type RetentionStopReason,
} from './gate';
import { communityNotesImported, holdAnswered } from './holds';
import { RETENTION_LIMITS } from './limits';
import {
  addNightOxyRequests,
  addNightScanned,
  nightDeleted,
  nightKey,
  nightOxyRequests,
  RETENTION_SCRIPT_NAME,
} from './night';
import {
  daysBefore,
  DEFAULT_NIGHTLY_DELETES,
  ID_SEGMENTS,
  type IdSegment,
  idFloor,
  idTime,
  importedAt,
  type LaneRules,
  laneRules,
  MAX_NIGHTLY_DELETES,
  nightlyScanLimit,
  POST_KEEP_REASONS,
  type PostKeepReason,
  RETENTION_LANES,
  type RetentionDeadlines,
  type RetentionLane,
  segmentRange,
} from './policy';
import { createQualityReader, type QualityReader } from './quality';
import { removePosts } from './removal';
import { createSweep } from './sweep';

/** A dry run is a sample unless the caller asks for more: reads cost IO too. */
export const DEFAULT_DRY_RUN_LIMIT = 20_000;

export interface PrunePostsOptions extends Partial<RetentionDeadlines> {
  /** Report what would be deleted and write nothing, not even a cursor. */
  dryRun: boolean;
  now?: Date;
  batchSize?: number;
  /** Posts read this run, both deadlines together. */
  scanLimit?: number;
  /** Posts deleted this NIGHT, by every run of it together. */
  maxDeletes?: number;
  /** Walk from the posts imported at this time instead of from the saved cursors. */
  startAt?: Date;
  /** Oxy requests this NIGHT, by every run of it together. */
  maxOxyRequests?: number;
  /** Forget both cursors first (a live run only). */
  resetCursor?: boolean;
  gate: RetentionGate;
  lookup?: typeof lookupOxyUsers;
  maxHistoryReads?: number;
}

export interface LaneReport {
  lane: RetentionLane;
  /** The deadline: imported before this. */
  importedBefore: Date;
  scanned: number;
  /** External posts the walk visited (the rest are native, kept). */
  external: number;
  /** Nothing keeps them: would be deleted (dry run), or were offered to the delete. */
  deletable: number;
  deleted: number;
  deletableByType: Record<string, number>;
  /**
   * Posts kept, per reason. What the database and the dates say is counted for
   * every post; the quality, account and conversation checks run in that order,
   * each only on posts nothing before it kept.
   */
  keptBy: Record<PostKeepReason, number>;
  /** What keeping every reply linked to nothing (`unlinkedReply`) amounts to. */
  unlinked: UnlinkedShare;
  /** Posts the delete's own re-check kept (something changed since the batch was read). */
  keptAtDelete: number;
  /** Batches the preflight refused; nothing in them was deleted. */
  preflightBlocked: number;
  failedBatches: number;
  /** Posts left behind, kept, because they could not be decided on. */
  skipped: number;
  passCompleted: boolean;
}

export interface UnlinkedShare {
  /** External posts read that are replies linked to no parent and no thread. */
  replies: number;
  /** `replies` over every external post read. */
  share: number;
  /**
   * Of those, the ones nothing else would keep: what the rule alone saves. A dry
   * run only, which asks the other rules about them.
   */
  onlyRule?: number;
}

export interface PostRetentionReport {
  dryRun: boolean;
  night: string;
  scanned: number;
  deletable: number;
  deleted: number;
  lanes: Record<RetentionLane, LaneReport>;
  cursorWriteFailed: number;
  stopped?: RetentionStopReason;
}

// ── The walk ────────────────────────────────────────────────────────────────

/** A range of one segment's ids still to be read: `after < id < before`. */
interface Span {
  segment: IdSegment;
  after: string;
  before: string;
  /** The spans of one stratum share its quota of posts. */
  stratum: number;
}

interface Walk {
  rules: LaneRules;
  /** What is left to read, in order. */
  spans: Span[];
  /** Posts a stratum is read for before the walk goes on to the next. */
  quota: number;
  /** Posts read of the current stratum. */
  taken: number;
  /** Where the walk got to: the saved cursor. */
  position: { segment: IdSegment; after: string };
  /** A sample, not a pass over the whole range. */
  sampled: boolean;
  /** Posts scanned since this pass began. */
  inPass: number;
  done: boolean;
  failures: number;
  report: LaneReport;
}

const scopeOf = (lane: RetentionLane): string => `posts:${lane}`;
const encodeCursor = ({ position }: Walk): string => `${position.segment}|${position.after}`;

function decodeCursor(raw: string): { segment: IdSegment; after: string } | null {
  const [segment, after] = raw.split('|');
  const known = ID_SEGMENTS.find((name) => name === segment);
  return known && after ? { segment: known, after } : null;
}

/** The later of two ids of one segment: both start with the time, so text order is time order. */
const later = (a: string, b: string): string => (a > b ? a : b);

/** The whole of a deadline's range, from `startAt` if given: one stratum a segment. */
function wholeRange(rules: LaneRules, now: Date, startAt?: Date): Span[] {
  return ID_SEGMENTS.map((segment, stratum) => {
    const { after, before } = segmentRange(segment, rules, now);
    return {
      segment,
      after: startAt ? later(after, idFloor(segment, startAt)) : after,
      before,
      stratum,
    };
  });
}

/** When the oldest post was imported, as its id says it. */
async function oldestImport(now: Date): Promise<Date> {
  const times: number[] = [now.getTime()];
  for (const segment of ID_SEGMENTS) {
    const everything = segmentRange(segment, { ...laneRules()[0], minAgeDays: 0 }, now);
    const [row] = await withStatementTimeout(RETENTION_LIMITS.statementTimeoutMs, (tx) =>
      tx.execute<{ id: string }>(sql`
        select id from posts
        where id > ${everything.after} and id < ${everything.before} order by id limit 1
      `),
    );
    const minted = row ? idTime(row.id, now) : null;
    if (minted) times.push(minted.getTime());
  }
  return new Date(Math.min(...times));
}

/**
 * A deadline's range cut into equal stretches of import time, each read from its
 * start: what a dry run reports then speaks for the whole range, not its oldest
 * end.
 */
async function sampleSpans(rules: LaneRules, now: Date): Promise<Span[]> {
  const to = daysBefore(now, rules.minAgeDays).getTime();
  const from = (
    rules.maxAgeDays === undefined ? await oldestImport(now) : daysBefore(now, rules.maxAgeDays)
  ).getTime();
  if (from >= to) return [];
  const width = (to - from) / RETENTION_LIMITS.sampleStrata;
  return Array.from({ length: RETENTION_LIMITS.sampleStrata }, (_, stratum) => {
    const start = new Date(from + Math.floor(stratum * width));
    const end = new Date(from + Math.floor((stratum + 1) * width));
    return ID_SEGMENTS.map((segment) => {
      const range = segmentRange(segment, rules, now);
      return {
        segment,
        after: later(range.after, idFloor(segment, start)),
        before:
          stratum === RETENTION_LIMITS.sampleStrata - 1 ? range.before : idFloor(segment, end),
        stratum,
      };
    }).filter((span) => span.after < span.before);
  }).flat();
}

async function startWalk(
  rules: LaneRules,
  options: PrunePostsOptions,
  now: Date,
  scanLimit: number,
): Promise<Walk> {
  const sampled = options.dryRun && !options.startAt;
  const spans = sampled ? await sampleSpans(rules, now) : wholeRange(rules, now, options.startAt);
  const walk: Walk = {
    rules,
    spans,
    quota: sampled
      ? Math.ceil(scanLimit / (RETENTION_LANES.length * RETENTION_LIMITS.sampleStrata))
      : Number.POSITIVE_INFINITY,
    taken: 0,
    position: { segment: ID_SEGMENTS[0], after: spans[0]?.after ?? '' },
    sampled,
    inPass: 0,
    done: spans.length === 0,
    failures: 0,
    report: {
      lane: rules.lane,
      importedBefore: daysBefore(now, rules.minAgeDays),
      scanned: 0,
      external: 0,
      deletable: 0,
      deleted: 0,
      deletableByType: {},
      keptBy: Object.fromEntries(POST_KEEP_REASONS.map((reason) => [reason, 0])) as Record<
        PostKeepReason,
        number
      >,
      unlinked: { replies: 0, share: 0, ...(options.dryRun ? { onlyRule: 0 } : {}) },
      keptAtDelete: 0,
      preflightBlocked: 0,
      failedBatches: 0,
      skipped: 0,
      passCompleted: false,
    },
  };
  if (options.dryRun || options.startAt || options.resetCursor) return walk;
  const saved = await readAdminScriptCursor(RETENTION_SCRIPT_NAME, scopeOf(rules.lane));
  // A finished pass of a lane that starts over begins again at the oldest post.
  if (!saved || (saved.completedAt && rules.restarts)) return walk;
  const position = decodeCursor(saved.cursor);
  if (!position) return walk;
  walk.spans = spans.slice(spans.findIndex((span) => span.segment === position.segment));
  // A deadline's range moves forward: a cursor left behind it is brought up.
  walk.spans[0].after = later(position.after, walk.spans[0].after);
  walk.position = { segment: position.segment, after: walk.spans[0].after };
  walk.inPass = saved.scanned;
  return walk;
}

/** Leave the current span, and its whole stratum when `stratum` is set. */
function leaveSpan(walk: Walk, stratum = false): void {
  const [current] = walk.spans;
  do walk.spans.shift();
  while (stratum && walk.spans[0]?.stratum === current.stratum);
  const next = walk.spans[0];
  if (!next) return;
  if (next.stratum !== current.stratum) walk.taken = 0;
  walk.position = { segment: next.segment, after: next.after };
}

async function readPage({ spans: [span] }: Walk, limit: number): Promise<string[]> {
  const rows = await withStatementTimeout(RETENTION_LIMITS.statementTimeoutMs, (tx) =>
    tx.execute<{ id: string }>(sql`
      select id from posts
      where id > ${span.after} and id < ${span.before}
      order by id
      limit ${limit}
    `),
  );
  return rows.map((row) => row.id);
}

// ── The decision ────────────────────────────────────────────────────────────

/** What the database and the dates alone say keeps a post. */
export function directReasons(post: PostFacts, importedBefore: Date, now: Date): PostKeepReason[] {
  const reasons = [...post.reasons];
  const imported = importedAt(post, now);
  if (!imported) reasons.push('unknownImportTime');
  else if (imported >= importedBefore) reasons.push('tooRecent');
  if (!post.ownerId && !reasons.includes('local')) reasons.push('unknownAuthor');
  return reasons;
}

/** The reasons that keep a post however old it gets: what a conversation looks for. */
function keptForGoodBy(accounts: AccountReader, now: Date) {
  const farFuture = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  return async (posts: readonly PostFacts[]): Promise<Set<string>> => {
    const kept = new Set<string>();
    const undecided: PostFacts[] = [];
    for (const post of posts) {
      // `referenced` is not permanent by itself: a remote reply keeps nobody.
      const permanent = directReasons(post, farFuture, now).some(
        (reason) => reason !== 'referenced',
      );
      if (permanent) kept.add(post.id);
      else undecided.push(post);
    }
    const { reasons } = await accounts.read(undecided);
    for (const id of reasons.keys()) kept.add(id);
    return kept;
  };
}

interface Readers {
  accounts: AccountReader;
  quality: QualityReader;
  conversation: ConversationReader;
}

interface Decision {
  doomed: PostFacts[];
  /** The conversation read around each doomed post that has one. */
  members: Conversations['members'];
  remote: Set<string>;
  external: number;
  keptBy: PostKeepReason[];
  /** Posts somebody here keeps that answer another: what they answer is held. */
  keptAnswers: string[];
  /** External posts that are replies linked to nothing. */
  unlinkedReplies: number;
  /** Of those, how many nothing else keeps; counted when asked to. */
  onlyUnlinked: number;
}

/** Reasons that keep a post only for now. */
const PASSING: ReadonlySet<PostKeepReason> = new Set([
  'referenced',
  'seen',
  'tooRecent',
  'passesQuality',
]);

/**
 * The checks past the database and the dates, each only on posts nothing before it
 * kept. Returns the posts none of them keeps.
 */
async function judge(
  candidates: readonly PostFacts[],
  walk: Walk,
  readers: Readers,
  kept: (post: PostFacts, reasons: readonly PostKeepReason[]) => void,
) {
  let open = [...candidates];
  const keep = (reasonOf: (post: PostFacts) => readonly PostKeepReason[] | undefined): void => {
    open = open.filter((post) => {
      const reasons = reasonOf(post);
      if (!reasons?.length) return true;
      kept(post, reasons);
      return false;
    });
  };

  // Quality first: on the short deadline it settles most posts without asking Oxy.
  if (walk.rules.belowMinimumOnly) {
    const below = await readers.quality(open);
    keep((post) => (below.has(post.id) ? undefined : ['passesQuality']));
  }
  const standing = await readers.accounts.read(open);
  keep((post) => standing.reasons.get(post.id));
  const conversations = await readers.conversation(open);
  keep((post) => {
    const reason = conversations.reasons.get(post.id);
    return reason ? [reason] : undefined;
  });
  return { open, remote: standing.remote, members: conversations.members };
}

async function decide(
  facts: readonly PostFacts[],
  walk: Walk,
  now: Date,
  readers: Readers,
  /** Also ask what the unlinked-reply rule alone keeps (a dry run). */
  measureUnlinked: boolean,
): Promise<Decision> {
  const keptBy: PostKeepReason[] = [];
  const keptAnswers: string[] = [];
  const note = (post: PostFacts, reasons: readonly PostKeepReason[]): void => {
    keptBy.push(...reasons);
    const answers = post.parentPostId ?? post.inReplyTo ?? post.quoteOf ?? post.repostOf;
    if (answers && reasons.some((reason) => !PASSING.has(reason))) keptAnswers.push(post.id);
  };
  const onlyUnlinked: PostFacts[] = [];
  const candidates = facts.filter((post) => {
    const reasons = directReasons(post, walk.report.importedBefore, now);
    note(post, reasons);
    if (measureUnlinked && reasons.length === 1 && reasons[0] === 'unlinkedReply') {
      onlyUnlinked.push(post);
    }
    return reasons.length === 0;
  });
  const external = facts.filter((post) => !post.reasons.includes('local'));
  const { open, remote, members } = await judge(candidates, walk, readers, note);
  // Asked apart and counted nowhere else: these posts are kept either way.
  const alone =
    onlyUnlinked.length > 0 ? await judge(onlyUnlinked, walk, readers, () => {}) : undefined;
  return {
    doomed: open,
    members,
    remote,
    external: external.length,
    keptBy,
    keptAnswers,
    unlinkedReplies: external.filter((post) => post.reasons.includes('unlinkedReply')).length,
    onlyUnlinked: alone?.open.length ?? 0,
  };
}

// ── The run ─────────────────────────────────────────────────────────────────

/** Errors that may pass on their own: the batch is retried, the run goes on. */
function isTransient(error: unknown): boolean {
  return error instanceof RetentionAccountsUnknownError || isTransientDatabaseError(error);
}

export async function prunePosts(options: PrunePostsOptions): Promise<PostRetentionReport> {
  const now = options.now ?? new Date();
  const maxDeletes = options.maxDeletes ?? DEFAULT_NIGHTLY_DELETES;
  if (!(maxDeletes >= 1 && maxDeletes <= MAX_NIGHTLY_DELETES)) {
    throw new Error(
      `[retention] the nightly deletion cap must be 1 to ${MAX_NIGHTLY_DELETES} (got ${maxDeletes})`,
    );
  }
  const scanLimit =
    options.scanLimit ?? (options.dryRun ? DEFAULT_DRY_RUN_LIMIT : nightlyScanLimit(maxDeletes));
  const batchSize = options.batchSize ?? RETENTION_LIMITS.batchSize;
  const lanes = laneRules(options);
  const night = nightKey(now);

  const refused = !options.dryRun && !(await communityNotesImported());
  if (options.resetCursor && !options.dryRun && !refused) {
    for (const { lane } of lanes) {
      await clearAdminScriptCursor(RETENTION_SCRIPT_NAME, scopeOf(lane));
    }
  }
  const walks: Walk[] = [];
  for (const rules of lanes) walks.push(await startWalk(rules, options, now, scanLimit));

  const maxOxyRequests = options.maxOxyRequests ?? RETENTION_LIMITS.maxOxyRequestsPerNight;
  const asked = options.dryRun ? 0 : await nightOxyRequests(night);
  const accounts = createAccountReader({
    lookup: options.lookup,
    maxRequests: Math.max(0, maxOxyRequests - asked),
  });
  const readers: Readers = {
    accounts,
    quality: createQualityReader(options.maxHistoryReads),
    conversation: createConversationReader({ keptForGood: keptForGoodBy(accounts, now) }),
  };
  const sweep = createSweep(now);

  const report: PostRetentionReport = {
    dryRun: options.dryRun,
    night,
    scanned: 0,
    deletable: 0,
    deleted: 0,
    lanes: Object.fromEntries(walks.map((walk) => [walk.rules.lane, walk.report])) as Record<
      RetentionLane,
      LaneReport
    >,
    cursorWriteFailed: 0,
  };
  if (refused) return { ...report, stopped: 'backfill-required' };
  let deletedTonight = options.dryRun ? 0 : await nightDeleted(night);

  const saveCursor = async (walk: Walk, completed = false): Promise<void> => {
    if (options.dryRun) return;
    const ok = await recordAdminScriptCursor(RETENTION_SCRIPT_NAME, scopeOf(walk.rules.lane), {
      cursor: encodeCursor(walk),
      scanned: walk.inPass,
      completed,
    });
    if (!ok) report.cursorWriteFailed += 1;
  };

  const advance = async (walk: Walk, ids: readonly string[]): Promise<void> => {
    const last = ids[ids.length - 1];
    walk.spans[0].after = last;
    walk.position = { segment: walk.spans[0].segment, after: last };
    walk.taken += ids.length;
    walk.inPass += ids.length;
    walk.report.scanned += ids.length;
    report.scanned += ids.length;
    await saveCursor(walk);
    if (!options.dryRun) await addNightScanned(night, ids.length);
    if (walk.taken >= walk.quota) leaveSpan(walk, true);
  };

  /** Count this run's Oxy requests against the night. */
  let charged = 0;
  const chargeOxy = async (): Promise<void> => {
    const spent = accounts.requests() - charged;
    if (options.dryRun || spent === 0) return;
    await addNightOxyRequests(night, spent);
    charged += spent;
  };

  /** One batch of one deadline. Returns whether the night's cap stopped it. */
  const runBatch = async (walk: Walk, ids: readonly string[]): Promise<boolean> => {
    const [clock] = await withStatementTimeout(RETENTION_LIMITS.statementTimeoutMs, (tx) =>
      tx.execute<{ now: string }>(sql`select clock_timestamp() as now`),
    );
    const decision = await decide(await loadFacts(ids), walk, now, readers, options.dryRun);
    let deleted: string[] = [];
    let blocked = false;
    let overCap = 0;
    if (!options.dryRun) {
      for (const slice of chunk(decision.keptAnswers, RETENTION_LIMITS.factsPerStatement)) {
        await holdAnswered(slice, { keepThem: false });
      }
    }
    if (!options.dryRun && decision.doomed.length > 0) {
      // What people did while this batch was being decided on.
      await sweep.catchUp();
      try {
        const removal = await removePosts({
          posts: decision.doomed,
          members: decision.members,
          accounts,
          remote: decision.remote,
          readAt: new Date(clock.now),
          night,
          maxDeletes,
        });
        ({ deleted, overCap } = removal);
        deletedTonight += deleted.length;
        walk.report.deleted += deleted.length;
        report.deleted += deleted.length;
      } catch (error) {
        if (!(error instanceof DeletionPreflightError)) throw error;
        // Fail closed on the batch, never on the run.
        logger.warn('[retention] deletion preflight refused a batch; nothing removed', {
          batchSize: decision.doomed.length,
          blockers: error.blockers,
        });
        walk.report.preflightBlocked += 1;
        blocked = true;
      }
    }

    // Counted once the batch is settled, so a retried batch counts once.
    walk.report.external += decision.external;
    const { unlinked } = walk.report;
    unlinked.replies += decision.unlinkedReplies;
    unlinked.share = walk.report.external > 0 ? unlinked.replies / walk.report.external : 0;
    if (unlinked.onlyRule !== undefined) unlinked.onlyRule += decision.onlyUnlinked;
    walk.report.deletable += decision.doomed.length;
    report.deletable += decision.doomed.length;
    for (const post of decision.doomed) {
      walk.report.deletableByType[post.type] = (walk.report.deletableByType[post.type] ?? 0) + 1;
    }
    for (const reason of decision.keptBy) walk.report.keptBy[reason] += 1;
    if (!options.dryRun && !blocked) {
      walk.report.keptAtDelete += decision.doomed.length - overCap - deleted.length;
    }
    // A batch the cap cut short is not done: the next night reads it again.
    if (overCap === 0) await advance(walk, ids);
    // The pages' cached copies go now rather than when they expire.
    if (deleted.length > 0) await invalidateMany(deleted);
    return overCap > 0;
  };

  try {
    if (!options.dryRun) {
      await options.gate.beforeBatch();
      await sweep.catchUp(options.gate);
    }
    // A turn that found a segment empty ran no batch, so the gate is not told of
    // one: it would read as a fast batch and forget the slow ones before it.
    let ran = true;
    for (let turn = 0; ; turn += 1) {
      const open = walks.filter((walk) => !walk.done);
      if (open.length === 0) break;
      if (report.scanned >= scanLimit) {
        report.stopped = 'scan-cap';
        break;
      }
      if (!options.dryRun && deletedTonight >= maxDeletes) {
        report.stopped = 'night-cap';
        break;
      }
      const walk = open[turn % open.length];
      if (ran) await options.gate.beforeBatch();
      ran = true;
      const sizes = [batchSize, ...RETENTION_LIMITS.retryBatchSizes];
      const size = Math.min(
        sizes[Math.min(walk.failures, sizes.length - 1)],
        batchSize,
        scanLimit - report.scanned,
        walk.quota - walk.taken,
      );
      let ids: string[] = [];
      try {
        ids = await readPage(walk, size);
        if (ids.length === 0) {
          ran = false;
          leaveSpan(walk);
        } else if (await runBatch(walk, ids)) {
          report.stopped = 'night-cap';
          break;
        } else {
          walk.failures = 0;
        }
        if (walk.spans.length === 0) {
          walk.done = true;
          walk.report.passCompleted = !walk.sampled;
          // A lane that only walks forward is never marked finished: it goes on from here.
          if (walk.rules.restarts) await saveCursor(walk, true);
        }
      } catch (error) {
        if (!isTransient(error)) throw error;
        options.gate.failed();
        walk.failures += 1;
        walk.report.failedBatches += 1;
        logger.warn('[retention] batch failed; nothing in it was removed', {
          lane: walk.rules.lane,
          batchSize: ids.length || size,
          sqlState: sqlStateOf(error) ?? null,
          error: error instanceof Error ? error.name : 'unknown',
        });
        // A single post that keeps failing is left behind, kept.
        if (walk.failures >= sizes.length && ids.length === 1) {
          walk.report.skipped += 1;
          await advance(walk, ids);
          walk.done = walk.spans.length === 0;
        }
      } finally {
        await chargeOxy();
      }
    }
  } catch (error) {
    if (error instanceof RetentionStoppedError) report.stopped = error.reason;
    else if (error instanceof RetentionOxyBudgetError) report.stopped = 'oxy-budget';
    else throw error;
  }
  report.cursorWriteFailed += sweep.cursorWriteFailed();
  return report;
}
