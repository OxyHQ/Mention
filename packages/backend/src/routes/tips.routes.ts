/**
 * Creator tips in FairCoin (docs/tips.md).
 *
 * Authenticated, mounted at `/tips`:
 *   GET   /settings        the viewer's own tip setting, their wallet's state and what they have received
 *   PATCH /settings        `{ acceptTips }`: take tips (the default) or stop
 *   POST  /wallet          `{ publicKey, proof }`: register the PUBLIC key of a wallet the viewer's device made
 *   POST  /                `{ creatorId, amountFairBaseUnits, postId?, idempotencyKey }` → the tip and its checkout
 *   GET   /:id             a tip, as its tipper or creator reads it
 * Public, mounted at `/tips/creators`:
 *   GET   /:accountId      `{ tipsEnabled }`: whether a profile or a post's menu shows the Tip action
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
import { showsTipAction } from '../services/tips/tipEligibility';
import { TipError, toTipError } from '../services/tips/tipError';
import { isRemoteAccount, tipService, type TipService } from '../services/tips/tipService';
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
/** A compressed secp256k1 public key and a compact signature, hex: nothing secret is ever sent. */
const registerWalletSchema = z.strictObject({
  publicKey: z.string().regex(/^0[23][0-9a-f]{64}$/),
  proof: z.string().regex(/^[0-9a-f]{128}$/),
});
const settingsPatchSchema = z.strictObject({ acceptTips: z.boolean() });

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

  router.patch('/settings', async (req: AuthRequest, res: Response) => {
    const viewer = billingPayer(req);
    if (!viewer) return res.sendStatus(401);
    const body = settingsPatchSchema.safeParse(req.body);
    if (!body.success) return res.status(400).json({ code: 'invalid-amount' });
    try {
      return res.json(await service.setAcceptTips(viewer, body.data.acceptTips));
    } catch (error) {
      return fail(res, error);
    }
  });

  router.post('/wallet', tipRateLimiter, async (req: AuthRequest, res: Response) => {
    const viewer = billingPayer(req);
    if (!viewer) return res.sendStatus(401);
    const body = registerWalletSchema.safeParse(req.body);
    if (!body.success) return res.status(422).json({ code: 'wallet-invalid' });
    try {
      const registered = await service.registerWallet(viewer, body.data);
      return res.status(200).json({ registeredWalletKey: registered });
    } catch (error) {
      const failure = toTipError(error);
      if (failure.code === 'wallet-exists') {
        // The other device's wallet is the wallet: name its PUBLIC key so this device adopts it.
        const registeredWalletKey = await service.registeredWallet(viewer).catch(() => null);
        return res.status(409).json({ code: failure.code, registeredWalletKey });
      }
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
export function createPublicTipsRouter(
  isRemote: (id: string) => Promise<boolean> = isRemoteAccount,
) {
  const router = Router();
  router.use(apiRateLimiter);
  router.get('/:accountId', async (req, res) => {
    const accountId = oxyAccountIdSchema.safeParse(req.params.accountId);
    if (!accountId.success) return res.status(400).json({ code: 'not-found' });
    res.set('Cache-Control', 'no-store');
    // Takes tips, has a wallet, and is a native account: the same three facts `POST /tips` checks again.
    const tipsEnabled = (await showsTipAction(accountId.data)) && !(await isRemote(accountId.data));
    return res.json({ tipsEnabled });
  });
  return router;
}

export default createTipsRouter();
