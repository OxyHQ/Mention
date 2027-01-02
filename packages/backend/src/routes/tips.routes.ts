/**
 * Creator tips in FairCoin (docs/tips.md).
 *
 * Authenticated, mounted at `/tips`:
 *   GET   /settings        the viewer's own opt-in and what they have received
 *   POST  /settings/link   Peable's page, where the viewer confirms their own wallet
 *   POST  /settings/sync   read the account (and any tip still waiting) from Peable now
 *   PATCH /settings        `{ enabled }`: receive tips or stop
 *   POST  /                `{ creatorId, amountFairBaseUnits, postId?, idempotencyKey }` → the tip and its checkout
 *   GET   /:id             a tip, as its tipper or creator reads it
 * Public, mounted at `/tips/creators`:
 *   GET   /:accountId      `{ tipsEnabled }`: whether a profile shows the Tip action
 *
 * Every payment act is the person's own: a service app, a capability or an MCP connection never starts a tip
 * or changes who receives one (`billingPayer`).
 */
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import { oxyAccountIdSchema } from '@oxy.so/contracts';
import { Router, type Response } from 'express';
import { z } from 'zod';
import { isTipAmount } from '@mention/shared-types/tips';
import { apiRateLimiter } from '../middleware/rateLimiter';
import { tipRateLimiter } from '../middleware/security';
import { receivingCreatorIds } from '../services/tips/tipEligibility';
import { TipError, toTipError } from '../services/tips/tipError';
import { tipService, type TipService } from '../services/tips/tipService';
import { canRequestReadPost } from '../services/posts/access/postReadAccess';
import { billingPayer } from '../utils/billingPayer';
import { logger } from '../utils/logger';
import { blockedEitherWay } from '../utils/privacyHelpers';
import { safetyRequesterFor } from '../utils/safetyRequester';

const startTipSchema = z.strictObject({
  creatorId: oxyAccountIdSchema,
  amountFairBaseUnits: z.number().refine(isTipAmount),
  postId: z.string().min(1).max(64).optional(),
  idempotencyKey: z.uuid(),
});
const settingsPatchSchema = z.strictObject({ enabled: z.boolean() });

function fail(res: Response, error: unknown) {
  const failure = toTipError(error);
  if (failure.status === 503) {
    logger.warn('[Tips] A tip operation could not reach Peable', {
      reason: error instanceof TipError ? error.code : 'upstream',
    });
  }
  return res.status(failure.status).json({ code: failure.code });
}

export function createTipsRouter(service: TipService = tipService) {
  const router = Router();
  router.use((_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });

  router.get('/settings', async (req: AuthRequest, res: Response) => {
    const viewer = billingPayer(req);
    if (!viewer) return res.sendStatus(401);
    try {
      return res.json(await service.readSettings(viewer));
    } catch (error) {
      return fail(res, error);
    }
  });

  router.post('/settings/link', tipRateLimiter, async (req: AuthRequest, res: Response) => {
    const viewer = billingPayer(req);
    if (!viewer) return res.sendStatus(401);
    try {
      return res.json(await service.startLinking(viewer));
    } catch (error) {
      return fail(res, error);
    }
  });

  router.post('/settings/sync', tipRateLimiter, async (req: AuthRequest, res: Response) => {
    const viewer = billingPayer(req);
    if (!viewer) return res.sendStatus(401);
    try {
      return res.json(await service.refreshCreator(viewer));
    } catch (error) {
      return fail(res, error);
    }
  });

  router.patch('/settings', async (req: AuthRequest, res: Response) => {
    const viewer = billingPayer(req);
    if (!viewer) return res.sendStatus(401);
    const body = settingsPatchSchema.safeParse(req.body);
    if (!body.success) return res.status(400).json({ code: 'invalid-amount' });
    try {
      return res.json(await service.setEnabled(viewer, body.data.enabled));
    } catch (error) {
      return fail(res, error);
    }
  });

  router.post('/', tipRateLimiter, async (req: AuthRequest, res: Response) => {
    const tipper = billingPayer(req);
    if (!tipper) return res.sendStatus(401);
    const body = startTipSchema.safeParse(req.body);
    if (!body.success) {
      return res.status(422).json({ code: 'invalid-amount' });
    }
    const { creatorId, postId } = body.data;
    try {
      if (creatorId === tipper) throw new TipError(403, 'self-tip');
      // A post the tipper cannot read is not one they can tip from.
      if (postId && !(await canRequestReadPost(req, postId))) throw new TipError(404, 'not-found');
      // A block either way separates the two: no tip crosses it.
      const blocked = await blockedEitherWay(safetyRequesterFor(req), [creatorId]);
      if (blocked.has(creatorId)) throw new TipError(403, 'blocked');
      const checkout = await service.startTip(tipper, body.data);
      return res.status(checkout.clientSecret ? 201 : 200).json(checkout);
    } catch (error) {
      return fail(res, error);
    }
  });

  router.get('/:id', async (req: AuthRequest, res: Response) => {
    const viewer = billingPayer(req);
    if (!viewer) return res.sendStatus(401);
    try {
      return res.json(await service.readTip(viewer, String(req.params.id)));
    } catch (error) {
      return fail(res, error);
    }
  });

  return router;
}

/** `GET /tips/creators/:accountId`: public, like the profile it decorates. */
export function createPublicTipsRouter() {
  const router = Router();
  router.use(apiRateLimiter);
  router.get('/:accountId', async (req, res) => {
    const accountId = oxyAccountIdSchema.safeParse(req.params.accountId);
    if (!accountId.success) return res.status(400).json({ code: 'not-found' });
    res.set('Cache-Control', 'no-store');
    const receiving = await receivingCreatorIds([accountId.data]);
    return res.json({ tipsEnabled: receiving.has(accountId.data) });
  });
  return router;
}

export default createTipsRouter();
