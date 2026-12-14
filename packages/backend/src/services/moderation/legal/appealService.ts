import { getDb } from '../../../db/postgres';
import {
  findModerationStatementByOxyId,
  markAppealOpened,
  type ModerationStatementRow,
} from '../../../db/moderation/moderationStatementRepository';
import { ApiError } from '../../../utils/error';
import {
  CaseAppealError,
  crowdSourceCaseAppealGateway,
  type AppealReason,
  type CaseAppealGateway,
} from './caseAppealGateway';
import { recordContestOpened } from './statementIssuer';

/**
 * A person appeals a jury decision Mention made about their content — the
 * `jury_appeal` that Oxy hands to the application holding the CrowdSource case
 * (`contest.handler = 'application'`, oxy `legal-flows-design.md` §1.3).
 *
 * Ownership is Mention's own record (`moderation_statements.subject_oxy_user_id`):
 * Oxy's application read names no subject. Another account's statement answers
 * exactly like no statement.
 */

export interface AppealState {
  status: 'open' | 'decided';
  filedAt: string;
  decidedAt: string | null;
  outcome: 'upheld' | 'overturned' | 'inconclusive' | null;
}

/** The appeal a statement row carries, as the screen reads it. */
export function appealStateOf(row: ModerationStatementRow): AppealState | null {
  if (row.appealStatus === null || row.appealFiledAt === null) return null;
  return {
    status: row.appealStatus,
    filedAt: row.appealFiledAt.toISOString(),
    decidedAt: row.appealDecidedAt?.toISOString() ?? null,
    outcome: row.appealOutcome,
  };
}

export interface FileAppealInput {
  userId: string;
  /** Oxy's statement id, the deep link's. */
  statementId: string;
  reason: AppealReason;
  statement?: string;
}

export async function fileJuryAppeal(
  input: FileAppealInput,
  gateway: CaseAppealGateway = crowdSourceCaseAppealGateway,
): Promise<AppealState> {
  const row = await findModerationStatementByOxyId(input.statementId);
  if (!row || row.subjectOxyUserId !== input.userId) {
    throw new ApiError(404, 'No such statement', 'STATEMENT_NOT_FOUND');
  }
  if (row.appealStatus !== null) {
    throw new ApiError(409, 'This decision was already appealed', 'STATEMENT_APPEAL_EXISTS');
  }
  if (row.liftedAt !== null) {
    throw new ApiError(409, 'This restriction no longer applies', 'STATEMENT_NOT_APPEALABLE');
  }

  let filed: Awaited<ReturnType<CaseAppealGateway['file']>>;
  try {
    filed = await gateway.file({
      caseId: row.caseId,
      appellantOxyUserId: input.userId,
      reason: input.reason,
      ...(input.statement === undefined ? {} : { statement: input.statement }),
      // One filing per statement: a retry, or a double tap, is the same filing.
      idempotencyKey: `mention:appeal:${row.id}`,
    });
  } catch (error: unknown) {
    if (error instanceof CaseAppealError && error.failure === 'not_eligible') {
      throw new ApiError(409, 'This decision cannot be appealed', 'STATEMENT_NOT_APPEALABLE');
    }
    throw new ApiError(
      502,
      'The jury service could not be reached; try again',
      'APPEAL_UNAVAILABLE',
    );
  }

  const filedAt = new Date();
  await getDb().transaction(async (tx) => {
    // Lost the race to a concurrent filing of the same statement: the other one stands.
    if (!(await markAppealOpened(row.id, { ...filed, filedAt }, tx))) return;
    await recordContestOpened(row.id, tx);
  });
  const current = await findModerationStatementByOxyId(input.statementId);
  const state = current ? appealStateOf(current) : null;
  if (!state) throw new ApiError(502, 'The appeal was not recorded', 'APPEAL_UNAVAILABLE');
  return state;
}

/** The statement Mention wrote under this Oxy id, when it is this person's: their appeal state is theirs alone. */
export async function findOwnStatement(
  userId: string,
  oxyStatementId: string,
): Promise<ModerationStatementRow | undefined> {
  const row = await findModerationStatementByOxyId(oxyStatementId);
  return row && row.subjectOxyUserId === userId ? row : undefined;
}

/** Whether Mention wrote this statement (its jury case is Mention's), rather than Oxy or another application. */
export async function mentionWroteStatement(oxyStatementId: string): Promise<boolean> {
  return (await findModerationStatementByOxyId(oxyStatementId)) !== undefined;
}
