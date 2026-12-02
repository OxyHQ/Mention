import { useQuery } from '@tanstack/react-query';
import { useAuth, useOxy } from '@oxy.so/services/ui/client';
import { FREE_POST_EDIT_MINUTES, type MentionPlusFeatures } from '@mention/shared-types/post';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { api, publicApi } from '@/utils/api';

/** Match the server launch switch without a separate build-time flag. */
export function useMentionPlusFeatures(enabled = true): MentionPlusFeatures | undefined {
  const { user, canUsePrivateApi } = useAuth();
  const { activeSessionId } = useOxy();
  const viewerId = canUsePrivateApi && activeSessionId ? user?.id : undefined;
  const query = useQuery({
    queryKey: viewerQueryKeys.mentionPlusFeatures(viewerId, viewerId ? activeSessionId : null),
    queryFn: async () => {
      const { data } = await (viewerId ? api : publicApi).get<MentionPlusFeatures>(
        '/plus/features',
      );
      if (data.accountId !== (viewerId ?? null)) throw new Error('Mention Plus viewer changed');
      return data;
    },
    enabled,
    staleTime: 30_000,
    gcTime: 0,
    refetchInterval: 60_000,
    retry: false,
  });
  return query.isError && query.data?.enforced
    ? {
        ...query.data,
        hasPlus: false,
        canSchedule: false,
        editWindowMinutes: FREE_POST_EDIT_MINUTES,
      }
    : query.data;
}
