// Native bundles have no async chunks, so the shared loaders in
// lazyVideoContext.ts buy nothing there; native imports the rails directly.
// Native never uses `import()` for them: Expo's native asyncRequire evaluates
// the target synchronously inside the render that asks for it (see
// utils/videoPlaybackSessionLoader.native.ts).
export { VideoRecommendations, VideoSuggestions } from './VideoSuggestions';
import { toElement } from '@oxy.so/bloom-language/core';
import {
  WatchVideoDetails as WatchVideoDetailsView,
  type WatchVideoDetailsProps,
  WatchVideoRail as WatchVideoRailView,
} from './WatchVideoDetails.bloom';

// The rails are Bloom views (node factories); the routes draw them as JSX.
export function WatchVideoRail() {
  return toElement(WatchVideoRailView());
}
export function WatchVideoDetails(props: WatchVideoDetailsProps) {
  return toElement(WatchVideoDetailsView(props));
}
