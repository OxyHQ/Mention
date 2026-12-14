import { Router } from 'express';
import { oxyAccountIdSchema } from '@oxy.so/contracts';
import { config } from '../config';
import { statisticsRateLimiter } from '../middleware/security';
import { showsGoldEthosCheck } from '../services/accounts/goldEthosCheck';
import { sendErrorResponse, sendSuccessResponse } from '../utils/apiHelpers';

const router = Router();
router.use(statisticsRateLimiter);

router.get('/:accountId', async (req, res) => {
  const accountId = oxyAccountIdSchema.safeParse(req.params.accountId);
  if (!accountId.success) return sendErrorResponse(res, 400, 'Bad Request', 'Invalid account ID');
  res.set('Cache-Control', 'no-store');
  if (!config.goldEthosCheckEnabled) {
    return sendSuccessResponse(res, 200, { enabled: false, gold: false });
  }
  try {
    const gold = await showsGoldEthosCheck(accountId.data);
    return sendSuccessResponse(res, 200, { enabled: true, gold });
  } catch {
    return sendErrorResponse(res, 503, 'Unavailable', 'Could not load check appearance');
  }
});

export default router;
