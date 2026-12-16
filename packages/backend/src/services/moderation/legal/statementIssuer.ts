import type { Decision } from '@crowdsource.you/contracts';
import { enqueueModerationOutboxEvent } from '../../../db/moderation/moderationOutboxRepository';
import {
  findOpenAppealStatements,
  findStatementsInForce,
  insertModerationStatement,
  insertStatementEvent,
  markAppealDecided,
  markStatementLifted,
  type ModerationStatementRow,
} from '../../../db/moderation/moderationStatementRepository';
import { loadPostRecord } from '../../../db/posts/postRepository';
import type { Transaction } from '../../../db/postgres';
import { getOwnerId, normalizeAuthorship } from '../../../utils/postAuthorship';
import { logger } from '../../../utils/logger';
import { isFederatedPost } from '../../webshell/indexability';
import { getPrimaryVariant } from '../../posts/postVariants';
import { statementDeliverEventId } from '../ModerationOutboxService';
import { draftJuryStatement, restrictionTypeFor, type StatementedAction } from './statementDraft';
import type { StatementOfReasonsCreate } from './oxyModerationContract';

/**
 * Writing the statements of reasons (DSA art. 17) a jury's decision owes an author, in
 * the same transaction as the enforcement that makes it owed, and queueing what Oxy has
 * to be told. Delivery is `statementDeliveryWorker.ts`; this file never calls Oxy.
 *
 * A statement is written only for what a person can see happen to their own content:
 * `restrict` and `label_sensitive` that were APPLIED (an `observe`-mode plan changed
 * nothing, so there is nothing to explain) on a post or comment written by a local
 * account. A federated post's author is not an Oxy account to tell — their own server
 * is who notifies them.
 */

/** A statement ready to be stored with the enforcement that makes it owed. */
export interface StatementDraft {
  request: StatementOfReasonsCreate;
  action: StatementedAction;
  decisionId: string;
  decisionRevision: number;
  caseId: string;
  subject: { type: string; id: string };
}

export interface DraftStatementInput {
  decision: Pick<Decision, 'id' | 'revision' | 'findings' | 'jury'>;
  caseId: string;
  action: StatementedAction;
  subject: { type: string; id: string };
}

/**
 * Describe the statement a restriction of this subject owes, or `null` when it owes none
 * (nothing to explain it about: the post is gone, federated, or has no local author).
 * Read BEFORE the effect is carried out: a failure here must leave the enforcement
 * unclaimed and retryable, never applied and unannounced.
 */
export async function draftStatementForEnforcement(
  input: DraftStatementInput,
): Promise<StatementDraft | null> {
  if (input.subject.type !== 'post' && input.subject.type !== 'comment') return null;
  const post = await loadPostRecord(input.subject.id);
  if (!post) return null;
  if (isFederatedPost(post)) {
    logger.info('[Moderation] no statement of reasons for a federated post', {
      subjectId: input.subject.id,
    });
    return null;
  }
  const authorId = getOwnerId(normalizeAuthorship(post.authorship)) ?? post.oxyUserId ?? undefined;
  if (!authorId) return null;

  const primary = post.content === undefined ? undefined : getPrimaryVariant(post.content);
  const text = primary?.text?.trim() || post.content?.article?.title?.trim() || null;

  return {
    request: draftJuryStatement({
      decision: input.decision,
      caseId: input.caseId,
      action: input.action,
      subject: { type: input.subject.type, id: input.subject.id, authorId, text },
      effectiveAt: new Date(),
    }),
    action: input.action,
    decisionId: input.decision.id,
    decisionRevision: input.decision.revision,
    caseId: input.caseId,
    subject: input.subject,
  };
}

/** Queue the delivery of one step (`create`, or an event's id) of a statement. */
async function queueDelivery(statementId: string, step: string, tx: Transaction): Promise<void> {
  await enqueueModerationOutboxEvent(
    {
      eventId: statementDeliverEventId(statementId, step),
      kind: 'statement.deliver',
      payload: { statementId },
    },
    tx,
  );
}

