/**
 * Oxy's statements of reasons (DSA art. 17) and moderation directives, as Mention
 * calls them: the request Mention writes a statement with, what a person reads,
 * and the directives Oxy sends Mention for content Oxy does not host.
 *
 * ONE file mirrors the contract of `@oxy.so/contracts` (`moderationStatements`,
 * oxy PR #2697, `docs/moderation/legal-flows-design.md`) until that package is
 * published with it; then this file becomes a re-export and nothing else in
 * Mention changes. The shapes are copied, never extended: a field Mention needs
 * that is not here is a question for oxy (`~/Oxy/moderation-flows-mention-notes.md`).
 */

export const STATEMENT_RESTRICTION_TYPES = [
  'content_removed',
  'content_disabled',
  'content_demoted',
  'content_geo_restricted',
  'account_limited',
  'account_suspended',
  'account_terminated',
] as const;
export type StatementRestrictionType = (typeof STATEMENT_RESTRICTION_TYPES)[number];

export const STATEMENT_TRIGGERS = [
  'jury_verdict',
  'content_claim',
  'file_block',
  'authority_order',
  'repeat_infringer',
  'application_decision',
] as const;
export type StatementTrigger = (typeof STATEMENT_TRIGGERS)[number];

export const STATEMENT_DECISION_BASES = ['automated', 'jury', 'authority', 'staff'] as const;
export type StatementDecisionBasis = (typeof STATEMENT_DECISION_BASES)[number];

export const STATEMENT_GROUND_KINDS = ['illegal_content', 'terms_violation'] as const;
export type StatementGroundKind = (typeof STATEMENT_GROUND_KINDS)[number];

export const STATEMENT_CONTEST_KINDS = [
  'jury_appeal',
  'counter_notice',
  'authority_redress',
  'none',
] as const;
export type StatementContestKind = (typeof STATEMENT_CONTEST_KINDS)[number];

export const STATEMENT_CONTEST_HANDLERS = ['oxy', 'application'] as const;
export type StatementContestHandler = (typeof STATEMENT_CONTEST_HANDLERS)[number];

export const STATEMENT_NOTICE_MODES = ['deliver', 'delayed', 'withheld'] as const;
export type StatementNoticeMode = (typeof STATEMENT_NOTICE_MODES)[number];

export const STATEMENT_REDRESS_KINDS = [
  'internal_appeal',
  'counter_notice',
  'authority',
  'out_of_court',
  'court',
] as const;
export type StatementRedressKind = (typeof STATEMENT_REDRESS_KINDS)[number];

export const STATEMENT_EVENT_TYPES = [
  'contest_opened',
  'contest_decided',
  'restriction_lifted',
  'notice_released',
] as const;
export type StatementEventType = (typeof STATEMENT_EVENT_TYPES)[number];

export const STATEMENT_CONTEST_OUTCOMES = ['upheld', 'overturned', 'inconclusive'] as const;
export type StatementContestOutcome = (typeof STATEMENT_CONTEST_OUTCOMES)[number];

/** The bounds of a statement (`STATEMENT_LIMITS`). */
export const STATEMENT_LIMITS = {
  maxIdempotencyKey: 200,
  maxFacts: 2000,
  maxSummary: 500,
  maxGroundCode: 120,
  maxLegalGround: 1000,
  maxTermsGround: 1000,
  maxEntityId: 200,
  maxFileIds: 50,
  maxFileId: 64,
  maxAppealStatement: 2000,
} as const;

/** Error codes the statement API answers with (`STATEMENT_ERROR_CODES`). */
export const STATEMENT_ERROR_CODES = {
  idempotencyConflict: 'STATEMENT_IDEMPOTENCY_CONFLICT',
  subjectNotFound: 'SUBJECT_NOT_FOUND',
  notAppealableHere: 'STATEMENT_NOT_APPEALABLE_HERE',
  appealExists: 'STATEMENT_APPEAL_EXISTS',
  appealClosed: 'STATEMENT_APPEAL_CLOSED',
} as const;

