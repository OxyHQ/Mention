import type { PaidPromotion } from '@mention/shared-types';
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
import { resolvePayers } from '../../../../services/monetization/promotion/transparency';
import { getRedisClient } from '../../../../utils/redis';
import { logger } from '../../../../utils/logger';
import type { CandidatePost, FeedEngineContext } from '../types';

export type RankedPromotion = DeliverableBoost & { multiplier: number; label: PaidPromotion };

/**
 * Look up paid weight only for posts that the ordinary discovery sources already admitted.
 *
 * A weight is never returned without the label that discloses it: the payer is
 * resolved here, before ranking, so a boost whose payer cannot be named does not
 * rank, and a reader whose client cannot draw the label gets no paid ranking.
 */
export async function gatherPromotionWeights(
  candidates: readonly CandidatePost[],
  ctx: FeedEngineContext,
): Promise<Map<string, RankedPromotion>> {
  const config = MtnConfig.promotion;
  const viewer = ctx.currentUserId;
  if (
    !config.enabled ||
    !ctx.rendersPaidLabel ||
    !ctx.allowsPaidPromotion ||
    ctx.hideBoostedPosts !== false ||
    !viewer
  ) {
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
    const admitted = deliverable.filter(({ ad }) => eligible.has(ad.postId));
    const payers = await resolvePayers(admitted.map(({ ad }) => ad.payerOxyUserId));
    return new Map(
      admitted.flatMap(({ ad, multiplier }) => {
        const payer = payers.get(ad.payerOxyUserId);
        if (!payer) return [];
        const label: PaidPromotion = {
          adId: ad.id,
          payer: {
            oxyUserId: payer.oxyUserId,
            handle: payer.handle,
            displayName: payer.displayName,
          },
          isDonation: ad.authorOxyUserId !== payer.oxyUserId,
        };
        return [[ad.postId, { ...ad, multiplier, label }] as const];
      }),
    );
  } catch (error) {
    logger.warn('[Feed] Failed to load paid ranking weights', { error });
    return new Map();
  }
}
