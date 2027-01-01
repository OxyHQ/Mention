import ProfileScreen from '@/components/ProfileScreen';
import { useRoutedProfileUsername } from '@/components/Profile/hooks/useRoutedProfileUsername';

export default function ProfilePlaylistsRoute() {
  const username = useRoutedProfileUsername();
  return <ProfileScreen username={username} tab="playlists" />;
}
