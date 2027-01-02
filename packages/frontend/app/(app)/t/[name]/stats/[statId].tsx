import { useLocalSearchParams } from '@/lib/navigation/router';
import { LazyTopicStatScreen } from '@/components/sharedRouteScreens';

export default function TrendStatRoute() {
  const { name, statId } = useLocalSearchParams<{ name: string; statId: string }>();
  return <LazyTopicStatScreen trend={name} statId={statId} />;
}
