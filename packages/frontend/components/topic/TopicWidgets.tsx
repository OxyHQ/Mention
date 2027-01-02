import { lazy, Suspense } from 'react';
import { View } from 'react-native';

// The app shell owns the rail on every page. Load topic queries and cards
// only for the active topic, through the same entry on wide and small screens.
const TopicWidgetStack = lazy(() => import('./TopicWidgetStack'));

export function TopicWidgets({ term, inline = false }: { term: string; inline?: boolean }) {
  const widgets = <TopicWidgetStack term={term} />;
  return (
    <Suspense fallback={null}>
      {inline ? <View className="px-4 pb-2">{widgets}</View> : widgets}
    </Suspense>
  );
}
