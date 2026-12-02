import { toElement } from '@oxy.so/bloom-language/core';
import { lazy } from 'react';
import type { WatchVideoDetailsProps } from './WatchVideoDetails.bloom';

// Both the shell and the Watch route use these imports. Keeping the loaders
// shared leaves the video-specific rails out of Metro's initial common bundle.
const loadSuggestions = () => import('./VideoSuggestions');
const loadWatchDetails = () => import('./WatchVideoDetails.bloom');

export const VideoSuggestions = lazy(() =>
  loadSuggestions().then(({ VideoSuggestions }) => ({ default: VideoSuggestions })),
);
export const VideoRecommendations = lazy(() =>
  loadSuggestions().then(({ VideoRecommendations }) => ({ default: VideoRecommendations })),
);
export const WatchVideoRail = lazy(() =>
  loadWatchDetails().then(({ WatchVideoRail }) => ({
    default: () => toElement(WatchVideoRail()),
  })),
);
export const WatchVideoDetails = lazy(() =>
  loadWatchDetails().then(({ WatchVideoDetails }) => ({
    default: (props: WatchVideoDetailsProps) => toElement(WatchVideoDetails(props)),
  })),
);
