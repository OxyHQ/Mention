import { Redirect, useLocalSearchParams } from '@/lib/navigation/router';
import { homeHrefPreservingEntry } from '@/lib/signupEntry';

/** Existing campaign links land on Home with their attribution query. */
export default function SignupRedirect() {
  const params = useLocalSearchParams();
  return <Redirect href={homeHrefPreservingEntry(params)} />;
}
