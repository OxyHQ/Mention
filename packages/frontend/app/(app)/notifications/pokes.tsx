import { Redirect, useLocalSearchParams } from '@/lib/navigation/router';

export default function LegacyPokes() {
  const params = useLocalSearchParams();
  return <Redirect href={{ pathname: '/activity/pokes', params }} />;
}
