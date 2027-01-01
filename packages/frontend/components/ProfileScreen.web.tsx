import type React from 'react';
import { Redirect } from '@/lib/navigation/router';
import { useAuth } from '@oxy.so/services/ui/client';

import { profileBasePath } from './Profile/profileRoute';
import { ProfileTabs } from './Profile/LazyProfileTabs';
import { useProfileAccount } from './Profile/hooks/useProfileAccount';
import { isProfilePrivate, viewerOwnsProfile } from './Profile/profileViewer';
import {
  profileTabsForAccountKind,
  profileLayoutOf,
  type ProfileScreenProps,
} from './Profile/types';

/** The web layout owns the masthead, each tab owns its content. */
const ProfileScreen: React.FC<ProfileScreenProps> = ({ username, tab = 'posts', laneId }) => {
  const account = useProfileAccount(username);
  const { isFederated, profileData } = account;
  const { user: currentUser } = useAuth();

  // A link to a tab that this layout cannot offer goes to the same account.
  // Keep the web layout's navigator mounted while the selected tab changes.
  if (account.layoutPending && tab === 'writers') return null;
  if (
    profileData &&
    tab !== 'shop' &&
    !profileTabsForAccountKind(profileData.kind, profileLayoutOf(profileData)).includes(tab)
  ) {
    if (account.layoutPending) return null;
    return <Redirect href={profileBasePath(account.handle)} />;
  }

  return (
    <ProfileTabs
      tab={tab}
      laneId={laneId}
      profileId={profileData?.id}
      isPrivate={isProfilePrivate(profileData)}
      isOwnProfile={viewerOwnsProfile(profileData, currentUser?.id, isFederated)}
      isFederated={isFederated}
      actorUri={profileData?.actorUri}
    />
  );
};

export default ProfileScreen;
