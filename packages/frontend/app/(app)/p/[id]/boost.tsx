import { isSharedPostId } from '@/lib/legacyPostLinks';
import { Redirect, useLocalSearchParams } from '@/lib/navigation/router';

/** The old URL of the reposts list. */
export default function PostBoostRedirect() {
  const { id } = useLocalSearchParams();
  return (
    <Redirect href={isSharedPostId(id) ? { pathname: '/p/[id]/reposts', params: { id } } : '/'} />
  );
}
