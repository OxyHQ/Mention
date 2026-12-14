/**
 * Oxy's statements of reasons (DSA art. 17) and moderation directives, as Mention calls them.
 *
 * The contract is `@oxy.so/contracts` (`moderationStatements`; design in OxyHQ/oxy's legal flows
 * document). Everything Mention needs of it is named here once, so the rest of the backend
 * imports one module and a change of the contract's shape is one place to read. Constants come
 * from the Zod-free `/client` entry; the request and view types are type-only imports.
 */

export {
  MODERATION_DIRECTIVE_ACCOUNT_ENTITY,
  MODERATION_DIRECTIVE_ACK_OUTCOMES,
  MODERATION_DIRECTIVE_ACTIONS,
  MODERATION_DIRECTIVE_LIMITS,
  STATEMENT_CONTEST_HANDLERS,
  STATEMENT_CONTEST_KINDS,
  STATEMENT_CONTEST_OUTCOMES,
  STATEMENT_DECISION_BASES,
  STATEMENT_ERROR_CODES,
  STATEMENT_EVENT_TYPES,
  STATEMENT_GROUND_KINDS,
  STATEMENT_LIMITS,
  STATEMENT_NOTICE_MODES,
  STATEMENT_REDRESS_KINDS,
  STATEMENT_RESTRICTION_TYPES,
  STATEMENT_TRIGGERS,
} from '@oxy.so/contracts/client';

export type {
  ModerationDirectiveAckOutcome,
  ModerationDirectiveAction,
  StatementContestHandler,
  StatementContestKind,
  StatementContestOutcome,
  StatementDecisionBasis,
  StatementEventType,
  StatementGroundKind,
  StatementNoticeMode,
  StatementRedressKind,
  StatementRestrictionType,
  StatementTrigger,
} from '@oxy.so/contracts/client';

export type {
  ModerationDirectiveAck,
  ModerationDirectiveListResponse,
  ModerationDirectiveView,
  StatementCreatedResponse,
  StatementEventCreate,
  StatementEventView,
  StatementOfReasonsCreate,
  StatementRedressView,
  StatementView,
} from '@oxy.so/contracts';
