import {
  MENTION_PLUS_OFFER_ID,
  MENTION_PLUS_ANNUAL_OFFER_ID,
  MENTION_PLUS_ANNUAL_OFFER_VERSION,
  MENTION_PLUS_OFFER_VERSION,
  MENTION_PLUS_PRODUCT_ID,
  MENTION_PLUS_CAPABILITY_KEY,
} from '@/config';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@oxy.so/services/ui/client';
import {
  plusOfferBinding,
  resolvePlusCadenceOffer,
  type PlusCadence,
} from '@/lib/payments/plusCheckout';
import { useMentionPlusAccess } from './useMentionPlusAccess';

export { useMentionPlusAccess };

export const mentionPlusBinding = plusOfferBinding(
  MENTION_PLUS_OFFER_ID,
  MENTION_PLUS_OFFER_VERSION,
  MENTION_PLUS_PRODUCT_ID,
  MENTION_PLUS_CAPABILITY_KEY,
);
export const mentionPlusBindings = {
  month: mentionPlusBinding,
  year: plusOfferBinding(
    MENTION_PLUS_ANNUAL_OFFER_ID,
    MENTION_PLUS_ANNUAL_OFFER_VERSION,
    MENTION_PLUS_PRODUCT_ID,
    MENTION_PLUS_CAPABILITY_KEY,
  ),
};
/** Public pricing is independent of sign-in; both individual and bundle access are authoritative. */
export function usePlusOffer(cadence: PlusCadence = 'month') {
  const { oxyServices } = useAuth();
  const binding = mentionPlusBindings[cadence];
  const query = useQuery({
    queryKey: viewerQueryKeys.mentionPlusOffer(
      undefined,
      undefined,
      binding?.productId,
      binding?.offerId,
      binding?.offerVersion,
      mentionPlusBindings.month?.offerId,
      mentionPlusBindings.month?.offerVersion,
    ),
    queryFn: async () => {
      if (!binding) return null;
      const catalogue = await oxyServices.billing.productPlans(binding.productId);
      const offer = resolvePlusCadenceOffer(catalogue, cadence, mentionPlusBindings);
      return { offer, purchaseAvailable: !!offer && catalogue.purchase === 'available' };
    },
    enabled: !!binding,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const access = useMentionPlusAccess();
  return {
    binding,
    offer: binding && !query.isError ? (query.data?.offer ?? null) : null,
    purchaseAvailable: !!binding && !query.isError && query.data?.purchaseAvailable === true,
    loading: !!binding && query.isPending,
    failed: !!binding && query.isError,
    ...access,
  };
}
