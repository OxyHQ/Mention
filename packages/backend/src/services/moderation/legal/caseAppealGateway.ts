import { CROWDSOURCE_SERVICE_AUDIENCE, DEFAULT_BASE_URL } from '@crowdsource.you/core';
import { config } from '../../../config';
import { getRuntimeOxyClient } from '../../../runtime/oxyClient';

/**
 * Filing an appeal of a jury's decision (`POST /v1/cases/{id}/appeals`, CrowdSource §10.2).
 *
 * An interface because `@crowdsource.you/core` has no `cases.appeal(...)` yet: the
 * implementation below is one authenticated call, made with the Mention workload's own
 * Oxy service token for CrowdSource's audience (the transport `crowdSourceForOxyService`
 * builds), and it shrinks to the client's method the day core ships it. Nothing here
 * decides who may appeal, what a jury weighs or how a panel is drawn: that is CrowdSource's.
 */

/** §9.8's closed list of reasons an author gives. */
export const APPEAL_REASONS = [
  'context_missing',
  'policy_misapplied',
  'finding_incorrect',
  'exception_applies',
  'not_responsible',
  'procedural_error',
] as const;
export type AppealReason = (typeof APPEAL_REASONS)[number];

export interface FiledCaseAppeal {
  appealId: string;
  /** The revision the appeal opened: a decision at or past it answers the appeal. */
  openedRevision: number;
  status: 'open' | 'decided';
}

export interface CaseAppealRequest {
  caseId: string;
  /** The author, as the case material names them (their Oxy account id). */
  appellantOxyUserId: string;
  reason: AppealReason;
  /** The author's own words (§9.8's context; redacted by CrowdSource before a juror reads it). */
  statement?: string;
  /** One key per statement: a retried filing is the same filing. */
  idempotencyKey: string;
}

export type CaseAppealFailure = 'not_eligible' | 'unavailable';

/** CrowdSource refused the appeal (`not_eligible`: 403/404/409/422) or could not be reached. */
export class CaseAppealError extends Error {
  constructor(
    readonly failure: CaseAppealFailure,
    message: string,
  ) {
    super(message);
    this.name = 'CaseAppealError';
  }
}

export interface CaseAppealGateway {
  file(request: CaseAppealRequest): Promise<FiledCaseAppeal>;
}

interface AppealResponse {
  id?: unknown;
  openedRevision?: unknown;
  status?: unknown;
}

export const crowdSourceCaseAppealGateway: CaseAppealGateway = {
  async file(request) {
    const baseUrl = (config.crowdSource.baseUrl ?? DEFAULT_BASE_URL).replace(/\/$/, '');
    const client = getRuntimeOxyClient().createServiceClient({
      baseURL: baseUrl,
      audience: CROWDSOURCE_SERVICE_AUDIENCE,
    });
    try {
      const response = await client.fetch(
        `${baseUrl}/v1/cases/${encodeURIComponent(request.caseId)}/appeals`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'idempotency-key': request.idempotencyKey,
          },
          body: JSON.stringify({
            appellantExternalPrincipalId: request.appellantOxyUserId,
            reason: request.reason,
            ...(request.statement === undefined
              ? {}
              : { authorContext: { statement: request.statement } }),
          }),
        },
      );
      if (response.status === 201 || response.status === 200) {
        const body = (await response.json()) as AppealResponse;
        if (
          typeof body.id !== 'string' ||
          typeof body.openedRevision !== 'number' ||
          (body.status !== 'open' && body.status !== 'decided')
        ) {
          throw new CaseAppealError(
            'unavailable',
            'CrowdSource answered an appeal in a shape this version does not read',
          );
        }
        return { appealId: body.id, openedRevision: body.openedRevision, status: body.status };
      }
      if ([400, 403, 404, 409, 422].includes(response.status)) {
        throw new CaseAppealError(
          'not_eligible',
          `CrowdSource refused the appeal (${response.status})`,
        );
      }
      throw new CaseAppealError('unavailable', `CrowdSource answered ${response.status}`);
    } catch (error: unknown) {
      if (error instanceof CaseAppealError) throw error;
      throw new CaseAppealError(
        'unavailable',
        error instanceof Error ? error.message : 'CrowdSource could not be reached',
      );
    } finally {
      client.dispose();
    }
  },
};
