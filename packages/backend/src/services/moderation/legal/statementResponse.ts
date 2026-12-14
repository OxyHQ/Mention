import type { ModerationStatementRow } from '../../../db/moderation/moderationStatementRepository';
import { appealStateOf, type AppealState } from './appealService';
import type { StatementEventView, StatementView } from './oxyModerationContract';

/**
 * What `GET /moderation/statements/:id` answers: Oxy's statement as its subject reads it, and
 * what the appeal screen may offer for it. Mention decides `action`; the screen never
 * re-derives it from the contest kind.
 */

export type StatementAction = 'appeal' | 'counter_notice' | 'redress_only' | 'none';

export type CounterNoticeState = 'available' | 'filed' | 'reinstated' | 'suit_filed';

export interface CounterNoticeInfo {
  claimReference: string | null;
  state: CounterNoticeState;
  reinstateAt: string | null;
}

/** A statement as the app reads it: Oxy's view without the application-only `contest.reference`. */
export type PublicStatementView = Omit<StatementView, 'contest'> & {
  contest: Omit<StatementView['contest'], 'reference'>;
};

export interface StatementResponse {
  statement: PublicStatementView;
  action: StatementAction;
  appeal: AppealState | null;
  counterNotice: CounterNoticeInfo | null;
}

/** `reference=OXY-…` of Oxy's counter-notice form link. */
export function claimReferenceOf(url: string | null): string | null {
  if (!url) return null;
  try {
    return new URL(url).searchParams.get('reference');
  } catch {
    return null;
  }
}

function eventData(event: StatementEventView | undefined, key: string): string | null {
  const value = event?.data?.[key];
  return typeof value === 'string' ? value : null;
}

/**
 * The counter-notice's course, read off the statement's events. Oxy appends `contest_opened`
 * when it receives the notice (with the scheduled `reinstateAt`), `restriction_lifted` when the
 * content returns, and `contest_decided` `upheld` when the claimant proves a suit; a key Oxy
 * does not send is simply absent here.
 */
export function counterNoticeOf(view: StatementView): CounterNoticeInfo {
  const events = view.events;
  const opened = [...events].reverse().find((event) => event.type === 'contest_opened');
  let state: CounterNoticeState = 'available';
  if (events.some((event) => event.type === 'restriction_lifted')) state = 'reinstated';
  else if (
    events.some((event) => event.type === 'contest_decided' && event.data?.outcome === 'upheld')
  ) {
    state = 'suit_filed';
  } else if (opened) state = 'filed';
  return {
    claimReference: claimReferenceOf(view.contest.url),
    state,
    reinstateAt: eventData(opened, 'reinstateAt'),
  };
}

/** The jury appeal Oxy holds (handler `oxy`), read off its events when Mention holds none. */
function appealFromEvents(view: StatementView): AppealState | null {
  const opened = view.events.find((event) => event.type === 'contest_opened');
  if (!opened) return null;
  const decided = [...view.events].reverse().find((event) => event.type === 'contest_decided');
  const outcome = eventData(decided, 'outcome');
  return {
    status: decided ? 'decided' : 'open',
    filedAt: opened.createdAt,
    decidedAt: decided?.createdAt ?? null,
    outcome:
      outcome === 'upheld' || outcome === 'overturned' || outcome === 'inconclusive'
        ? outcome
        : null,
  };
}

export function buildStatementResponse(
  view: StatementView,
  local: ModerationStatementRow | undefined,
  now: Date = new Date(),
): StatementResponse {
  const { reference: _reference, ...contest } = view.contest;
  const statement: PublicStatementView = { ...view, contest };

  const appeal = local ? appealStateOf(local) : appealFromEvents(view);
  let action: StatementAction = 'none';
  let counterNotice: CounterNoticeInfo | null = null;

  switch (view.contest.kind) {
    case 'jury_appeal': {
      const open = view.contest.deadlineAt === null || new Date(view.contest.deadlineAt) > now;
      const canAppeal =
        view.contest.handler === 'application'
          ? local !== undefined && local.liftedAt === null
          : view.contest.appealable;
      if (appeal === null && open && canAppeal) action = 'appeal';
      break;
    }
    case 'counter_notice':
      counterNotice = counterNoticeOf(view);
      action = counterNotice.state === 'available' ? 'counter_notice' : 'none';
      break;
    case 'authority_redress':
      action = 'redress_only';
      break;
    case 'none':
      break;
  }
  return { statement, action, appeal, counterNotice };
}
