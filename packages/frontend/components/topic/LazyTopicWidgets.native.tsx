// Native bundles have no async chunks, so the boundary in LazyTopicWidgets.tsx
// would buy nothing there; native imports the widgets directly, as it did
// before that boundary. (On native, `import()` runs inside render through
// Expo's asyncRequire, and a release build's one threw there: see
// utils/videoPlaybackSessionLoader.native.ts.)
import { toElement } from '@oxy.so/bloom-language/core';
import * as widgets from './TopicWidgets.bloom';

/** Right rail, above the shared widgets (web only; kept for parity). */
export function TopicRailWidgets({ term }: { term: string }) {
  return toElement(widgets.TopicRailWidgets({ term }));
}

/** Stacked under the header, on native where there is no rail. */
export function TopicInlineWidgets({ term }: { term: string }) {
  return toElement(widgets.TopicInlineWidgets({ term }));
}
