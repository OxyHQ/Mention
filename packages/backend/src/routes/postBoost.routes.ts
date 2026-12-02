/**
 * The pot of a post, from a viewer's side (docs/boost.md). Mounted under `/posts`.
 *
 *   GET    /:postId/boost                   what is left in the pot, in FAIR and in `?currency=`
 *   POST   /:postId/boost/contributions     start adding to it (unpaid; the pot grows on payment)
 *   DELETE /boost/contributions/:id         abandon an unpaid contribution of yours
 *
 * Everything answers 404 while `MtnConfig.promotion.enabled` is false.
 */

import { protectionsFor } from '@oxy.so/contracts';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import { Router, type Response } from 'express';
import { z } from 'zod';
import { MtnConfig } from '@mention/shared-types';
import {
  boostPotView,
  cancelContribution,
  startContribution,
} from '../services/monetization/promotion/boostPot';
import { ageBandOf } from '../utils/ageBand';
import { logger } from '../utils/logger';

const router = Router();

const switchedOff = (res: Response) => res.status(404).json({ message: 'Not found' });

const currencySchema = z.string().regex(/^[A-Za-z]{3,4}$/);
const contributionSchema = z.object({ amount: z.number().positive(), currency: currencySchema });

router.get('/:postId/boost', async (req: AuthRequest, res: Response) => {
  if (!MtnConfig.promotion.enabled) return switchedOff(res);
  const currency = currencySchema.safeParse(req.query.currency);
  if (!currency.success) return res.status(400).json({ message: 'currency is required' });
  try {
    res.json(await boostPotView(String(req.params.postId), currency.data.toUpperCase()));
  } catch (error) {
    logger.error('Failed to read a post boost pot', { error });
    res.status(500).json({ message: 'Could not read the pot' });
  }
});

router.post('/:postId/boost/contributions', async (req: AuthRequest, res: Response) => {
  if (!MtnConfig.promotion.enabled) return switchedOff(res);
  const contributor = req.user?.id;
  if (!contributor) return res.status(401).json({ message: 'Authentication required' });
  const parsed = contributionSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ message: 'amount and currency are required' });

  try {
    const result = await startContribution({
      contributorOxyUserId: contributor,
      contributorIsProtected: protectionsFor(ageBandOf(req.user)).feedProfile === 'protected',
      postId: String(req.params.postId),
      amount: parsed.data.amount,
      currency: parsed.data.currency.toUpperCase(),
    });
    if (result.ok) {
      const { id, postId, amountFair, status } = result.contribution;
      return res.status(201).json({ contribution: { id, postId, amountFair, status } });
    }
    switch (result.reason) {
      case 'post-not-found':
        return res.status(404).json({ message: 'Post not found' });
      case 'invalid-amount':
        return res.status(400).json({ message: 'Invalid amount' });
      case 'below-minimum':
        return res
          .status(422)
          .json({ message: 'Below the minimum', minimumFair: result.minimumFair });
      case 'ineligible':
        return res
          .status(422)
          .json({ message: 'Post cannot be boosted', reasons: result.ineligibility });
      case 'rates-unavailable':
        return res.status(503).json({ message: 'Prices are not available right now' });
      default:
        return switchedOff(res);
    }
  } catch (error) {
    logger.error('Failed to start a boost contribution', { error });
    return res.status(500).json({ message: 'Could not start the contribution' });
  }
});

router.delete('/boost/contributions/:id', async (req: AuthRequest, res: Response) => {
  if (!MtnConfig.promotion.enabled) return switchedOff(res);
  const contributor = req.user?.id;
  if (!contributor) return res.status(401).json({ message: 'Authentication required' });
  try {
    const canceled = await cancelContribution(contributor, String(req.params.id));
    return canceled ? res.status(204).end() : res.status(404).json({ message: 'Not found' });
  } catch (error) {
    logger.error('Failed to cancel a boost contribution', { error });
    return res.status(500).json({ message: 'Could not cancel the contribution' });
  }
});

export default router;
