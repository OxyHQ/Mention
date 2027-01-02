import { useQuery } from '@tanstack/react-query';
import { publicQueryKeys } from '@/lib/viewerQueryKeys';

interface BadgeResponse {
  data: { enabled: boolean; gold: boolean };
}

export function useEthosCheck(accountId: string, enabled = true) {
  return useQuery({
    enabled: enabled && !!accountId,
    queryKey: publicQueryKeys.ethosCheck(accountId),
    queryFn: async () => {
      const { publicApi } = await import('@/utils/api');
      const { data: body } = await publicApi.get<BadgeResponse>(
        `/profile/badge/${encodeURIComponent(accountId)}`,
      );
      return body.data;
    },
    staleTime: 30_000,
    retry: false,
  });
}
