import { config } from '../../config';
import { ApiError } from '../../utils/error';
import {
  declaredActingFor,
  personActingFor,
  type RequestSafetyContext,
} from '../../utils/safetyRequester';
import { hasMentionPlus } from './mentionPlusAccess';

/**
 * Use the same runtime switch and account grant as insights.
 */
export function mentionPlusEnforced(): boolean {
  return config.insights.plusRequired;
}

function verifiedSubject(req: RequestSafetyContext) {
  const accountId = req.user?.id;
  if (!accountId) return undefined;
  if (req.mcp) {
    if (req.mcp.activeUserId !== accountId) throw new ApiError(403, 'Account access denied');
    const requesterAccountId = req.mcp.requesterAccountId;
    return requesterAccountId && requesterAccountId !== accountId
      ? { accountId, requesterAccountId }
      : { accountId };
  }
  const subject = declaredActingFor(req) ?? personActingFor(req, accountId);
  if (subject.accountId !== accountId) throw new ApiError(403, 'Account access denied');
  return subject;
}

export async function readMentionPlusForRequest(req: RequestSafetyContext): Promise<boolean> {
  const subject = verifiedSubject(req);
  if (!subject) return false;
  try {
    return await hasMentionPlus(subject);
  } catch {
    throw new ApiError(
      503,
      'Could not verify Mention Plus access. Try again shortly.',
      'MENTION_PLUS_ACCESS_UNAVAILABLE',
    );
  }
}

export function isOfficialSchedulingAccount(req: RequestSafetyContext): boolean {
  const subject = verifiedSubject(req);
  return !!subject && config.insights.officialAccountIds.has(subject.accountId);
}

/** Call for scheduling or rescheduling after normal ownership checks. */
export async function requireMentionScheduling(req: RequestSafetyContext): Promise<void> {
  if (!mentionPlusEnforced() || isOfficialSchedulingAccount(req)) return;
  await requireMentionPlus(req, 'Scheduling posts requires Mention Plus.');
}

export async function requireMentionPlus(
  req: RequestSafetyContext,
  message: string,
): Promise<void> {
  if (mentionPlusEnforced() && !(await readMentionPlusForRequest(req))) {
    throw new ApiError(403, message, 'MENTION_PLUS_REQUIRED');
  }
}

/** Free features and default appearances still work if the grant service is down. */
export async function canUseMentionPlus(req: RequestSafetyContext): Promise<boolean> {
  if (!mentionPlusEnforced()) return false;
  try {
    return await readMentionPlusForRequest(req);
  } catch (error) {
    if (error instanceof ApiError && error.code === 'MENTION_PLUS_ACCESS_UNAVAILABLE') return false;
    throw error;
  }
}
