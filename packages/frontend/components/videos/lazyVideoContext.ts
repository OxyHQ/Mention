import { lazy } from 'react';

// Both the shell and the Watch route use these imports. Keeping the loaders
// shared leaves the video-specific rails out of Metro's initial common bundle.
const loadSuggestions = () => import('./VideoSuggestions');
const loadWatchDetails = () => import('./WatchVideoDetails');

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
