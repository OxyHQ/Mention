import type React from 'react';
import { useCallback, useState } from 'react';
import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useRouter, type Href } from '@/lib/navigation/router';

import { Tabs, TabsTrigger } from '@oxy.so/bloom/tabs';
import {
  ProfileShell,
  ProfileTabBarRow,
  laneTabKey,
  usePersonProfileView,
  type ProfileScreenProps,
  type ProfileTabDescriptor,
} from './Profile';

/** The native profile keeps the account summary and tab strip in one list. */
const ProfileScreen: React.FC<ProfileScreenProps> = ({
  username,
  tab = 'posts',
  laneId,
  isRootTab = false,
}) => {
  const router = useRouter();
  const { t } = useTranslation();
  // Active tab — local state so switching tabs does not remount the page.
  // Held as the tab's KEY, not its index: the strip's length depends on how
  // many lanes the publisher has, so an index means a different tab before and
  // after that list loads. A lane deep link therefore paints `posts` for one
  // frame and settles on the lane once its key resolves.
  const [activeTabKey, setActiveTabKey] = useState<string>(() =>
    laneId ? laneTabKey(laneId) : tab,
  );

  // The root profile lives inside the retained /you tab: its selection must
  // stay local. Replacing it with /@handle/media removes the entire root pager
  // from the native stack (and attempts to pop its last screen on Android).
  // A pushed profile owns a canonical profile route, so its URL follows the
  // selection with `replace`, without a history entry per internal tab.
  // WEB does the opposite — there the route owns the selection and each tab
  // is pushed, which is what makes Back return to the tab you came from. It
  // can, because there the strip outlives the navigation; here it does not.
  const onSelectTab = useCallback(
    (descriptor: ProfileTabDescriptor, href: Href) => {
      setActiveTabKey(descriptor.key);
      if (!isRootTab) router.replace(href);
    },
    [isRootTab, router],
  );

  const view = usePersonProfileView({ activeKey: activeTabKey, onSelectTab, username });

  const tabBar = (
    <ProfileTabBarRow>
      <Tabs
        value={view.activeDescriptor?.key ?? 'posts'}
        onValueChange={(key) => {
          if (key === 'manage-lanes') router.push('/lanes');
          else view.selectTab(key);
        }}
        variant="underline"
      >
        {view.tabDescriptors
          .map((descriptor) => ({
            id: descriptor.key,
            label: descriptor.label,
          }))
          .map((tab: { id: string; label: string; count?: number }) => (
            <TabsTrigger key={tab.id} value={tab.id} label={tab.label} count={tab.count} />
          ))}
        {view.isOwnProfile && (
          <TabsTrigger value="manage-lanes" label={t('lanes.title', { defaultValue: 'Lanes' })} />
        )}
      </Tabs>
    </ProfileTabBarRow>
  );

  return (
    <>
      {/* `web:z-auto` so this profile wrapper does not become its own
                stacking context and trap the sticky header chrome below the
                panel's bleed-mask/border overlays (see ProfileShell's root for
                the full rationale). No effect on native. */}
      <View className="flex-1 web:z-auto">
        {view.seo}
        <ProfileShell
          chrome={view.chrome}
          loading={view.loading}
          profileData={view.profileData}
          notFound={view.notFound}
          onRetry={view.refresh}
          banner={view.publication ? null : { uri: view.bannerUri }}
          skeletonVariant={view.publication ? 'publication' : 'person'}
          headerActions={view.headerActions}
          summary={view.summary}
          tabBar={tabBar}
          tabs={view.tabs}
          isRootTab={isRootTab}
        />
      </View>
    </>
  );
};

export default ProfileScreen;
