export interface PromotionAmount {
  currency: string;
  amount: number;
}

export interface Booster {
  oxyUserId: string;
  handle: string;
  displayName?: string;
  avatar?: string;
  contributedAt: string;
}

export interface BoostDetails {
  eligible: boolean;
  ineligibleReasons: string[];
  minimum: PromotionAmount;
  remaining: PromotionAmount;
  /** What the button shows. Absent from a server older than this app. */
  received?: PromotionAmount;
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
