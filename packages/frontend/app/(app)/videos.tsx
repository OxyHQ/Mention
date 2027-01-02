import { legacyVideoDestination } from '@/lib/legacyPostLinks';
import { Redirect, useLocalSearchParams } from '@/lib/navigation/router';

/** Links shared before the Clips tab was named. */
export default function VideosLink() {
  const { postId, mediaIndex } = useLocalSearchParams();
  return <Redirect href={legacyVideoDestination(postId, mediaIndex)} />;
}
