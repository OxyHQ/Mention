import type { TFunction } from 'i18next';
import type { HydratedPostSummary } from '@mention/shared-types/post';
import type { PromotionAmount } from '@/types/boost';

/** What a surface needs of a post to disclose its Boost. */
export type BoostablePost = Pick<HydratedPostSummary, 'paidPromotion' | 'promotionBalance'>;

/** What the Boost button counts on a post that arrived without a balance. */
export const NO_BOOST_BALANCE: PromotionAmount = { currency: 'EUR', amount: 0 };

/** What a post has received from Boosts, as the reader's locale writes it. */
export function formatBoostBalance({ amount, currency }: PromotionAmount, locale: string): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(
    // Money left below a cent must still read as money, not as zero.
    amount > 0 ? Math.max(amount, 0.01) : 0,
  );
}

/**
 * The amount on a post a Boost is funding, and how it is read aloud. Undefined on
 * any other post: an amount alone also arrives on posts no Boost is funding now.
 */
export function boostDisclosure(
  post: BoostablePost | null | undefined,
  t: TFunction,
  locale: string,
): { amount: string; label: string } | undefined {
  if (!post?.paidPromotion || !post.promotionBalance) return undefined;
  const amount = formatBoostBalance(post.promotionBalance, locale);
  return { amount, label: t('promotion.received', { amount }) };
}
