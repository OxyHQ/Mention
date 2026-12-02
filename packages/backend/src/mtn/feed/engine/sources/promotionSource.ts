import { MtnConfig } from '../../../../config';
import {
  type DeliverableBoost,
  listDeliverablePots,
} from '../../../../db/promotions/potRepository';
import { loadPostRecords } from '../../../../db/posts/postRepository';
import { postRestrictions } from '../../../../services/monetization/promotion/eligibility';
import {
  isAheadOfSchedule,
  promotionMultiplier,
} from '../../../../services/monetization/promotion/pacing';
import { getRedisClient } from '../../../../utils/redis';
import { logger } from '../../../../utils/logger';
import type { CandidatePost, FeedEngineContext } from '../types';

export type RankedPromotion = DeliverableBoost & { multiplier: number };

/** Look up paid weight only for posts that the ordinary discovery sources already admitted. */
export async function gatherPromotionWeights(
  candidates: readonly CandidatePost[],
  ctx: FeedEngineContext,
): Promise<Map<string, RankedPromotion>> {
  const config = MtnConfig.promotion;
  const viewer = ctx.currentUserId;
  if (!config.enabled || !ctx.allowsPaidPromotion || ctx.hideBoostedPosts !== false || !viewer) {
    return new Map();
  }
  try {
    if (!getRedisClient().isReady) return new Map();
    const discovery = candidates.filter((post) => post._discovery && !post._socialOnly);
    const now = new Date();
    const deliverable = (await listDeliverablePots(discovery, viewer, now))
      .map((ad) => {
        const progress = {
          remainingMicros: ad.remainingMicros,
          spentTodayMicros: ad.deliveredToday * config.impressionPriceMicros,
        };
        return {
          ad,
          multiplier: isAheadOfSchedule(progress, now, config)
            ? 1
            : promotionMultiplier(progress, now, config),
        };
      })
      .filter(({ multiplier }) => multiplier > 1)
      .sort((a, b) => b.multiplier - a.multiplier || a.ad.id.localeCompare(b.ad.id))
      .slice(0, config.maxCandidates);
    const records = await loadPostRecords(deliverable.map(({ ad }) => ad.postId));
    const eligible = new Set(
      records.filter((post) => postRestrictions(post).length === 0).map((post) => post.id),
    );
    return new Map(
      deliverable
        .filter(({ ad }) => eligible.has(ad.postId))
        .map(({ ad, multiplier }) => [ad.postId, { ...ad, multiplier }]),
    );
  } catch (error) {
    logger.warn('[Feed] Failed to load paid ranking weights', { error });
    return new Map();
  }
}
