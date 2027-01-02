import { composePostDestination } from '@/lib/legacyPostLinks';
import { Redirect, useLocalSearchParams } from '@/lib/navigation/router';

export default function ComposeReplyLink() {
  const { postId } = useLocalSearchParams();
  return <Redirect href={composePostDestination('replyToPostId', postId)} />;
}
