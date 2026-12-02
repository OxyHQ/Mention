import type { Slider as SliderComponent } from '@oxy.so/bloom/slider';

// Native bundles have no async chunks: the slider is imported directly, as
// before LazySlider.web.tsx. Native never uses `import()` for it (Expo's native
// asyncRequire runs it synchronously, inside the render; see
// utils/videoPlaybackSessionLoader.native.ts).
export { Slider } from '@oxy.so/bloom/slider';

/** Nothing to load on native. */
export function preloadSlider(): Promise<typeof SliderComponent | undefined> {
  return Promise.resolve(undefined);
}
