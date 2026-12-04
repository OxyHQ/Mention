import { Redirect, useLocalSearchParams } from '@/lib/navigation/router';

export default function LegacyPrivateMentions() {
  const params = useLocalSearchParams();
  return <Redirect href={{ pathname: '/activity/private-mentions', params }} />;
}
