import { getServiceOxyClient } from '../../../utils/oxyHelpers';
import type {
  ModerationDirectiveAck,
  ModerationDirectiveListResponse,
  StatementCreatedResponse,
  StatementEventCreate,
  StatementOfReasonsCreate,
  StatementView,
} from './oxyModerationContract';

/**
 * Mention's calls to Oxy's moderation API (`/moderation/*`, oxy PR #2697), as one
 * interface so workers and tests depend on the contract and not on the transport.
 *
 * Every call is the Mention workload's own service call (first-party: no scopes,
 * no consent). A person's reads go out on THEIR session instead
 * (`routes/moderationStatements.routes.ts`), so Oxy answers 404 for a statement
 * that is not theirs.
 */
export interface OxyModerationApi {
  createStatement(body: StatementOfReasonsCreate): Promise<StatementCreatedResponse>;
  appendStatementEvent(statementId: string, body: StatementEventCreate): Promise<{ id: string }>;
  /** The statement as the application that wrote it reads it (carries `contest.reference`). */
  readStatement(statementId: string): Promise<StatementView>;
  listDirectives(query: {
    after?: string;
    active?: boolean;
    limit?: number;
  }): Promise<ModerationDirectiveListResponse>;
  /** `statementId` is what Oxy told the author with, null while withheld, delayed or unknown. */
  acknowledgeDirective(
    directiveId: string,
    body: ModerationDirectiveAck,
  ): Promise<{ id: string; acknowledged: true; statementId?: string | null }>;
}

export const MODERATION_STATEMENTS_PATH = '/moderation/statements';
export const MODERATION_DIRECTIVES_PATH = '/moderation/directives';

export const oxyModerationApi: OxyModerationApi = {
  createStatement: (body) =>
    getServiceOxyClient().serviceRequest<StatementCreatedResponse>(
      'POST',
      MODERATION_STATEMENTS_PATH,
      body,
    ),
  appendStatementEvent: (statementId, body) =>
    getServiceOxyClient().serviceRequest<{ id: string }>(
      'POST',
      `${MODERATION_STATEMENTS_PATH}/${encodeURIComponent(statementId)}/events`,
      body,
    ),
  readStatement: (statementId) =>
    getServiceOxyClient().serviceRequest<StatementView>(
      'GET',
      `${MODERATION_STATEMENTS_PATH}/${encodeURIComponent(statementId)}`,
    ),
  listDirectives: (query) => {
    const params = new URLSearchParams();
    if (query.after !== undefined) params.set('after', query.after);
    if (query.active) params.set('active', 'true');
    if (query.limit !== undefined) params.set('limit', String(query.limit));
    const suffix = params.size > 0 ? `?${params.toString()}` : '';
    return getServiceOxyClient().serviceRequest<ModerationDirectiveListResponse>(
      'GET',
      `${MODERATION_DIRECTIVES_PATH}${suffix}`,
    );
  },
  acknowledgeDirective: (directiveId, body) =>
    getServiceOxyClient().serviceRequest<{
      id: string;
      acknowledged: true;
      statementId?: string | null;
    }>('POST', `${MODERATION_DIRECTIVES_PATH}/${encodeURIComponent(directiveId)}/ack`, body),
};
