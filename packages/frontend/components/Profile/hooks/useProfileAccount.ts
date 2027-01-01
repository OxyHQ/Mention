import { stripHandlePrefix } from '@mention/shared-types/handle';
import { useMemo } from 'react';
import { getNormalizedUserHandle } from '@oxy.so/core';
import { useProfileData, type ProfileData } from '@/hooks/useProfileData';

export interface ProfileAccount {
  /** The handle this account was looked up by, with any leading `@` stripped. */
  username: string;
  /** The canonical handle — `user` locally, `user@domain` when federated. */
  handle: string;
  isFederated: boolean;
  profileData: ProfileData | null;
  loading: boolean;
  layoutPending: boolean;
  /**
   * No such account (a 404, or a handle that resolved to nothing). Without a
   * profile and without this, the lookup FAILED — a retry, not "not found".
   */
  notFound: boolean;
  /** Refetches the identity and appearance payloads behind the profile chrome. */
  refresh: () => Promise<void>;
}

/** Resolve the supplied local or federated handle independently of its surface. */
export function useProfileAccount(routedUsername: string): ProfileAccount {
  const username = stripHandlePrefix(routedUsername);

  // A remote handle carries its server in the route segment.
  const isFederated = username.includes('@');
  const { data: profileData, loading, layoutPending, notFound, refresh } = useProfileData(username);

  const handle = useMemo<string>(
    () =>
      getNormalizedUserHandle({
        username: profileData?.username || username,
        instance: profileData?.instance,
        isFederated: profileData?.isFederated,
      }) || username,
    [profileData?.username, profileData?.instance, profileData?.isFederated, username],
  );

  return { username, handle, isFederated, profileData, loading, layoutPending, notFound, refresh };
}
