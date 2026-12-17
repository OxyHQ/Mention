import { Router, type Response } from 'express';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import { appealUrlOf, ethosBinds, featureNotices } from '../services/ethos/gates';
import { getEthosStanding } from '../services/ethos/standing';

/**
 * `GET /ethos/standing`: what the signed-in account's Ethos allows on Mention,
 * for the app to explain why something is unavailable and when a raised
 * threshold takes effect. Oxy owns every number; this only reads them.
 *
 * While Oxy's scoring is off (or Oxy cannot be reached) the answer is "nothing
 * is restricted": `scoringEnabled: false`, every extra available, no appeal.
 * The balance is deliberately not sent: it is Oxy's to show.
 */
const router = Router();

router.get('/standing', async (req: AuthRequest, res: Response) => {
  const userId = req.user?.id;
  if (!userId) return res.status(401).json({ message: 'Unauthorized' });
  const standing = await getEthosStanding(userId);
  res.set('Cache-Control', 'private, no-store');
  if (!ethosBinds(standing)) {
    return res.json({ scoringEnabled: false, canPost: true, features: featureNotices(standing) });
  }
  const features = featureNotices(standing);
  // The appeal goes with every refusal the app can explain: posting closed, or an extra locked.
  const restricted = !standing.canPost || features.some((notice) => notice.state === 'locked');
  const appealUrl = restricted ? appealUrlOf(standing) : null;
  return res.json({
    scoringEnabled: true,
    canPost: standing.canPost,
    features,
    ...(appealUrl ? { appealUrl } : {}),
  });
});

export default router;
