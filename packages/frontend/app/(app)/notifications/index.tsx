import { Redirect, useLocalSearchParams } from '@/lib/navigation/router';

export default function LegacyNotificationInbox() {
  const params = useLocalSearchParams();
  return <Redirect href={{ pathname: '/activity', params }} />;
}
