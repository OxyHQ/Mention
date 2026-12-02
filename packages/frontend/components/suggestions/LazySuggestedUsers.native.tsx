// Native bundles have no async chunks, so the boundary in LazySuggestedUsers.tsx
// would buy nothing there; native imports SuggestedUsers directly, as it did
// before that boundary. (On native, `import()` runs inside render through
// Expo's asyncRequire, and a release build's one threw there: see
// utils/videoPlaybackSessionLoader.native.ts.)
export { SuggestedUsers } from './SuggestedUsers';
