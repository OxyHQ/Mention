/**
 * Oxy's moderation directives, pulled and carried out (`oxy docs/moderation/legal-flows-design.md` §1.5).
 *
 * Oxy cannot restrict a Mention post, so it keeps an append-only feed of directives
 * (`restrict`, `geo_restrict`, `restore`) and Mention reads it, at most every 60 s and on boot
 * (the first tick runs seconds after leadership is taken). Nothing is mounted inbound.
 *
 * LEADER-GATED, started from `startSchedulers` like the other Oxy pull feeds
 * (`AccountEventReconciliationJob`): one task reads the feed at a time, and a leader hand-over
 * that briefly overlaps is harmless because every directive is applied under the primary key
 * of its row (`applyDirective`): the second pass finds it and only acknowledges again.
 *
 * WHAT MOVES THE CURSOR (the `moderation-directives` row of `oxy_account_event_cursors`, a
 * directive id: uuid v7, so ids order the feed). A directive is acknowledged only after it is
 * applied, and the cursor moves past it only after that: a failure to apply, or to reach Oxy
 * for the ack, stops the tick where it is and the next one reads from the same directive. The
 * one exception is an ack Oxy REFUSES (4xx other than 408/429): it can never succeed on a
 * retry and the directive is already in force here, so it is logged and counted and the feed
 * goes on rather than leave every later order unread.
 *
 * RECONCILIATION (every 15 min): `?active=true` lists the restrictions still in force at Oxy;
 * any of them Mention holds no row for is applied now, and any it holds but Oxy has not
 * seen acknowledged is acknowledged again. State of an entity is its latest directive: a
 * `restore` takes its restriction out of that list.
 */

import { logger } from '../../../utils/logger';
import { metrics } from '../../../utils/metrics';
import { oxyErrorStatus, describeOxyError } from '../../media/oxyFiles/oxyErrors';
import {
  readAccountEventCursor,
  updateAccountEventCursor,
} from '../../../db/accountErasures/accountErasureRepository';
import { getDb } from '../../../db/postgres';
import { inArray } from 'drizzle-orm';
import { appliedModerationDirectives } from '../../../db/schema/moderationDirectives';
import { oxyModerationApi, type OxyModerationApi } from '../legal/oxyModerationClient';
import {
  MODERATION_DIRECTIVE_LIMITS,
  type ModerationDirectiveAck,
  type ModerationDirectiveView,
} from '../legal/oxyModerationContract';
import { applyDirective, recordDirectiveStatement } from './applyDirective';

const LOG_PREFIX = '[ModerationDirectives]';

/** The feed's row in `oxy_account_event_cursors`. */
export const DIRECTIVE_FEED = 'moderation-directives';
export const DIRECTIVE_POLL_INTERVAL_MS = 60 * 1000;
export const DIRECTIVE_RECONCILE_INTERVAL_MS = 15 * 60 * 1000;
const FIRST_POLL_DELAY_MS = 5 * 1000;
const FIRST_RECONCILE_DELAY_MS = 2 * 60 * 1000;
export const DIRECTIVE_PAGE_SIZE = MODERATION_DIRECTIVE_LIMITS.maxPage;
/** Pages per tick, so a long backlog is read over several ticks rather than one unbounded one. */
export const DIRECTIVE_MAX_PAGES = 10;

/** An acknowledgement that did not go through: the directive itself IS applied. */
export class DirectiveAckError extends Error {
  constructor(
    readonly directiveId: string,
    cause: unknown,
  ) {
    super(`directive ${directiveId} acknowledgement failed: ${describeOxyError(cause)}`);
    this.name = 'DirectiveAckError';
    this.cause = cause;
  }
}

/** An ack that Oxy refused and that a retry cannot change. */
function isRefusedAck(error: DirectiveAckError): boolean {
  const status = oxyErrorStatus(error.cause);
  return status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 429;
}

/**
 * Apply one directive, then acknowledge it. Acknowledging again is how a lost ack is repaired,
 * and a directive Oxy already shows acknowledged is not acknowledged a second time.
 */
