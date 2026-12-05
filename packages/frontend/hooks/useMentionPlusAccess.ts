import { MENTION_PLUS_CAPABILITY_KEY, MENTION_PLUS_PRODUCT_ID } from '@/config';
import { includesPlus } from '@/lib/payments/plusAccess';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { parseContract, subjectProductAccessQueryCheck } from '@oxy.so/contracts/client';
import { useAuth, useOxy } from '@oxy.so/services/ui/client';
import { useQuery } from '@tanstack/react-query';

// Whether the viewer holds Mention Plus. Apart from the offer hook
// (usePlusOffer) so a Plus gate in the settings dialog does not load the /plus
// route's offer and checkout code with it.

const accessBinding =
  MENTION_PLUS_PRODUCT_ID && MENTION_PLUS_CAPABILITY_KEY
    ? { productId: MENTION_PLUS_PRODUCT_ID, capabilityKey: MENTION_PLUS_CAPABILITY_KEY }
    : null;
export function useMentionPlusAccess() {
  const { user, canUsePrivateApi, oxyServices } = useAuth();
  const { activeSessionId } = useOxy();
  const accessEnabled = !!accessBinding && canUsePrivateApi && !!user?.id && !!activeSessionId;
  const access = useQuery({
    queryKey: viewerQueryKeys.mentionPlusAccess(
      user?.id,
      activeSessionId,
      accessBinding?.productId,
      accessBinding?.capabilityKey,
    ),
    queryFn: async () => {
      if (!accessBinding || !user?.id) throw new Error('Sign in required');
      return includesPlus(
        await oxyServices.billing.productAccess(
          parseContract(subjectProductAccessQueryCheck, {
            schemaVersion: 1,
            subjectAccountId: user.id,
            productId: accessBinding.productId,
          }),
        ),
        user.id,
        accessBinding,
      );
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
