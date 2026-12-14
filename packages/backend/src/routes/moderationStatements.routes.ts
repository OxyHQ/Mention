import { contentClaimCounterNoticeSchema } from '@oxy.so/contracts';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import { Router, type Response } from 'express';
import { z } from 'zod';
import { findModerationStatementByOxyId } from '../db/moderation/moderationStatementRepository';
import { APPEAL_REASONS } from '../services/moderation/legal/caseAppealGateway';
import { fileJuryAppeal } from '../services/moderation/legal/appealService';
import { oxyErrorInfo } from '../services/moderation/legal/oxyErrors';
import { buildStatementResponse } from '../services/moderation/legal/statementResponse';
import type { StatementView } from '../services/moderation/legal/oxyModerationContract';
import { STATEMENT_LIMITS } from '../services/moderation/legal/oxyModerationContract';
import { ApiError, errorResponse, respondWithApiError } from '../utils/error';
import { logger } from '../utils/logger';
import { callerOxyUser } from '../utils/oxyHelpers';

/**
 * `/moderation/statements`, `/moderation/appeals`, `/moderation/counter-notices`: what the
 * appeal screen (`app/moderation/appeal/[id].bloom`) reads and sends. The contract is
 * `docs/moderation-legal-flows.md`.
 *
 * Every route runs as the signed-in person. The statement is read from Oxy with THEIR session,
 * which answers 404 for a statement that is not theirs, so the route needs no ownership rule
 * of its own for what Oxy holds; the jury appeal is Mention's own record and checks the
 * subject itself (`appealService.ts`).
 */
const router = Router();

const statementIdParams = z.object({ id: z.string().min(1).max(64) });

const appealBody = z
  .object({
    statementId: z.string().min(1).max(64),
    reason: z.enum(APPEAL_REASONS),
    statement: z.string().trim().min(1).max(STATEMENT_LIMITS.maxAppealStatement).optional(),
  })
  .strict();

function userIdOf(req: AuthRequest): string {
  const id = req.user?.id;
  if (!id) throw new ApiError(401, 'Unauthorized', 'UNAUTHORIZED');
  return id;
}

/** Oxy's client for this request's person; the routes need a person's own session, not a service's. */
function oxyAsCaller(req: AuthRequest) {
  const client = callerOxyUser(req);
  if (!client) throw new ApiError(401, 'A signed-in session is required', 'UNAUTHORIZED');
  return client;
}

/** Answer with Oxy's own refusal (status and body) when it is a client error; otherwise as a 502. */
function relayOxyRefusal(res: Response, error: unknown, fallbackCode: string): boolean {
  const info = oxyErrorInfo(error);
  if (info.status !== undefined && info.status >= 400 && info.status < 500) {
    const data = (error as { response?: { data?: unknown } }).response?.data;
    if (data !== null && typeof data === 'object') {
      res.status(info.status).json(data);
    } else {
      errorResponse(res, info.status, info.message, info.code ?? fallbackCode);
    }
    return true;
  }
  return false;
}

router.get('/statements/:id', async (req: AuthRequest, res: Response) => {
  try {
    const userId = userIdOf(req);
    const params = statementIdParams.safeParse(req.params);
    if (!params.success) return errorResponse(res, 400, 'Invalid statement id', 'VALIDATION_ERROR');
    let view: StatementView;
    try {
      view = await oxyAsCaller(req).request<StatementView>(
        'GET',
        `/moderation/statements/${encodeURIComponent(params.data.id)}`,
      );
    } catch (error: unknown) {
      if (oxyErrorInfo(error).status === 404) {
        return errorResponse(res, 404, 'No such statement', 'STATEMENT_NOT_FOUND');
      }
      throw error;
    }
    const local = await findModerationStatementByOxyId(params.data.id);
    // Oxy already answered for the subject; a local row of someone else's cannot be reached with
    // an id Oxy served this caller, but the appeal state is theirs alone, so check it anyway.
    const own = local && local.subjectOxyUserId === userId ? local : undefined;
    res.set('Cache-Control', 'private, no-store');
    return res.json(buildStatementResponse(view, own));
  } catch (error) {
    if (respondWithApiError(res, error)) return;
    logger.error('[Moderation] reading a statement failed', { error });
    return errorResponse(res, 502, 'The statement could not be read', 'STATEMENT_UNAVAILABLE');
  }
});

router.post('/appeals', async (req: AuthRequest, res: Response) => {
  try {
    const userId = userIdOf(req);
    const body = appealBody.safeParse(req.body);
    if (!body.success) {
      return errorResponse(
        res,
        400,
        body.error.issues.map((issue) => issue.message).join('; '),
        'VALIDATION_ERROR',
      );
    }
    // A statement Mention wrote is Mention's to appeal (the CrowdSource case is Mention's tenant's).
    // Any other one (a repeat-infringer suspension, say) is a jury case Oxy opens itself, asked
    // with the person's own session so Oxy checks the statement is theirs.
    const local = await findModerationStatementByOxyId(body.data.statementId);
    if (!local) {
      try {
        await oxyAsCaller(req).request(
          'POST',
          `/moderation/statements/${encodeURIComponent(body.data.statementId)}/appeal`,
          body.data.statement === undefined ? {} : { statement: body.data.statement },
        );
      } catch (error: unknown) {
        if (relayOxyRefusal(res, error, 'STATEMENT_NOT_APPEALABLE')) return;
        throw error;
      }
      return res.status(201).json({
        appeal: {
          status: 'open',
          filedAt: new Date().toISOString(),
          decidedAt: null,
          outcome: null,
        },
      });
    }
    const appeal = await fileJuryAppeal({
      userId,
      statementId: body.data.statementId,
      reason: body.data.reason,
      ...(body.data.statement === undefined ? {} : { statement: body.data.statement }),
    });
    return res.status(201).json({ appeal });
  } catch (error) {
    if (respondWithApiError(res, error)) return;
    logger.error('[Moderation] filing an appeal failed', { error });
    return errorResponse(res, 500, 'The appeal could not be filed', 'INTERNAL_ERROR');
  }
});

router.post('/counter-notices', async (req: AuthRequest, res: Response) => {
  try {
    userIdOf(req);
    const body = contentClaimCounterNoticeSchema.safeParse(req.body);
    if (!body.success) {
      // Oxy answers the same body with per-field messages; let it say them.
      try {
        await oxyAsCaller(req).request('POST', '/content-claims/counter-notices', req.body);
      } catch (error: unknown) {
        if (relayOxyRefusal(res, error, 'VALIDATION_ERROR')) return;
        throw error;
      }
      return errorResponse(res, 400, 'The counter-notice is not valid', 'VALIDATION_ERROR');
    }
    const created = await oxyAsCaller(req).request<unknown>(
      'POST',
      '/content-claims/counter-notices',
      body.data,
    );
    return res.status(201).json(created);
  } catch (error) {
    if (respondWithApiError(res, error)) return;
    if (relayOxyRefusal(res, error, 'COUNTER_NOTICE_REFUSED')) return;
    logger.error('[Moderation] filing a counter-notice failed', { error });
    return errorResponse(
      res,
      502,
      'The counter-notice could not be sent',
      'COUNTER_NOTICE_UNAVAILABLE',
    );
  }
});

export default router;
