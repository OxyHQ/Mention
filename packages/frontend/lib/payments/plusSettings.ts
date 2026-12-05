import type { ProductSubscriptionSummary } from '@oxy.so/contracts';

const mentionOfferIds = new Set(['mention_plus_monthly', 'mention_plus_annual']);

/** A subscription the viewer bought for themselves whose current offer is Mention Plus. */
export function isMentionPlusSource(source: ProductSubscriptionSummary): boolean {
  const offer = source.offers.at(-1);
  return (
    offer?.origin === 'individual' &&
    mentionOfferIds.has(offer.offerId) &&
    offer.products.some((product) => product.id === 'mention')
  );
}

/** The period end as a long date in UTC, the day billing renews or ends. */
export function formatPlusPeriodEnd(language: string, end: string): string {
  return new Intl.DateTimeFormat(language, { dateStyle: 'long', timeZone: 'UTC' }).format(
    new Date(end),
  );
}
