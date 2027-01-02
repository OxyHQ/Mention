import { composePostDestination } from '@/lib/legacyPostLinks';
import { Redirect, useLocalSearchParams } from '@/lib/navigation/router';

export default function ComposeEditLink() {
  const { postId } = useLocalSearchParams();
  return <Redirect href={composePostDestination('editPostId', postId)} />;
}
