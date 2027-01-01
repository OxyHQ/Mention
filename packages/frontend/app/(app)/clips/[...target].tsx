import { Redirect, useLocalSearchParams } from '@/lib/navigation/router';
import { clipsDestination } from '@/lib/clipsDestination';

/** Keep one player and one scroll history, whether a clip opened from the web or the tab. */
export default function SharedClipRoute() {
  const { target } = useLocalSearchParams<{ target?: string[] | string }>();
  return <Redirect href={clipsDestination(target)} />;
}