/**
 * Store the statement and queue its delivery, in the enforcement's transaction. `null`
 * when this decision revision already has its statement (a redelivery).
 */
export async function recordStatement(
  draft: StatementDraft,
  enforcementId: string,
  tx: Transaction,
): Promise<ModerationStatementRow | null> {
  const row = await insertModerationStatement(
    {
      request: draft.request,
      restrictionType: restrictionTypeFor(draft.action),
      action: draft.action,
      decisionId: draft.decisionId,
      decisionRevision: draft.decisionRevision,
      caseId: draft.caseId,
      subjectType: draft.subject.type,
      subjectId: draft.subject.id,
      enforcementId,
    },
    tx,
  );
  if (row) await queueDelivery(row.id, 'create', tx);
  return row;
}

/**
 * A restriction was undone (`restore`, `unlabel_sensitive` applied): every statement of it
 * still in force is lifted, and Oxy is told so the author is (art. 17: the user is told
 * when the restriction ends, not only when it starts).
 */
export async function recordLiftedStatements(
  subject: { type: string; id: string },
  action: StatementedAction,
  tx: Transaction,
): Promise<number> {
  const inForce = await findStatementsInForce(subject, action, tx);
  let lifted = 0;
  for (const statement of inForce) {
    if (!(await markStatementLifted(statement.id, new Date(), tx))) continue;
    const event = await insertStatementEvent(
      {
        statementId: statement.id,
        type: 'restriction_lifted',
        idempotencyKey: `moderation:lifted:${statement.id}`,
      },
      tx,
    );
    if (event) await queueDelivery(statement.id, event.id, tx);
    lifted += 1;
  }
  return lifted;
}

/** What a decision at or past an appeal's revision means for the author's contest. */
export function appealOutcomeOf(
  outcome: Decision['outcome'],
): NonNullable<ModerationStatementRow['appealOutcome']> {
  if (outcome === 'no_violation') return 'overturned';
  if (outcome === 'violation') return 'upheld';
  return 'inconclusive';
}

/**
 * A decision arrived for a case: if a statement of it has an open appeal and this decision
 * is the revision that appeal opened (or a later one), the appeal is answered. The author
 * is told the outcome with the reasons (art. 20(5)): an upheld restriction is a decision
 * too, and gets its own notice.
 *
 * Runs BEFORE the decision's enforcement, so the author reads "decided" and then, when the
 * decision restored the content, "lifted", not the other way round.
 */
export async function settleAppealsForDecision(
  decision: Pick<Decision, 'id' | 'revision' | 'outcome' | 'status' | 'publishedAt'>,
  caseId: string,
  tx: Transaction,
): Promise<ModerationStatementRow[]> {
  if (decision.status === 'superseded') return [];
  const settled: ModerationStatementRow[] = [];
  for (const statement of await findOpenAppealStatements(caseId, tx)) {
    if (
      statement.appealOpenedRevision === null ||
      decision.revision < statement.appealOpenedRevision
    ) {
      continue;
    }
    const outcome = appealOutcomeOf(decision.outcome);
    if (
      !(await markAppealDecided(
        statement.id,
        { outcome, decidedAt: new Date(decision.publishedAt) },
        tx,
      ))
    ) {
      continue;
    }
    const event = await insertStatementEvent(
      {
        statementId: statement.id,
        type: 'contest_decided',
        idempotencyKey: `moderation:decided:${statement.id}:${decision.id}`,
        data: { outcome },
      },
      tx,
    );
    if (event) await queueDelivery(statement.id, event.id, tx);
    settled.push(statement);
  }
  return settled;
}

/** The appeal was filed: Oxy is told the contest opened. */
export async function recordContestOpened(statementId: string, tx: Transaction): Promise<void> {
  const event = await insertStatementEvent(
    {
      statementId,
      type: 'contest_opened',
      idempotencyKey: `moderation:contest-opened:${statementId}`,
    },
    tx,
  );
  if (event) await queueDelivery(statementId, event.id, tx);
}
