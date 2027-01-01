import { Redirect } from '@/lib/navigation/router';
import { useRoutedProfileUsername } from '@/components/Profile/hooks/useRoutedProfileUsername';

export default function ProfileVideosRoute() {
  const username = useRoutedProfileUsername();
  return <Redirect href={`/@${username}/watch`} />;
}
