import { useLocalSearchParams } from '@/lib/navigation/router';
import { TopicStatScreen } from '@/components/TopicContext/TopicStatScreen';

/** `/topic-context/<topic>/<stat>`: the screen behind a stat of a topic context card. */
export default function TopicContextStatRoute() {
  const { topicId, statId } = useLocalSearchParams<{ topicId: string; statId: string }>();
  return <TopicStatScreen topicId={topicId} statId={statId} />;
}
