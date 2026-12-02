import { type ComponentProps, lazy, Suspense, useState } from 'react';
import { View } from 'react-native';
import type { Slider as SliderComponent } from '@oxy.so/bloom/slider';

type SliderType = typeof SliderComponent;

// Bloom's slider is drawn by the feed builder and by two settings pages, which
// load in different async chunks, so a static import from each made Metro
// share it between them and hoist it into `__common`, which every page load
// downloads. They all go through this one `import()` instead, and the chunks
// that draw it start it together with their own (`preloadSlider` in
// LazyFeedBuilder and MentionSettingsProvider), so it is in before they render.
let loaded: SliderType | undefined;
let loading: Promise<SliderType> | undefined;

/** Starts loading the slider once; later calls share the same load. */
export function preloadSlider(): Promise<SliderType> {
  loading ??= import('@oxy.so/bloom/slider').then(
    (module) => {
      loaded = module.Slider;
      return module.Slider;
    },
    (error: unknown) => {
      loading = undefined;
      throw error;
    },
  );
  return loading;
}

const LoadingSlider = lazy(() => preloadSlider().then((Slider) => ({ default: Slider })));

/** The slider's track region, held while it loads. */
const SLIDER_HEIGHT = 32;

/** Bloom's `Slider`, loaded with the first chunk that draws one. */
export function Slider(props: ComponentProps<SliderType>) {
  // Chosen once, so a slider never swaps component type (and state) mid-drag.
  const [Loaded] = useState(() => loaded);
  if (Loaded) return <Loaded {...props} />;
  return (
    <Suspense fallback={<View style={{ height: SLIDER_HEIGHT }} />}>
      <LoadingSlider {...props} />
    </Suspense>
  );
}
