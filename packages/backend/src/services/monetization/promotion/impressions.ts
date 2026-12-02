import { createHash } from 'node:crypto';
import type { HydratedPost } from '@mention/shared-types';
import { MtnConfig } from '../../../config';
import type { RankedPromotion } from '../../../mtn/feed/engine/sources/promotionSource';
import { BOOST_PARAMETERS, recordBoostImpression } from '../../../db/promotions/potRepository';
import { loadUserSettings } from '../../../db/userProfile/userSettingsRepository';
import { getRedisClient } from '../../../utils/redis';
import { logger } from '../../../utils/logger';
import { promotionParameters, resolvePayers } from './transparency';

const RECEIPT_SECONDS = 30 * 60;
const rankedDelivery = new WeakMap<HydratedPost, RankedPromotion>();

const receiptKey = (viewer: string, postId: string) =>
  `promotion:delivered:${createHash('sha256')
    .update(JSON.stringify([viewer, postId]))
    .digest('hex')}`;

export function markRankedPromotions(
  posts: HydratedPost[],
  promotions: ReadonlyMap<string, RankedPromotion>,
  anchors: ReadonlySet<string>,
): void {
  for (const post of posts) {
    const promotion = anchors.has(post.id) ? promotions.get(post.id) : undefined;
    if (promotion) rankedDelivery.set(post, promotion);
  }
}

/** Authorize impressions for the final posts that survived hydration and the viewer's tuners. */
export async function sealPromotionDelivery(posts: HydratedPost[], viewer: string): Promise<void> {
  const config = MtnConfig.promotion;
  if (!config.enabled) return;
  const promoted = posts.flatMap((post) => {
    const ad = rankedDelivery.get(post);
    return ad ? [{ post, ad }] : [];
  });
  if (!promoted.length) return;

  try {
    const redis = getRedisClient();
    if (!redis.isReady) return;
    const multi = redis.multi();
    for (const { post, ad } of promoted) {
      multi.set(receiptKey(viewer, post.id), ad.id, {
        expiration: { type: 'EX', value: RECEIPT_SECONDS },
      });
    }
    const [payers] = await Promise.all([
      config.labelEnabled ? resolvePayers(promoted.map(({ ad }) => ad.payerOxyUserId)) : undefined,
      multi.execAsPipeline(),
    ]);
    if (!payers) return;
    for (const { post, ad } of promoted) {
      const payer = payers.get(ad.payerOxyUserId);
      if (payer) {
        post.paidPromotion = {
          adId: ad.id,
          payer: {
            oxyUserId: payer.oxyUserId,
            handle: payer.handle,
            displayName: payer.displayName,
          },
          isDonation: ad.authorOxyUserId !== payer.oxyUserId,
        };
      }
    }
  } catch (error) {
    logger.warn('[Feed] Failed to seal paid promotion delivery', { error });
  }
}

export async function findPromotionReceipt(viewer: string, postId: string) {
  const redis = getRedisClient();
  return redis.isReady ? redis.get(receiptKey(viewer, postId)) : null;
}

export async function recordPromotionImpressions(viewer: string, postIds: string[], now: Date) {
  if (!MtnConfig.promotion.enabled || postIds.length === 0) return;
  try {
    const redis = getRedisClient();
    if (!redis.isReady) return;
    const ids = [...new Set(postIds)];
    const adIds = await redis.mGet(ids.map((postId) => receiptKey(viewer, postId)));
    if (!adIds.some(Boolean) || (await loadUserSettings(viewer))?.privacy.hideBoostedPosts) return;
    for (const [i, adId] of adIds.entries()) {
      if (adId) await recordBoostImpression({ viewer, postId: ids[i], adId, now });
    }
  } catch (error) {
    logger.warn('[Feed] Failed to count paid promotion impressions', { error });
  }
}

export const whyPromotion = {
  reasons: [
    {
      code: 'paid_promotion',
      text: {
        en: 'Someone paid to give this post more weight in ranked recommendations. No personal targeting or sensitive data is used for Boost.',
        es: 'Alguien pagó para dar más peso a esta publicación en las recomendaciones. Los impulsos no usan segmentación personalizada ni datos sensibles.',
      },
    },
  ],
  parameters: { ...promotionParameters, summary: BOOST_PARAMETERS },
};
