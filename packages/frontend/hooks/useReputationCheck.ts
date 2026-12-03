import { useQuery } from '@tanstack/react-query';
import { publicQueryKeys } from '@/lib/viewerQueryKeys';
import { publicApi } from '@/utils/api';

export function useReputationCheck(accountId?: string) {
  return useQuery({
    queryKey: publicQueryKeys.reputationCheck(accountId ?? ''),
    enabled: !!accountId,
    queryFn: async () => {
      if (!accountId) throw new Error('An account ID is required');
      const { data } = await publicApi.get<{ enabled: boolean; gold: boolean }>(
        `/profile/badge/${encodeURIComponent(accountId)}`,
      );
      return data;
    },
    staleTime: 30_000,
    retry: false,
  });
}
