import { lazy, Suspense } from 'react';
import { View } from 'react-native';

// The topic widgets are drawn by two screens in different async chunks (the
// web rail's WidgetManager and the topic page), so a static import from both
// would make Metro share TopicWidgets between them and hoist it, with its
// queries, into `__common`, which every page load downloads. Both go through
// this one boundary instead, so the widgets are one chunk fetched with the
// topic. The fallbacks draw what the widgets draw before their topic arrives:
// nothing in the rail, the inline stack's empty padded box.
const loadTopicWidgets = () => import('./TopicWidgets');
const RailWidgets = lazy(() =>
  loadTopicWidgets().then((module) => ({ default: module.TopicRailWidgets })),
);
const InlineWidgets = lazy(() =>
  loadTopicWidgets().then((module) => ({ default: module.TopicInlineWidgets })),
);

/** Right rail, above the shared widgets, on web. */
export function TopicRailWidgets({ term }: { term: string }) {
  return (
    <Suspense fallback={null}>
      <RailWidgets term={term} />
    </Suspense>
  );
}

/** Stacked under the header, on native where there is no rail. */
export function TopicInlineWidgets({ term }: { term: string }) {
  return (
    <Suspense fallback={<View className="px-4 pb-2" />}>
      <InlineWidgets term={term} />
    </Suspense>
  );
}