/** `POST /moderation/statements` body (`statementOfReasonsCreateSchema`). */
export interface StatementOfReasonsCreate {
  idempotencyKey: string;
  subjectUserId: string;
  restrictionType: StatementRestrictionType;
  trigger: StatementTrigger;
  decisionBasis: StatementDecisionBasis;
  detectionAutomated: boolean;
  decisionAutomated: boolean;
  ground:
    | { kind: 'illegal_content'; code: string; legal: string }
    | { kind: 'terms_violation'; code: string; terms: string };
  facts: string;
  /** Absent for an account-level restriction. */
  content?: { entityType: string; entityId: string; fileIds: string[]; summary: string };
  territorialScope: string[] | null;
  effectiveAt?: string;
  expiresAt: string | null;
  contest: {
    kind: StatementContestKind;
    handler: StatementContestHandler;
    url?: string;
    deadlineAt?: string;
    reference?: Record<string, string>;
  };
  sourceType: string;
  sourceId: string;
  language: string;
}

/** `201` / `200` to a creation (`StatementCreatedResponse`). */
export interface StatementCreatedResponse {
  id: string;
  reference: string;
  contest: { kind: StatementContestKind; handler: StatementContestHandler; url: string | null };
  delivery: { inApp: boolean; email: 'queued' | 'no_address' | 'withheld' };
  replayed: boolean;
}

export interface StatementRedressView {
  kind: StatementRedressKind;
  text: string;
  url: string | null;
  authority: string | null;
  memberState: string | null;
}

export interface StatementEventView {
  id: string;
  type: StatementEventType;
  data: Record<string, unknown>;
  createdAt: string;
}

/** A statement as the person it is about reads it (`StatementView`). */
export interface StatementView {
  id: string;
  reference: string;
  restrictionType: StatementRestrictionType;
  trigger: StatementTrigger;
  decisionBasis: StatementDecisionBasis;
  detectionAutomated: boolean;
  decisionAutomated: boolean;
  ground: { kind: StatementGroundKind; code: string; legal: string | null; terms: string | null };
  facts: string;
  contentSummary: string | null;
  content: {
    applicationId: string | null;
    entityType: string;
    entityId: string;
    fileIds: string[];
  } | null;
  territorialScope: string[] | null;
  effectiveAt: string;
  expiresAt: string | null;
  contest: {
    kind: StatementContestKind;
    handler: StatementContestHandler;
    url: string | null;
    deadlineAt: string | null;
    /** Present for the application that wrote the statement only. */
    reference: Record<string, string> | null;
    appealable: boolean;
  };
  redress: StatementRedressView[];
  notice: StatementNoticeMode;
  language: string;
  events: StatementEventView[];
  createdAt: string;
}

/** `POST /moderation/statements/:id/events` body (`statementEventCreateSchema`). */
export interface StatementEventCreate {
  idempotencyKey: string;
  type: 'contest_opened' | 'contest_decided' | 'restriction_lifted';
  data: { outcome?: StatementContestOutcome; factsSummary?: string };
}

// ---------------------------------------------------------------------------
// Directives
// ---------------------------------------------------------------------------

export const MODERATION_DIRECTIVE_ACTIONS = ['restrict', 'geo_restrict', 'restore'] as const;
export type ModerationDirectiveAction = (typeof MODERATION_DIRECTIVE_ACTIONS)[number];

export const MODERATION_DIRECTIVE_ACK_OUTCOMES = ['applied', 'already', 'not_found'] as const;
export type ModerationDirectiveAckOutcome = (typeof MODERATION_DIRECTIVE_ACK_OUTCOMES)[number];

/** `entity_type` of a directive about an account. */
export const MODERATION_DIRECTIVE_ACCOUNT_ENTITY = 'account';

export const MODERATION_DIRECTIVE_LIMITS = {
  maxPage: 200,
  defaultPage: 100,
  maxAckFiles: 50,
} as const;

export interface ModerationDirectiveView {
  id: string;
  action: ModerationDirectiveAction;
  entityType: string;
  entityId: string;
  scopeCountries: string[] | null;
  sourceType: string;
  sourceId: string;
  /** The statement the author is told with; null while the author is not yet known. */
  statementId: string | null;
  effectiveAt: string;
  expiresAt: string | null;
  supersedesId: string | null;
  acknowledgedAt: string | null;
  createdAt: string;
}

export interface ModerationDirectiveListResponse {
  directives: ModerationDirectiveView[];
  nextCursor: string | null;
}

/** `POST /moderation/directives/:id/ack` body (`moderationDirectiveAckSchema`). */
export interface ModerationDirectiveAck {
  outcome: ModerationDirectiveAckOutcome;
  appliedAt?: string;
  /** For a directive about a page: who wrote it, so Oxy can tell them. */
  author?: { userId: string };
  /** For a directive about a page: the Oxy files it shows. */
  files?: { fileId: string }[];
}
