import { useEffect, useRef } from 'react';
import { useAuth } from '@oxy.so/services/ui/client';
import { useAccountEntry } from '@/components/auth/useAccountEntry';
import { accountEntryDestination } from '@/lib/accountEntryRoute';
import { type Href, useLocalSearchParams, useRouter } from '@/lib/navigation/router';

/**
 * `/signin` and `/signup`: a link that opens the account flow. The page the link
 * names (`returnTo`, a path of this app, else Home) replaces this route, and a
 * signed-out reader gets the Oxy account dialog over it on the matching view, the
 * same dialog the app's own buttons open (`useAccountEntry`). A reader who is
 * already signed in is only taken to the page.
 *
 * Pages that cannot open the dialog themselves link here: the pages served with no
 * React (`packages/web-dom`). When the account flow is a Bloom screen, these routes
 * open it instead, and every link keeps working.
 */
export function AccountEntryRoute({ view }: { view: 'signin' | 'signup' }) {
  const params = useLocalSearchParams();
  const router = useRouter();
  const { isAuthenticated, isAuthResolved } = useAuth();
  const { createAccount, signInAccount } = useAccountEntry();
  const handled = useRef(false);

  useEffect(() => {
    if (!isAuthResolved || handled.current) return;
    handled.current = true;
    router.replace(accountEntryDestination(params) as Href);
    if (isAuthenticated) return;
    if (view === 'signup') createAccount();
    else signInAccount();
  }, [isAuthResolved, isAuthenticated, params, router, view, createAccount, signInAccount]);

  return null;
}
