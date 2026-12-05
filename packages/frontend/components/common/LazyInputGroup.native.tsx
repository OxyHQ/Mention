// Native bundles have no async chunks: the input group is imported directly, as
// before LazyInputGroup.web.tsx. Native never uses `import()` for it (Expo's
// native asyncRequire runs it synchronously, inside the render; see
// utils/videoPlaybackSessionLoader.native.ts).
export { InputGroup, InputGroupAddon } from '@oxy.so/bloom/input-group';
