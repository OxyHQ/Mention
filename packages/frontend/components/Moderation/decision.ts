import type { StatementView } from '@oxy.so/contracts';
import {
  CONTENT_CLAIM_REFERENCE_PATTERN,
  STATEMENT_ERROR_CODES,
  type StatementContestOutcome,
} from '@oxy.so/contracts/client';
import { normalizeApiError } from '@/utils/apiError';
import { isRecord } from '@/utils/isRecord';

// The subject-facing response in docs/moderation-legal-flows.md. Oxy's
// application-only contest reference is never present on this endpoint.
export type Statement = Omit<StatementView, 'contest'> & {
  contest: Omit<StatementView['contest'], 'reference'>;
};

export interface Appeal {
  status: 'open' | 'decided';
  filedAt: string;
  decidedAt: string | null;
  outcome: StatementContestOutcome | null;
}
export interface CounterNotice {
  claimReference: string | null;
  state: 'available' | 'filed' | 'suit_filed' | 'reinstated';
  reinstateAt: string | null;
}
export interface Decision {
  statement: Statement;
  appeal: Appeal | null;
  counterNotice: CounterNotice | null;
  action: 'appeal' | 'counter_notice' | 'none' | 'redress_only';
}

export const reasons = [
  'context_missing',
  'policy_misapplied',
  'finding_incorrect',
  'exception_applies',
  'not_responsible',
  'procedural_error',
] as const;
export type Reason = (typeof reasons)[number];

export function isDecisionFor(data: Decision, id: string) {
  const statement = data?.statement;
  return (
    statement?.id === id &&
    isRecord(statement.ground) &&
    isRecord(statement.contest) &&
    Array.isArray(statement.events) &&
    Array.isArray(statement.redress) &&
    (statement.territorialScope === null || Array.isArray(statement.territorialScope)) &&
    (data.appeal === null || isRecord(data.appeal)) &&
    (data.counterNotice === null || isRecord(data.counterNotice))
  );
}

// The service decides whether an appeal is available. In particular
// contest.appealable only describes Oxy's own endpoint. An application jury
// can accept an appeal through Mention even when that flag is false.
export function deadlineOf({ statement, appeal, action }: Decision) {
  if (appeal || (action !== 'appeal' && statement.contest.kind !== 'jury_appeal')) return null;
  const time = statement.contest.deadlineAt;
  if (time === null) return null;
  const deadline = Date.parse(time);
  return Number.isFinite(deadline) ? deadline : 0;
}

export function offer(
  page: Decision,
  now = Date.now(),
): 'redress' | 'noticeStatus' | 'notice' | 'none' | 'appealStatus' | 'closed' | 'appeal' {
  const { action, appeal, counterNotice } = page;
  if (action === 'redress_only') return 'redress';
  if (counterNotice) {
    if (counterNotice.state !== 'available') return 'noticeStatus';
    if (
      action === 'counter_notice' &&
      !appeal &&
      counterNotice.claimReference &&
      CONTENT_CLAIM_REFERENCE_PATTERN.test(counterNotice.claimReference)
    )
      return 'notice';
    return 'none';
  }
  if (appeal) return 'appealStatus';
  const deadline = deadlineOf(page);
  if (deadline !== null && deadline <= now) return 'closed';
  return action === 'appeal' ? 'appeal' : 'none';
}

export function decisionFailure(error: unknown) {
  const { status, code } = normalizeApiError(error);
  if (status === 401 || status === 403 || status === 404 || code === 'STATEMENT_NOT_FOUND')
    return 'missing';
  if (status === 410 || code === STATEMENT_ERROR_CODES.appealClosed) return 'closed';
  if (code === STATEMENT_ERROR_CODES.appealExists) return 'exists';
  if (
    status === 409 ||
    code === STATEMENT_ERROR_CODES.notAppealableHere ||
    code === 'STATEMENT_NOT_APPEALABLE'
  )
    return 'notAppealable';
  if (code === 'APPEAL_UNAVAILABLE') return 'unavailable';
  return 'generic';
}

export function rejectedFields(error: unknown): string[] {
  for (const candidate of [error, isRecord(error) ? error.cause : undefined]) {
    if (!isRecord(candidate) || !isRecord(candidate.response)) continue;
    const { data, status } = candidate.response;
    if (status === 400 && isRecord(data) && isRecord(data.fields)) return Object.keys(data.fields);
  }
  return [];
}

type Milestone =
  | 'restricted'
  | 'lifted'
  | 'noticeReleased'
  | 'appealOpened'
  | StatementContestOutcome
  | 'counterNoticeFiled'
  | 'suitFiled'
  | 'reinstated'
  | 'scheduled';

export function timeline({ statement, appeal, counterNotice }: Decision) {
  const rows: { id?: string; kind: Milestone; date: string | null }[] = [
    { kind: 'restricted', date: statement.effectiveAt },
  ];
  for (const { id, type, createdAt: date, data } of statement.events) {
    switch (type) {
      case 'contest_opened':
        rows.push({ id, kind: counterNotice ? 'counterNoticeFiled' : 'appealOpened', date });
        break;
      case 'contest_decided':
        if (counterNotice) {
          if (data?.outcome === 'upheld') rows.push({ id, kind: 'suitFiled', date });
        } else {
          const outcome = data?.outcome ?? appeal?.outcome;
          rows.push({
            id,
            kind: outcome === 'upheld' || outcome === 'overturned' ? outcome : 'inconclusive',
            date,
          });
        }
        break;
      case 'notice_released':
        rows.push({ id, kind: 'noticeReleased', date });
        break;
      case 'restriction_lifted':
        rows.push({ id, kind: counterNotice ? 'reinstated' : 'lifted', date });
        break;
    }
  }
  if (counterNotice) {
    const { state, reinstateAt } = counterNotice;
    if (state === 'filed' && !rows.some((row) => row.kind === 'counterNoticeFiled'))
      rows.push({ kind: 'counterNoticeFiled', date: null });
    if (state === 'suit_filed' && !rows.some((row) => row.kind === 'suitFiled'))
      rows.push({ kind: 'suitFiled', date: null });
    if (state === 'reinstated' && !rows.some((row) => row.kind === 'reinstated'))
      rows.push({ kind: 'reinstated', date: null });
    if (state === 'filed' && reinstateAt) rows.push({ kind: 'scheduled', date: reinstateAt });
  } else if (appeal) {
    if (!statement.events.some((event) => event.type === 'contest_opened'))
      rows.push({ kind: 'appealOpened', date: appeal.filedAt });
    if (
      appeal.status === 'decided' &&
      !statement.events.some((event) => event.type === 'contest_decided')
    ) {
      rows.push({ kind: appeal.outcome ?? 'inconclusive', date: appeal.decidedAt });
    }
  }
  return rows.sort(
    (a, b) => (a.date ? Date.parse(a.date) : Infinity) - (b.date ? Date.parse(b.date) : Infinity),
  );
}

export function webLink(url: string | null) {
  if (!url) return null;
  try {
    const target = new URL(url);
    return target.protocol === 'https:' || target.protocol === 'http:' ? target.href : null;
  } catch {
    return null;
  }
}
