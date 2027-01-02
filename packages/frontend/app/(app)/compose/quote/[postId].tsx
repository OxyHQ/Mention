import { composePostDestination } from '@/lib/legacyPostLinks';
import { Redirect, useLocalSearchParams } from '@/lib/navigation/router';

export default function ComposeQuoteLink() {
  const { postId } = useLocalSearchParams();
  return <Redirect href={composePostDestination('quotePostId', postId)} />;
}
