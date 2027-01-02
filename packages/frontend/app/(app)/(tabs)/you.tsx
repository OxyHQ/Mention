import { OwnProfileTab } from '@/components/Profile/OwnProfileTab';
import ProfileScreen from '@/components/ProfileScreen';

/** The native pager keeps one stable tab route across viewer changes. */
export default function YouTab() {
  return (
    <OwnProfileTab>{(user) => <ProfileScreen username={user.username} isRootTab />}</OwnProfileTab>
  );
}
