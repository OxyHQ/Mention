import { useSyncExternalStore } from 'react';
import { useAuth } from '@oxy.so/services/ui/client';
import { currentAccountId, subscribeAccount } from '@/lib/accountScope';

/** Only a resolved, genuinely signed-out reader can use a public story link. */
export function useStoryAccess() {
  const {
    oxyServices,
    user,
    isAuthenticated,
    canUsePrivateApi,
    isAuthResolved,
    isPrivateApiPending,
  } = useAuth();
  const account = useSyncExternalStore(subscribeAccount, currentAccountId, () => null);
  // A batched A → B → A transition keeps the id but retires the old viewer.
  const epoch = useSyncExternalStore(
    subscribeAccount,
    () => oxyServices.http.getSessionEpoch(),
    () => 0,
  );
  if (!isAuthResolved || isPrivateApiPending) return { pending: true };
  if (account && account === user?.id && canUsePrivateApi) return { viewer: account, epoch };
  if (!account && !isAuthenticated && !user?.id && !canUsePrivateApi)
    return { viewer: null, epoch };
  return { pending: false };
}
