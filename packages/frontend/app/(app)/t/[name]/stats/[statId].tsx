import { useLocalSearchParams } from '@/lib/navigation/router';
import { TopicStatScreen } from '@/components/TopicContext/TopicStatScreen';

export default function TrendStatRoute() {
  const { name, statId } = useLocalSearchParams<{ name: string; statId: string }>();
  return <TopicStatScreen trend={name} statId={statId} />;
}
