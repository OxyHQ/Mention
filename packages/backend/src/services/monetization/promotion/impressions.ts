/**
 * Counting what a pot delivered.
 *
 * The client already reports every post it showed (`feed_interactions`,
 * `impression`). When the post of such a report has a pot with money left, the
 * sight is written into the post's ledger for that UTC day and the pot is charged
 * one impression price, in one statement (`recordBoostImpression`). The ledger's
 * primary key makes a repeated report count once, which is what keeps what the
 * pot pays for honest even though the report is client-controlled.
 *
 * A viewer never counts for their own post, and nothing is counted or spent while
 * the feature is switched off or no price is set.
 */

import { MtnConfig } from '@mention/shared-types';
import { recordBoostImpression } from '../../../db/promotions/potRepository';
import { impressionPriceFair } from './impressionPrice';

/** One reported sight of a post. */
export interface ReportedImpression {
  viewerOxyUserId: string;
  postId: string;
  at: Date;
}

/** Count the reported sights that a pot paid for. Returns how many were new. */
export async function recordPromotionImpressions(
  impressions: readonly ReportedImpression[],
): Promise<number> {
  const priceFair = impressionPriceFair();
  if (!MtnConfig.promotion.enabled || priceFair === null || impressions.length === 0) return 0;

  let counted = 0;
  for (const impression of impressions) {
    if (await recordBoostImpression({ ...impression, priceFair })) counted += 1;
  }
  return counted;
}