export async function processDirective(
  directive: ModerationDirectiveView,
  api: OxyModerationApi = oxyModerationApi,
): Promise<void> {
  const result = await applyDirective(directive);
  metrics.incrementCounter('moderation_directive_total', 1, {
    action: directive.action,
    outcome: result.outcome,
  });
  if (result.replayed && directive.acknowledgedAt) return;

  const ack: ModerationDirectiveAck = {
    outcome: result.outcome,
    appliedAt: result.appliedAt.toISOString(),
    // `author` and `files` are how Oxy learns whom to tell about a page it cannot see inside.
    ...(directive.entityType === 'post' && result.facts.author
      ? { author: result.facts.author }
      : {}),
    files: directive.entityType === 'post' ? (result.facts.files ?? []) : [],
  };
  try {
    const answer = await api.acknowledgeDirective(directive.id, ack);
    await recordDirectiveStatement(directive.id, answer.statementId);
  } catch (error) {
    metrics.incrementCounter('moderation_directive_total', 1, {
      action: directive.action,
      outcome: 'unacknowledged',
    });
    throw new DirectiveAckError(directive.id, error);
  }
}

/** Move the feed's cursor forward, never back (two tasks that overlap cannot undo each other). */
async function advanceCursor(to: string): Promise<void> {
  await updateAccountEventCursor(DIRECTIVE_FEED, to, (current) => ({
    cursor: current >= to ? current : to,
    result: undefined,
  }));
}

export interface PollResult {
  pages: number;
  directives: number;
  /** Acknowledgements Oxy refused for good (the directive is in force here). */
  refusedAcks: number;
}

/** Read the feed forward from the stored cursor, carrying out every directive in order. */
export async function pollDirectives(
  api: OxyModerationApi = oxyModerationApi,
): Promise<PollResult> {
  const result: PollResult = { pages: 0, directives: 0, refusedAcks: 0 };
  let cursor = await readAccountEventCursor(DIRECTIVE_FEED);

  for (let page = 0; page < DIRECTIVE_MAX_PAGES; page += 1) {
    const response = await api.listDirectives({
      ...(cursor ? { after: cursor } : {}),
      limit: DIRECTIVE_PAGE_SIZE,
    });
    result.pages += 1;
    // The feed is oldest first; ids are uuid v7, so sorting by id is the same order and cheap insurance.
    const directives = [...response.directives].sort((a, b) => (a.id < b.id ? -1 : 1));
    let last: string | null = null;
    try {
      for (const directive of directives) {
        try {
          await processDirective(directive, api);
        } catch (error) {
          if (!(error instanceof DirectiveAckError) || !isRefusedAck(error)) throw error;
          result.refusedAcks += 1;
          logger.error(`${LOG_PREFIX} Oxy refused an acknowledgement; the directive is applied`, {
            directiveId: directive.id,
            error: error.message,
          });
        }
        result.directives += 1;
        last = directive.id;
      }
    } finally {
      // Whatever was fully handled stays handled, also when a later directive failed.
      if (last) await advanceCursor(last);
    }
    if (!last || directives.length < DIRECTIVE_PAGE_SIZE) break;
    cursor = last;
  }
  return result;
}

export interface ReconcileResult {
  seen: number;
  applied: number;
  reacknowledged: number;
}

/**
 * Bring Mention in step with what Oxy says is in force: a restriction Mention holds no row for
 * is applied, one it holds that Oxy has not seen acknowledged is acknowledged again.
 */
