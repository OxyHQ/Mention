import { useCallback } from 'react';
import { queryOptions, useQuery } from '@tanstack/react-query';
import type { HydratedPost } from '@mention/shared-types';
import { viewerQueryKeys, type ViewerId } from '@/lib/viewerQueryKeys';
import { feedService } from '@/services/feedService';

/**
 * A profile's pinned post as this viewer is served it. One definition for the
 * profile's posts tab and for the feed row that opens the profile, which starts
 * it from the author id it already holds.
 */
export function pinnedPostQueryOptions(viewerId: ViewerId, profileId: string) {
  return queryOptions<HydratedPost | null>({
    queryKey: viewerQueryKeys.pinnedPost(viewerId, profileId),
    queryFn: () => feedService.getPinnedPost(profileId),
  });
}

/**
 * The pinned post heading a profile's posts tab, while `enabled` (the posts tab
 * of a profile the viewer may see, not a lane): none otherwise. In React Query
 * so pin and unpin invalidate it (`postMenuActions`).
 */
export function usePinnedPost(viewerId: ViewerId, profileId: string, enabled: boolean) {
  const query = useQuery({ ...pinnedPostQueryOptions(viewerId, profileId), enabled });
  const { refetch } = query;
  // Reading it again when it shows (a pull, a reselect at the top); nothing to read otherwise.
  const refresh = useCallback(async () => {
    if (enabled) await refetch();
  }, [enabled, refetch]);
  return {
    // undefined, not null, for none: Bloom's `none` (ProfileWebFeed.bloom reads it).
    post: enabled ? (query.data ?? undefined) : undefined,
    pending: enabled && query.isPending,
    refresh,
  };
}
