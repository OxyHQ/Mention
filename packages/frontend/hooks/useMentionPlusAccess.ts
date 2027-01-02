import { useQuery } from '@tanstack/react-query';
import { type useAuth, useOxy } from '@oxy.so/services/ui/client';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { mentionPlusAccessBinding, readMentionPlusAccess } from '@/lib/mentionPlusAccess';

/** Settings and the plan page use the same account check. Only the plan page needs prices. */
export function useMentionPlusAccess(auth: ReturnType<typeof useAuth>, enabled = true) {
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
