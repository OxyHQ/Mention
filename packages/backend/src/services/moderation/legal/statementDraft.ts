import type { Decision } from '@crowdsource.you/contracts';
import type { StatementOfReasonsCreate, StatementRestrictionType } from './oxyModerationContract';
import { STATEMENT_LIMITS } from './oxyModerationContract';

/**
 * What Mention tells an author when a jury's decision restricts their content
 * (DSA art. 17): the statement of reasons Oxy is asked to write and deliver.
 *
 * Pure — a decision and a description of the post in, a request out — so the
 * wording is testable as a table and a retry always rebuilds the same bytes
 * (`moderation_statements.request` stores the first build, which is what Oxy
 * compares an idempotent replay against).
 *
 * The facts are the ones the decision carries: how many reviewers took part,
 * how many of the deciding ones agreed, and the finding. Nothing about who the
 * reviewers were, who reported, or what the reporter wrote reaches the author
 * (CrowdSource keeps a case away from everyone but its jury).
 */

/** The terms Mention's community rules are part of: the Oxy Terms of Service. */
export const COMMUNITY_RULES_TERMS_URL = 'https://oxy.so/transparency/legal/terms/';

/** What a jury's decision did to the content, in Mention's two primitives. */
export type StatementedAction = 'restrict' | 'label_sensitive';

export const STATEMENTED_ACTIONS = [
  'restrict',
  'label_sensitive',
] as const satisfies readonly StatementedAction[];

/** A restriction Mention imposed, as a statement of reasons classifies it. */
const RESTRICTION_TYPE: Record<StatementedAction, StatementRestrictionType> = {
  // The post leaves publication for everyone but its author: access is disabled, not erased.
  restrict: 'content_disabled',
  // A content warning that also takes the post out of discovery and ranked feeds: demoted.
  label_sensitive: 'content_demoted',
};

/** The restriction a statement for `action` states (`moderation_statements.restriction_type`). */
export function restrictionTypeFor(
  action: StatementedAction,
): 'content_disabled' | 'content_demoted' {
  return RESTRICTION_TYPE[action] as 'content_disabled' | 'content_demoted';
}

export function isStatementedAction(action: string): action is StatementedAction {
  return (STATEMENTED_ACTIONS as readonly string[]).includes(action);
}

/** The post a statement is about, as far as the statement says. */
export interface StatementSubject {
  type: 'post' | 'comment';
  id: string;
  /** The author's Oxy account: whom the statement is about. */
  authorId: string;
  /** The post's own words, when it has any. */
  text: string | null;
}

export interface StatementDraftInput {
  decision: Pick<Decision, 'id' | 'revision' | 'findings' | 'jury'>;
  caseId: string;
  action: StatementedAction;
  subject: StatementSubject;
  /** When the restriction took effect. */
  effectiveAt: Date;
}

const SEVERITY_ORDER = ['low', 'medium', 'high', 'critical'] as const;

/** The finding that decided the case: the most severe one, the first among equals. */
export function leadFinding(
  findings: Decision['findings'],
): Decision['findings'][number] | undefined {
  let lead: Decision['findings'][number] | undefined;
  for (const finding of findings) {
    if (!lead || SEVERITY_ORDER.indexOf(finding.severity) > SEVERITY_ORDER.indexOf(lead.severity)) {
      lead = finding;
    }
  }
  return lead;
}

/** `harassment.targeted_abuse` → `harassment: targeted abuse`. */
function findingLabel(code: string): string {
  const [family, ...rest] = code.split('.');
  return rest.length === 0 ? family : `${family}: ${rest.join(' ').replaceAll('_', ' ')}`;
}

/** The words of the post, cut to one short line. */
function excerpt(text: string | null): string | null {
  const line = text?.replace(/\s+/g, ' ').trim();
  if (!line) return null;
  return line.length > 80 ? `${line.slice(0, 79)}…` : line;
}

/** What the statement calls the content: "Your post “Sunrise over…”". */
export function contentSummaryOf(subject: StatementSubject): string {
  const noun = subject.type === 'comment' ? 'comment' : 'post';
  const cut = excerpt(subject.text);
  return cut ? `Your ${noun} “${cut}”` : `Your ${noun}`;
}

/** Oxy's replay key and Mention's own: one statement per decision revision and action. */
export function statementIdempotencyKey(
  decisionId: string,
  revision: number,
  action: StatementedAction,
): string {
  return `crowdsource:${decisionId}:${revision}:${action}`;
}

/** The statement's facts (art. 17(3)(b)), in plain words and within Oxy's bound. */
function factsOf(input: StatementDraftInput): string {
  const { decision, action, subject } = input;
  const lead = leadFinding(decision.findings);
  const what = subject.type === 'comment' ? 'comment' : 'post';
  const panel = `A panel of ${decision.jury.size} community reviewers examined your ${what} after it was reported.`;
  const vote = `${decision.jury.winningVotes} of the ${decision.jury.decisiveVotes} reviewers who decided found that it breaks the Mention community rules`;
  const why = lead ? ` (${findingLabel(lead.code)}).` : '.';
  const effect =
    action === 'restrict'
      ? ` As a result your ${what} is no longer shown to other people. You can still see it, and nothing else on your account changed.`
      : ` As a result your ${what} carries a content warning and is not recommended or shown in search. Nothing else on your account changed.`;
  return `${panel} ${vote}${why}${effect}`.slice(0, STATEMENT_LIMITS.maxFacts);
}

/** The `POST /moderation/statements` request for one jury-driven restriction. */
export function draftJuryStatement(input: StatementDraftInput): StatementOfReasonsCreate {
  const { decision, caseId, action, subject } = input;
  const lead = leadFinding(decision.findings);
  return {
    idempotencyKey: statementIdempotencyKey(decision.id, decision.revision, action),
    subjectUserId: subject.authorId,
    restrictionType: restrictionTypeFor(action),
    trigger: 'jury_verdict',
    decisionBasis: 'jury',
    detectionAutomated: false,
    decisionAutomated: false,
    ground: {
      kind: 'terms_violation',
      code: (lead ? `community.${lead.code}` : 'community.policy').slice(
        0,
        STATEMENT_LIMITS.maxGroundCode,
      ),
      terms: `Mention community rules, part of the Oxy Terms of Service — ${COMMUNITY_RULES_TERMS_URL}`,
    },
    facts: factsOf(input),
    content: {
      entityType: subject.type,
      entityId: subject.id,
      fileIds: [],
      summary: contentSummaryOf(subject).slice(0, STATEMENT_LIMITS.maxSummary),
    },
    territorialScope: null,
    effectiveAt: input.effectiveAt.toISOString(),
    expiresAt: null,
    contest: {
      kind: 'jury_appeal',
      handler: 'application',
      reference: { crowdSourceCaseId: caseId, decisionId: decision.id },
    },
    sourceType: 'crowdsource_decision',
    sourceId: decision.id,
    language: 'en',
  };
}
