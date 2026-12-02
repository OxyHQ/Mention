import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import { Router, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { MtnConfig } from '../config';
import { allowsPaidPromotion } from '../services/monetization/promotion/eligibility';
import {
  boostPotView,
  cancelContribution,
  getWhyPromotion,
  listPayerWithdrawals,
  listVisibleBoosters,
  recordBoostDecision,
  removeBoostByAuthor,
} from '../services/monetization/promotion/boostPot';
import {
  beginWithdrawal,
  startContribution,
} from '../services/monetization/promotion/boostPayments';
import {
  BOOST_TERMS_URL,
  BoostCheckoutError,
  type BoostCheckoutGateway,
  boostTermsVersion,
} from '../services/monetization/promotion/checkoutGateway';
import { peableBoostCheckoutGateway } from '../services/monetization/promotion/peableBoostGateway';
import type { RequestSafetyContext } from '../utils/safetyRequester';
import { listTransparencyBoosts } from '../services/monetization/promotion/transparency';
import { canRequestReadPost } from '../services/posts/access/postReadAccess';
import { ageBandOf } from '../utils/ageBand';
import { decodeChronoCursor } from '../utils/chronoCursor';
import { logger } from '../utils/logger';
import { createScopedOxyClient } from '../utils/oxyHelpers';

const notFound = (res: Response) => res.status(404).json({ message: 'Not found' });
function paymentError(res: Response, error: unknown) {
  const failure = error instanceof BoostCheckoutError ? error : new BoostCheckoutError();
  if (failure.status === 503) logger.warn('Oxy Boost payment unavailable', { code: failure.code });
  return res.status(failure.status).json({ code: failure.code });
}

function billingPayer(req: RequestSafetyContext): string | undefined {
  const accountId = req.user?.id;
  if (!accountId || !req.accessToken || req.serviceApp || req.capability || req.mcp)
    return undefined;
  const actor = req.oxyActor;
  if (actor && (actor.actorAccountId !== accountId || actor.effectiveAccountId !== accountId)) {
    return undefined;
  }
  return accountId;
}

const requireBoost: RequestHandler = (_req, res, next) => {
  if (!MtnConfig.promotion.enabled) return notFound(res);
  res.set('Cache-Control', 'private, no-store');
  next();
};

const contributionSchema = z.object({
  amount: z.number().finite().positive(),
  currency: z.string().regex(/^[A-Za-z]{3}$/),
  political: z.literal(false),
  immediateStartAcknowledged: z.literal(true),
  termsVersion: boostTermsVersion.optional(),
  requestId: z.uuid().optional(),
});

async function refused(res: Response, postId: string, payer: string, reasons: string[]) {
  const decisionId = await recordBoostDecision(postId, payer, reasons);
  return res.status(422).json({
    code: reasons[0],
    message: 'This Boost could not be purchased',
    details: { reasons, decisionId },
  });
}

export function createPostBoostRouter(gateway: BoostCheckoutGateway) {
  const router = Router();

  router.get('/:postId/boost', requireBoost, async (req: AuthRequest, res: Response) => {
    const viewer = req.user?.id;
    if (!viewer) return res.sendStatus(401);
    const postId = String(req.params.postId);
    if (!(await canRequestReadPost(req, postId))) return notFound(res);
    const cursor =
      typeof req.query.cursor === 'string' ? decodeChronoCursor(req.query.cursor) : undefined;
    if (req.query.cursor !== undefined && !cursor) return res.sendStatus(400);
    const status = await boostPotView(postId, viewer, !allowsPaidPromotion(ageBandOf(req.user)));
    if (!status) return notFound(res);
    const withdrawalsCursor =
      typeof req.query.withdrawalsCursor === 'string'
        ? decodeChronoCursor(req.query.withdrawalsCursor)
        : undefined;
    if (req.query.withdrawalsCursor !== undefined && !withdrawalsCursor) return res.sendStatus(400);
    const [boosters, withdrawals] = await Promise.all([
      listVisibleBoosters(postId, viewer, createScopedOxyClient(req), cursor),
      billingPayer(req) ? listPayerWithdrawals(viewer, withdrawalsCursor, postId) : undefined,
    ]);
    return res.json({ ...status, ...boosters, ...withdrawals });
  });

  router.get('/:postId/boost/checkout', requireBoost, async (req: AuthRequest, res: Response) => {
    const viewer = billingPayer(req);
    if (!viewer) return res.sendStatus(401);
    const postId = String(req.params.postId);
    if (!(await canRequestReadPost(req, postId))) return notFound(res);
    try {
      return res.json({ ...(await gateway.readReview(viewer)), termsUrl: BOOST_TERMS_URL });
    } catch (error) {
      return paymentError(res, error);
    }
  });

  router.post(
    '/:postId/boost/contributions',
    requireBoost,
    async (req: AuthRequest, res: Response) => {
      const payer = billingPayer(req);
      if (!payer) return res.sendStatus(401);
      const postId = String(req.params.postId);
      if (!(await canRequestReadPost(req, postId))) return notFound(res);
      if (req.body?.political !== false)
        return refused(res, postId, payer, ['political-declaration-required']);
      if (req.body?.immediateStartAcknowledged !== true) {
        return res.status(422).json({ code: 'immediate-start-acknowledgement-required' });
      }
      const input = contributionSchema.safeParse(req.body);
      if (!input.success) return res.status(422).json({ code: 'invalid-amount' });
      try {
        const result = await startContribution(
          {
            ...input.data,
            currency: input.data.currency.toUpperCase(),
            contributorOxyUserId: payer,
            contributorIsProtected: !allowsPaidPromotion(ageBandOf(req.user)),
            postId,
          },
          gateway,
        );
        if (result.ok) {
          return res
            .status(201)
            .json({ contribution: result.contribution, checkout: result.checkout });
        }
        switch (result.reason) {
          case 'post-not-found':
            return notFound(res);
          case 'ineligible':
            return refused(res, postId, payer, result.reasons);
          case 'invalid-amount':
            return res
              .status(422)
              .json({ code: result.reason, minimum: MtnConfig.promotion.minimumContribution });
          case 'payment_pending':
          case 'CHECKOUT_REVIEW_CHANGED':
            return res.status(409).json({ code: result.reason });
          case 'payment_unavailable':
            return paymentError(res, new BoostCheckoutError());
        }
      } catch (error) {
        return paymentError(res, error);
      }
    },
  );

  router.delete(
    '/boost/contributions/:id',
    requireBoost,
    async (req: AuthRequest, res: Response) => {
      const payer = billingPayer(req);
      if (!payer) return res.sendStatus(401);
      return (await cancelContribution(String(req.params.id), payer))
        ? res.sendStatus(204)
        : notFound(res);
    },
  );

  router.get(
    '/boost/contributions/withdrawable',
    requireBoost,
    async (req: AuthRequest, res: Response) => {
      const payer = billingPayer(req);
      if (!payer) return res.sendStatus(401);
      const cursor =
        typeof req.query.cursor === 'string' ? decodeChronoCursor(req.query.cursor) : undefined;
      if (req.query.cursor !== undefined && !cursor) return res.sendStatus(400);
      return res.json(await listPayerWithdrawals(payer, cursor));
    },
  );

  router.post(
    '/boost/contributions/:id/withdrawal',
    requireBoost,
    async (req: AuthRequest, res: Response) => {
      const payer = billingPayer(req);
      if (!payer) return res.sendStatus(401);
      const withdrawal = await beginWithdrawal(gateway, payer, String(req.params.id));
      return withdrawal ? res.status(202).json(withdrawal) : notFound(res);
    },
  );

  router.post('/:postId/boost/remove', requireBoost, async (req: AuthRequest, res: Response) => {
    const author = req.user?.id;
    if (!author) return res.sendStatus(401);
    return (await removeBoostByAuthor(String(req.params.postId), author))
      ? res.sendStatus(204)
      : notFound(res);
  });

  router.get('/:postId/promotion/why', requireBoost, async (req: AuthRequest, res: Response) => {
    if (!MtnConfig.promotion.labelEnabled) return notFound(res);
    const viewer = req.user?.id;
    if (!viewer || !allowsPaidPromotion(ageBandOf(req.user))) return notFound(res);
    const postId = String(req.params.postId);
    if (!(await canRequestReadPost(req, postId))) return notFound(res);
    const detail = await getWhyPromotion(postId, viewer);
    return detail
      ? res.json({
          ...detail,
          policyUrl: BOOST_TERMS_URL,
        })
      : notFound(res);
  });
  return router;
}

export const transparencyBoostRoutes = Router().get('/boosts', async (req, res) => {
  if (!MtnConfig.promotion.labelEnabled) return notFound(res);
  const cursor = z.string().max(100).optional().safeParse(req.query.cursor);
  if (!cursor.success) return res.sendStatus(400);
  return res.json(await listTransparencyBoosts(cursor.data));
});

export default createPostBoostRouter(peableBoostCheckoutGateway);
