import { useEffect } from 'react';
import { create } from 'zustand';
import type { HydratedPost } from '@mention/shared-types';

export const useActiveVideo = create<{ postId?: string }>(() => ({}));
export const useWatchDetails = create<{ post?: HydratedPost }>(() => ({}));

export function usePublishVideoSuggestions(postId: string | undefined, enabled: boolean) {
  useEffect(() => {
    if (!enabled || !postId) return;
    useActiveVideo.setState({ postId });
    return () => {
      if (useActiveVideo.getState().postId === postId)
        useActiveVideo.setState({ postId: undefined });
    };
  }, [postId, enabled]);
}

export function usePublishWatchDetails(post: HydratedPost | null | undefined, enabled: boolean) {
  useEffect(() => {
    if (!post || !enabled) return;
    useWatchDetails.setState({ post });
    return () => {
      if (useWatchDetails.getState().post === post) useWatchDetails.setState({ post: undefined });
    };
  }, [post, enabled]);
}
