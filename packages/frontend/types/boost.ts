import type { HydratedPost } from '@mention/shared-types';

export interface PromotionAmount {
  currency: string;
  amount: number;
}

// Keep the app compatible with deployments predating the optional balance.
export type PromotionPost = HydratedPost & { promotionBalance?: PromotionAmount };

export interface Booster {
  oxyUserId: string;
  handle: string;
  displayName?: string;
  avatar?: string;
  contributedAt: string;
}

export interface BoostDetails {
  enabled: boolean;
  eligible: boolean;
  ineligibleReasons: string[];
  minimum: PromotionAmount;
  remaining: PromotionAmount;
  boosters: Booster[];
  boostersNextCursor?: string;
  canRemove?: boolean;
  withdrawableContributions?: WithdrawableContribution[];
  withdrawalsNextCursor?: string;
}

export interface WithdrawableBoostPage {
  withdrawableContributions: WithdrawableContribution[];
  withdrawalsNextCursor?: string;
}

export interface WithdrawableContribution extends PromotionAmount {
  id: string;
  contributedAt: string;
}

export interface BoostCheckoutReview {
  termsVersion: string;
  minAmountMinorUnits?: number;
  maxAmountMinorUnits?: number;
}

export interface BoostCheckoutResponse {
  contribution: { id: string; status: 'pending_payment' | 'paid' };
  checkout?: {
    clientSecret: string;
    checkoutAmountMinorUnits: number;
    currency: 'EUR';
    livemode: boolean;
  };
}

export interface BoostCheckoutUpdate {
  postId: string;
  contributionId: string;
  status: 'paid' | 'closed';
}
