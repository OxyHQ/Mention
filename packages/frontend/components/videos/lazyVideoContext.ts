import { lazy } from 'react';
import { preloadCompactReplyComposer } from '@/components/Post/compactReplyComposerLoader';

// Both the shell and the Watch route use these imports. Keeping the loaders
// shared leaves the video-specific rails out of Metro's initial common bundle.
const loadSuggestions = () => import('./VideoSuggestions');
// The details draw the reply composer, its own chunk: fetched alongside.
const loadWatchDetails = () =>
  Promise.all([import('./WatchVideoDetails'), preloadCompactReplyComposer()]).then(
    ([module]) => module,
  );

export const VideoSuggestions = lazy(() =>
  loadSuggestions().then(({ VideoSuggestions }) => ({ default: VideoSuggestions })),
);
export const VideoRecommendations = lazy(() =>
  loadSuggestions().then(({ VideoRecommendations }) => ({ default: VideoRecommendations })),
);
export const WatchVideoRail = lazy(() =>
  loadWatchDetails().then(({ WatchVideoRail }) => ({ default: WatchVideoRail })),
);
export const WatchVideoDetails = lazy(() =>
  loadWatchDetails().then(({ WatchVideoDetails }) => ({ default: WatchVideoDetails })),
);
