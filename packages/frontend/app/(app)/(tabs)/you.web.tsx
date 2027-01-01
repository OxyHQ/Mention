import { OwnProfileTab } from '@/components/Profile/OwnProfileTab';
import { Redirect } from '@/lib/navigation/router';

/** Web profile chrome belongs to the [username] layout. The signed-in bar already links there. */
export default function YouTabWeb() {
  return <OwnProfileTab>{(user) => <Redirect href={`/@${user.username}`} />}</OwnProfileTab>;
}
