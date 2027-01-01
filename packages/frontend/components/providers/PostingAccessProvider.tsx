import { useAuth } from '@oxy.so/services/ui/client';
import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { OPEN_POSTING, PostingAccessContext } from '@/hooks/useCanPost';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { api } from '@/utils/api';

interface PostingAnswer {
  scoringEnabled?: boolean;
  canPost?: boolean;
  appealUrl?: string | null;
}

// The server enforces posting. Hide entry points only on an explicit restriction
// for this viewer. Keep their last known answer when a background refresh fails.
export function PostingAccessProvider({ children }: { children: ReactNode }) {
  const { user, canUsePrivateApi } = useAuth();
  const viewerId = user?.id;
  const enabled = !!viewerId && canUsePrivateApi;
  const { data } = useQuery({
    queryKey: viewerQueryKeys.ethosStanding(viewerId),
    enabled,
    staleTime: 30_000,
    // The provider outlives individual screens. Recheck a stale answer when
    // the viewer returns from an appeal, without polling while they scroll.
    refetchOnWindowFocus: true,
    retry: false,
    queryFn: async () => {
      const { data: result } = await api.get<PostingAnswer | { data: PostingAnswer }>(
        '/ethos/standing',
      );
      const answer = result && 'data' in result ? result.data : result;
      return answer?.scoringEnabled !== false && answer?.canPost === false
        ? { canPost: false, appealUrl: answer.appealUrl ?? null }
        : OPEN_POSTING;
    },
  });
  return (
    <PostingAccessContext.Provider value={enabled && data ? data : OPEN_POSTING}>
      {children}
    </PostingAccessContext.Provider>
  );
}
