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
import { useAuth, useOxy } from '@oxy.so/services/ui/client';
import { mentionPlusAccessBinding, readMentionPlusAccess } from '@/lib/mentionPlusAccess';
import {
  plusOfferBinding,
  resolvePlusCadenceOffer,
  type PlusCadence,
} from '@/lib/payments/plusCheckout';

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

function useAccess(auth: ReturnType<typeof useAuth>, enabled: boolean) {
  const { user, oxyServices, canUsePrivateApi } = auth;
  const { activeSessionId } = useOxy();
  const accessBinding = mentionPlusAccessBinding;
  const accessEnabled =
    enabled && !!accessBinding && canUsePrivateApi && !!user?.id && !!activeSessionId;
  const access = useQuery({
    queryKey: viewerQueryKeys.mentionPlusAccess(
      user?.id,
      activeSessionId,
      accessBinding?.productId,
      accessBinding?.capabilityKey,
    ),
    queryFn: async () => {
      if (!accessEnabled || !user?.id) throw new Error('Sign in required');
      return readMentionPlusAccess(oxyServices, user.id);
    },
    enabled: accessEnabled,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  return {
    hasAccess: accessEnabled && !access.isError && access.data === true,
    checkingAccess: accessEnabled && access.isPending,
    accessFailed: accessEnabled && access.isError,
  };
}

/** Check the signed-in viewer's capability without loading plans or prices. */
export function useMentionPlusAccess(enabled = true) {
  return useAccess(useAuth(), enabled);
}

/** Public pricing is independent of sign-in; both individual and bundle access are authoritative. */
export function usePlusOffer(cadence: PlusCadence = 'month') {
  const auth = useAuth();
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
      const catalogue = await auth.oxyServices.billing.productPlans(binding.productId);
      const offer = resolvePlusCadenceOffer(catalogue, cadence, mentionPlusBindings);
      return { offer, purchaseAvailable: !!offer && catalogue.purchase === 'available' };
    },
    enabled: !!binding,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
  const access = useAccess(auth, true);
  return {
    binding,
    offer: binding && !query.isError ? (query.data?.offer ?? null) : null,
    purchaseAvailable: !!binding && !query.isError && query.data?.purchaseAvailable === true,
    loading: !!binding && query.isPending,
    failed: !!binding && query.isError,
    ...access,
  };
}
