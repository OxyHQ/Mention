/**
 * `moderation_statements` and `moderation_statement_events`: the statements of
 * reasons Mention owes its authors, and what is still to be told to Oxy about
 * each. The writes that must commit with an enforcement take the caller's
 * transaction (`enqueueModerationOutboxEvent`'s rule); reads default to the pool.
 */

import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import { getDb, type DatabaseOrTransaction, type Transaction } from '../postgres';
import { moderationStatementEvents, moderationStatements } from '../schema/moderation';
import type { StatementOfReasonsCreate } from '../../services/moderation/legal/oxyModerationContract';

export type ModerationStatementRow = typeof moderationStatements.$inferSelect;
export type ModerationStatementEventRow = typeof moderationStatementEvents.$inferSelect;
export type ModerationStatementEventType = ModerationStatementEventRow['type'];

export interface NewModerationStatement {
  request: StatementOfReasonsCreate;
  restrictionType: ModerationStatementRow['restrictionType'];
  action: ModerationStatementRow['action'];
  decisionId: string;
  decisionRevision: number;
  caseId: string;
  subjectType: string;
  subjectId: string;
  enforcementId: string;
}

/**
 * Store a statement. `null` when this decision revision and action already have
 * one: the key is unique, so a redelivered decision writes nothing twice.
 */
export async function insertModerationStatement(
  input: NewModerationStatement,
  tx: Transaction,
): Promise<ModerationStatementRow | null> {
  const [row] = await tx
    .insert(moderationStatements)
    .values({
      idempotencyKey: input.request.idempotencyKey,
      subjectOxyUserId: input.request.subjectUserId,
      restrictionType: input.restrictionType,
      action: input.action,
      decisionId: input.decisionId,
      decisionRevision: input.decisionRevision,
      caseId: input.caseId,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      enforcementId: input.enforcementId,
      request: input.request,
    })
    .onConflictDoNothing({ target: moderationStatements.idempotencyKey })
    .returning();
  return row ?? null;
}

export async function findModerationStatement(
  id: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<ModerationStatementRow | undefined> {
  const [row] = await db
    .select()
    .from(moderationStatements)
    .where(eq(moderationStatements.id, id))
    .limit(1);
  return row;
}

/** By Oxy's id: what the appeal screen's deep link carries. */
export async function findModerationStatementByOxyId(
  oxyStatementId: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<ModerationStatementRow | undefined> {
  const [row] = await db
    .select()
    .from(moderationStatements)
    .where(eq(moderationStatements.oxyStatementId, oxyStatementId))
    .limit(1);
  return row;
}

/** Statements Oxy has accepted for these ids, for the inbox's notices. */
export async function findModerationStatementsByOxyIds(
  oxyStatementIds: readonly string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<ModerationStatementRow[]> {
  if (oxyStatementIds.length === 0) return [];
  return db
    .select()
    .from(moderationStatements)
    .where(inArray(moderationStatements.oxyStatementId, [...oxyStatementIds]));
}

/** The restrictions on a subject still in force, newest first: what a `restore` lifts. */
export async function findStatementsInForce(
  subject: { type: string; id: string },
  action: ModerationStatementRow['action'],
  db: DatabaseOrTransaction,
): Promise<ModerationStatementRow[]> {
  return db
    .select()
    .from(moderationStatements)
    .where(
      and(
        eq(moderationStatements.subjectType, subject.type),
        eq(moderationStatements.subjectId, subject.id),
        eq(moderationStatements.action, action),
        isNull(moderationStatements.liftedAt),
      ),
    )
    .orderBy(desc(moderationStatements.createdAt));
}

/** Statements of a case whose appeal is open: a decision at or past its revision answers it. */
export async function findOpenAppealStatements(
  caseId: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<ModerationStatementRow[]> {
  return db
    .select()
    .from(moderationStatements)
    .where(
      and(eq(moderationStatements.caseId, caseId), eq(moderationStatements.appealStatus, 'open')),
    );
}

export async function markStatementLifted(id: string, at: Date, tx: Transaction): Promise<boolean> {
  const rows = await tx
    .update(moderationStatements)
    .set({ liftedAt: at })
    .where(and(eq(moderationStatements.id, id), isNull(moderationStatements.liftedAt)))
    .returning({ id: moderationStatements.id });
  return rows.length === 1;
}

/** An appeal filed: the case is being heard again. */
export async function markAppealOpened(
  id: string,
  appeal: { appealId: string; openedRevision: number; filedAt: Date },
  tx: Transaction,
): Promise<boolean> {
  const rows = await tx
    .update(moderationStatements)
    .set({
      appealStatus: 'open',
      appealId: appeal.appealId,
      appealOpenedRevision: appeal.openedRevision,
      appealFiledAt: appeal.filedAt,
    })
    .where(and(eq(moderationStatements.id, id), isNull(moderationStatements.appealStatus)))
    .returning({ id: moderationStatements.id });
  return rows.length === 1;
}

/** The appeal answered. Only an open appeal can be decided, once. */
export async function markAppealDecided(
  id: string,
  decision: { outcome: NonNullable<ModerationStatementRow['appealOutcome']>; decidedAt: Date },
  tx: Transaction,
): Promise<boolean> {
  const rows = await tx
    .update(moderationStatements)
    .set({
      appealStatus: 'decided',
      appealOutcome: decision.outcome,
      appealDecidedAt: decision.decidedAt,
    })
    .where(and(eq(moderationStatements.id, id), eq(moderationStatements.appealStatus, 'open')))
    .returning({ id: moderationStatements.id });
  return rows.length === 1;
}

export async function markStatementDelivered(
  id: string,
  oxy: { statementId: string; reference: string },
  now: Date = new Date(),
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  await db
    .update(moderationStatements)
    .set({
      oxyStatementId: oxy.statementId,
      oxyReference: oxy.reference,
      deliveredAt: now,
      deliveryError: null,
    })
    .where(eq(moderationStatements.id, id));
}

export async function markStatementUndeliverable(
  id: string,
  reason: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  await db
    .update(moderationStatements)
    .set({ deliveryError: reason.slice(0, 500) })
    .where(eq(moderationStatements.id, id));
}

/** Queue an event owed to Oxy. `null` when this key was already recorded. */
export async function insertStatementEvent(
  input: {
    statementId: string;
    type: ModerationStatementEventType;
    idempotencyKey: string;
    data?: { outcome?: string; factsSummary?: string };
  },
  tx: Transaction,
): Promise<ModerationStatementEventRow | null> {
  const [row] = await tx
    .insert(moderationStatementEvents)
    .values({
      statementId: input.statementId,
      type: input.type,
      idempotencyKey: input.idempotencyKey,
      data: input.data ?? {},
    })
    .onConflictDoNothing({ target: moderationStatementEvents.idempotencyKey })
    .returning();
  return row ?? null;
}

/** The events Oxy has not been told yet, in the order they happened. */
export async function pendingStatementEvents(
  statementId: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<ModerationStatementEventRow[]> {
  return db
    .select()
    .from(moderationStatementEvents)
    .where(
      and(
        eq(moderationStatementEvents.statementId, statementId),
        isNull(moderationStatementEvents.deliveredAt),
      ),
    )
    .orderBy(asc(moderationStatementEvents.sequence));
}

export async function markStatementEventDelivered(
  id: string,
  now: Date = new Date(),
  db: DatabaseOrTransaction = getDb(),
): Promise<void> {
  await db
    .update(moderationStatementEvents)
    .set({ deliveredAt: now })
    .where(eq(moderationStatementEvents.id, id));
}
