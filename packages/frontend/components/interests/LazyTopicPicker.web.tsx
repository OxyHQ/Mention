import { type ComponentProps, lazy, Suspense, useState } from 'react';
import { SettingsSkeleton } from '@/components/loading/ContentSkeleton.bloom';
import {
  loadedTopicPicker,
  preloadTopicPicker,
  type TopicPickerModule,
} from './topicPickerLoader.web';
import { toElement } from '@oxy.so/bloom-language/core';

// The topic picker (with its follow hooks) is drawn by the settings dialog's
// interests page and by the first-run /welcome flow, which load in different
// async chunks, so a static import from each made Metro share it between them
// and hoist it into `__common`, which every page load downloads. Both go through
// one `import()` instead (topicPickerLoader.web.ts). The settings dialog's
// loader starts it with its own chunk, and the /welcome route as it loads.
// While it loads, the picker's own loading state (`SettingsSkeleton`, already
// in the boot chunk) shows, so the swap is the one the picker would make anyway.

const LoadingTopicPicker = lazy(() =>
  preloadTopicPicker().then((module) => ({ default: module.TopicPicker })),
);

/** The topic picker, loaded with the first chunk that draws one. */
export function TopicPicker(props: ComponentProps<TopicPickerModule['TopicPicker']>) {
  // Chosen once, so the picker never swaps component type (and state) later.
  const [Loaded] = useState(() => loadedTopicPicker()?.TopicPicker);
  if (Loaded) return <Loaded {...props} />;
  return (
    <Suspense fallback={toElement(SettingsSkeleton())}>
      <LoadingTopicPicker {...props} />
    </Suspense>
  );
}
