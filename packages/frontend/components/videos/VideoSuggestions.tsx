import { type ComponentProps, lazy, Suspense, useEffect } from 'react';
import { ScrollView } from 'react-native';
import { create } from 'zustand';
import type { WatchPost } from './watchVideo';
import { WatchVideoRailFrame } from './WatchPlayerSurface';

const useActiveVideo = create<{ post?: WatchPost }>(() => ({}));

export function usePublishVideoSuggestions(post: WatchPost | null | undefined, enabled: boolean) {
  useEffect(() => {
    if (!enabled || !post) return;
    useActiveVideo.setState({ post });
    return () => {
      if (useActiveVideo.getState().post === post) useActiveVideo.setState({ post: undefined });
    };
  }, [post, enabled]);
}

export function VideoSuggestions({ watch = false }: { watch?: boolean }) {
  const post = useActiveVideo((state) => state.post);
  if (watch) {
    return post ? (
      <WatchVideoRailFrame postId={post.id}>
        <VideoRecommendations current={post} />
      </WatchVideoRailFrame>
    ) : null;
  }
  return (
    <ScrollView testID="video-suggestions" className="max-h-[100dvh]">
      <VideoRecommendations current={post} />
    </ScrollView>
  );
}

// Clips, Watch and the app shell share this entry. Keep the playback
// subscription synchronous and defer rendering the recommendation list.
const Recommendations = lazy(() => import('./VideoRecommendations'));

export function VideoRecommendations(props: ComponentProps<typeof Recommendations>) {
  return (
    <Suspense fallback={null}>
      <Recommendations {...props} />
    </Suspense>
  );
}
