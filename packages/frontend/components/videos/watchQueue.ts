import { useEffect } from 'react';
import { create } from 'zustand';
import type { VideoSuggestion } from '@oxy.so/bloom/video-controls';
import { isVideoWarned, videoConsentKey } from './videoWarning';
import type { WatchPost } from './watchVideo';
import type { Href } from '@/lib/navigation/router';

export interface NextVideo extends VideoSuggestion {
  mediaIndex: number;
  destination?: Href;
}
// The recommendation rail and an explicit playlist can both be visible.
const usePublished = create<Record<string, NextVideo[]>>(() => ({}));

export function mayRecommend(post: WatchPost) {
  return (
    !isVideoWarned(post) &&
    !post.metadata.recipients?.length &&
    (!('visibility' in post.metadata) || post.metadata.visibility === 'public')
  );
}

/** Publish the suggestions already drawn by the active rail. No second feed or hidden prefetch. */
export function usePublishWatchQueue(
  postId: string | undefined,
  viewerId: string | undefined,
  items: NextVideo[],
) {
  useEffect(() => {
    if (!postId) return;
    const key = videoConsentKey(postId, viewerId);
    usePublished.setState({ [key]: items });
    return () => {
      const state = usePublished.getState();
      if (state[key] !== items) return;
      const next = { ...state };
      delete next[key];
      usePublished.setState(next, true);
    };
  }, [postId, viewerId, items]);
}

export function useWatchQueue(key?: string) {
  return usePublished((s) => (key ? s[key] : undefined));
}
