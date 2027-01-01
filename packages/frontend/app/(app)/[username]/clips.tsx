import ProfileScreen from '@/components/ProfileScreen';
import { useRoutedProfileUsername } from '@/components/Profile/hooks/useRoutedProfileUsername';

export default function ProfileClipsRoute() {
  const username = useRoutedProfileUsername();
  return <ProfileScreen username={username} tab="clips" />;
}
