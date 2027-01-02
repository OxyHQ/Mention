import { useQuery } from '@tanstack/react-query';
import { publicQueryKeys } from '@/lib/viewerQueryKeys';
import { tipService } from '@/services/tipService';

/**
 * Whether a profile shows the Tip action: the creator linked their own Peable wallet and has tips on. Posts
 * carry the same fact as `user.tipsEnabled`; a profile has no post to carry it, so it asks once.
 */
export function useTipEligibility(accountId: string | undefined, enabled = true) {
  return useQuery({
    queryKey: publicQueryKeys.tipEligibility(accountId ?? ''),
    queryFn: ({ signal }) => tipService.tipsEnabled(accountId as string, signal),
    enabled: enabled && Boolean(accountId),
    staleTime: 60_000,
    retry: false,
  });
}