export async function reconcileActiveDirectives(
  api: OxyModerationApi = oxyModerationApi,
): Promise<ReconcileResult> {
  const result: ReconcileResult = { seen: 0, applied: 0, reacknowledged: 0 };
  let after: string | undefined;
  for (let page = 0; page < DIRECTIVE_MAX_PAGES; page += 1) {
    const response = await api.listDirectives({
      active: true,
      limit: DIRECTIVE_PAGE_SIZE,
      ...(after ? { after } : {}),
    });
    const directives = [...response.directives].sort((a, b) => (a.id < b.id ? -1 : 1));
    result.seen += directives.length;
    const known = new Set(
      directives.length
        ? (
            await getDb()
              .select({ id: appliedModerationDirectives.id })
              .from(appliedModerationDirectives)
              .where(
                inArray(
                  appliedModerationDirectives.id,
                  directives.map((directive) => directive.id),
                ),
              )
          ).map((row) => row.id)
        : [],
    );
    for (const directive of directives) {
      const held = known.has(directive.id);
      if (held && directive.acknowledgedAt) continue;
      try {
        await processDirective(directive, api);
        if (held) result.reacknowledged += 1;
        else result.applied += 1;
      } catch (error) {
        if (!(error instanceof DirectiveAckError) || !isRefusedAck(error)) throw error;
        logger.error(`${LOG_PREFIX} Oxy refused an acknowledgement; the directive is applied`, {
          directiveId: directive.id,
          error: error.message,
        });
      }
    }
    const next = response.nextCursor ?? directives.at(-1)?.id;
    if (!next || directives.length < DIRECTIVE_PAGE_SIZE) break;
    after = next;
  }
  return result;
}

export class ModerationDirectiveJob {
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private reconcileTimer: ReturnType<typeof setInterval> | null = null;
  private firstPoll: ReturnType<typeof setTimeout> | null = null;
  private firstReconcile: ReturnType<typeof setTimeout> | null = null;
  private polling: Promise<void> | null = null;
  private reconciling: Promise<void> | null = null;
  private running = false;

  constructor(private readonly api: OxyModerationApi = oxyModerationApi) {}

  start(): void {
    if (this.running) return;
    this.running = true;
    this.pollTimer = setInterval(() => void this.poll(), DIRECTIVE_POLL_INTERVAL_MS);
    this.reconcileTimer = setInterval(() => void this.reconcile(), DIRECTIVE_RECONCILE_INTERVAL_MS);
    this.firstPoll = setTimeout(() => void this.poll(), FIRST_POLL_DELAY_MS);
    this.firstReconcile = setTimeout(() => void this.reconcile(), FIRST_RECONCILE_DELAY_MS);
    for (const timer of [this.pollTimer, this.reconcileTimer, this.firstPoll, this.firstReconcile])
      timer.unref?.();
    logger.info(`${LOG_PREFIX} job started`, {
      pollIntervalMs: DIRECTIVE_POLL_INTERVAL_MS,
      reconcileIntervalMs: DIRECTIVE_RECONCILE_INTERVAL_MS,
    });
  }

  stop(): void {
    this.running = false;
    for (const timer of [this.pollTimer, this.reconcileTimer]) if (timer) clearInterval(timer);
    for (const timer of [this.firstPoll, this.firstReconcile]) if (timer) clearTimeout(timer);
    this.pollTimer = this.reconcileTimer = this.firstPoll = this.firstReconcile = null;
  }

  /** One single-flight read of the feed. Public so a test can drive it. */
  async poll(): Promise<void> {
    if (!this.running || this.polling) return;
    const work = pollDirectives(this.api)
      .then((read) => {
        if (read.directives > 0) logger.info(`${LOG_PREFIX} directives handled`, { ...read });
      })
      .catch((error: unknown) => this.report('read of the feed failed; the cursor stays', error))
      .finally(() => {
        if (this.polling === work) this.polling = null;
      });
    this.polling = work;
    await work;
  }

  /** One single-flight reconciliation against what Oxy lists as in force. */
  async reconcile(): Promise<void> {
    if (!this.running || this.reconciling) return;
    const work = reconcileActiveDirectives(this.api)
      .then((read) => {
        if (read.applied + read.reacknowledged > 0)
          logger.warn(`${LOG_PREFIX} reconciliation repaired directives`, { ...read });
      })
      .catch((error: unknown) => this.report('reconciliation failed', error))
      .finally(() => {
        if (this.reconciling === work) this.reconciling = null;
      });
    this.reconciling = work;
    await work;
  }

  private report(what: string, error: unknown): void {
    metrics.incrementCounter('moderation_directive_total', 1, {
      action: 'feed',
      outcome: 'failed',
    });
    logger.warn(`${LOG_PREFIX} ${what}`, {
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

export const moderationDirectiveJob = new ModerationDirectiveJob();
