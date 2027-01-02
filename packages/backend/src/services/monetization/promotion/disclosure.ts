import type { HydratedPostSummary, PaidPromotion, PromotionBalance } from '@mention/shared-types';
import { readBoostDisclosures } from '../../../db/promotions/potRepository';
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

export type DisclosedPost = Pick<HydratedPostSummary, 'id' | 'paidPromotion' | 'promotionBalance'>;

/**
 * Put on every post the money its Boosts have brought it, and on one a Boost is
 * funding right now who paid, whoever is reading: signed in or not, ranked or
 * opened by link. The amount is what the Boost button shows, which is the paid
 * disclosure, so a failed read rejects rather than let the post out without it.
 * An unnamed payer leaves the amount in place.
 */
export async function discloseBoosts(posts: readonly DisclosedPost[]): Promise<void> {
  for (const post of posts) {
    delete post.paidPromotion;
    delete post.promotionBalance;
  }
  if (posts.length === 0) return;
  const disclosures = await readBoostDisclosures([...new Set(posts.map((post) => post.id))]);
  for (const post of posts) {
    const received = disclosures.get(post.id)?.receivedMicros;
    if (received) post.promotionBalance = euroBalance(received);
  }
  const funding = [...disclosures.values()].flatMap((disclosure) => disclosure.funding ?? []);
  if (funding.length === 0) return;
  const payers = await resolvePayers(funding.map(({ payerOxyUserId }) => payerOxyUserId)).catch(
    (error) => {
      logger.warn('Failed to name Boost payers', { error });
      return undefined;
    },
  );
  for (const post of posts) {
    const boost = disclosures.get(post.id)?.funding;
    if (!boost) continue;
    post.paidPromotion = toPaidPromotion(boost, payers?.get(boost.payerOxyUserId));
  }
}
