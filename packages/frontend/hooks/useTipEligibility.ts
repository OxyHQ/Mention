import { useQuery } from '@tanstack/react-query';
import { publicQueryKeys } from '@/lib/viewerQueryKeys';
import { tipService } from '@/services/tipService';

/**
 * Whether a profile or a post's menu shows the Tip action: a native account that takes tips (the default) and
 * has a Peable wallet. A post's author carries the first half as `user.tipsEnabled`, stamped at hydration with no
 * request per row; the wallet is asked once, when a menu or a profile opens, and never per post.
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
