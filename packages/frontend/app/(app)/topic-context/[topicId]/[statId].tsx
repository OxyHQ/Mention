import { useLocalSearchParams } from '@/lib/navigation/router';
import { LazyTopicStatScreen } from '@/components/sharedRouteScreens';

/** `/topic-context/<topic>/<stat>`: the screen behind a stat of a topic context card. */
export default function TopicContextStatRoute() {
  const { topicId, statId } = useLocalSearchParams<{ topicId: string; statId: string }>();
  return <LazyTopicStatScreen topicId={topicId} statId={statId} />;
}
