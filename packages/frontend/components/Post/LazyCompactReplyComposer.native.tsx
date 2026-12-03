// Native bundles have no async chunks: the composer is imported directly, as
// before LazyCompactReplyComposer.web.tsx. Native never uses `import()` for it
// (Expo's native asyncRequire runs it synchronously, inside the render; see
// utils/videoPlaybackSessionLoader.native.ts).
export { CompactReplyComposer } from './CompactReplyComposer';
