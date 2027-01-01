import { ProfileTabs, type ProfileTabsRuntimeProps } from './ProfileTabs';
import { ProfileContent } from './ProfileContent';
import type { ProfileContentProps } from './types';

// Use one lazy component for both slots. Once the tab has requested this
// module, the summary can render synchronously when the profile data arrives.
export default function ProfileBody(
  props: { summary: ProfileContentProps } | { tabs: ProfileTabsRuntimeProps },
) {
  return 'summary' in props ? (
    <ProfileContent {...props.summary} />
  ) : (
    <ProfileTabs {...props.tabs} />
  );
}
