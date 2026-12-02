// Native bundles have no async chunks, so the shared loaders in
// lazyVideoContext.ts buy nothing there; native imports the rails directly.
// Native never uses `import()` for them: Expo's native asyncRequire evaluates
// the target synchronously inside the render that asks for it (see
// utils/videoPlaybackSessionLoader.native.ts).
export { VideoRecommendations, VideoSuggestions } from './VideoSuggestions';
export { WatchVideoDetails, WatchVideoRail } from './WatchVideoDetails';
