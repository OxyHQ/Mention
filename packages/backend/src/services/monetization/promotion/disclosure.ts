import type { HydratedPostSummary, PaidPromotion, PromotionBalance } from '@mention/shared-types';
import { MtnConfig } from '../../../config';
import { listFundedBoosts } from '../../../db/promotions/potRepository';
import { logger } from '../../../utils/logger';
import { resolvePayers } from './transparency';

export const euroBalance = (micros: number): PromotionBalance => ({
  currency: 'EUR',
  amount: micros / 1_000_000,
});

export function toPaidPromotion(
  ad: { id: string; authorOxyUserId: string; payerOxyUserId: string },
  payer?: { oxyUserId: string; handle: string; displayName?: string },
): PaidPromotion {
  return {
    adId: ad.id,
    ...(payer
      ? {
          payer: {
            oxyUserId: payer.oxyUserId,
            handle: payer.handle,
            displayName: payer.displayName,
          },
        }
      : {}),
    isDonation: ad.authorOxyUserId !== ad.payerOxyUserId,
  };
}

type DisclosedPost = Pick<HydratedPostSummary, 'id' | 'paidPromotion' | 'promotionBalance'>;

/**
 * Put on every post a Boost is funding right now the money backing it and who
 * paid, whoever is reading: signed in or not, ranked or opened by link. The
 * amount is what the Boost button shows, which is the paid disclosure, so a
 * failed read rejects rather than let the post out without it. An unnamed payer
 * leaves the amount in place.
 */
export async function discloseBoosts(posts: readonly DisclosedPost[]): Promise<void> {
  for (const post of posts) {
    delete post.paidPromotion;
    delete post.promotionBalance;
  }
  if (!MtnConfig.promotion.enabled || posts.length === 0) return;
  const funded = await listFundedBoosts([...new Set(posts.map((post) => post.id))]);
  if (funded.size === 0) return;
  const payers = await resolvePayers(
    [...funded.values()].map(({ payerOxyUserId }) => payerOxyUserId),
  ).catch((error) => {
    logger.warn('Failed to name Boost payers', { error });
    return undefined;
  });
  for (const post of posts) {
    const boost = funded.get(post.id);
    if (!boost) continue;
    post.paidPromotion = toPaidPromotion(boost, payers?.get(boost.payerOxyUserId));
    post.promotionBalance = euroBalance(boost.remainingMicros);
  }
}
