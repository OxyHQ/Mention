import { useCallback, useMemo, type ReactNode } from 'react';
import { Platform } from 'react-native';
import { useTranslation } from 'react-i18next';
import { AccountAvatar } from '@/components/ui/AccountAvatar';
import { useHaptics } from '@oxy.so/bloom/hooks';
import { RiBookmarkFill } from '@oxy.so/bloom/icons/RiBookmarkFill';
import { RiBookmarkLine } from '@oxy.so/bloom/icons/RiBookmarkLine';
import { RiBroadcastLine } from '@oxy.so/bloom/icons/RiBroadcastLine';
import { RiFilmLine } from '@oxy.so/bloom/icons/RiFilmLine';
import { RiGroupFill } from '@oxy.so/bloom/icons/RiGroupFill';
import { RiGroupLine } from '@oxy.so/bloom/icons/RiGroupLine';
import { RiHashtag } from '@oxy.so/bloom/icons/RiHashtag';
import { RiHome5Fill } from '@oxy.so/bloom/icons/RiHome5Fill';
import { RiHome5Line } from '@oxy.so/bloom/icons/RiHome5Line';
import { RiListUnordered } from '@oxy.so/bloom/icons/RiListUnordered';
import { RiMegaphoneFill } from '@oxy.so/bloom/icons/RiMegaphoneFill';
import { RiMegaphoneLine } from '@oxy.so/bloom/icons/RiMegaphoneLine';
import { RiNotification3Fill } from '@oxy.so/bloom/icons/RiNotification3Fill';
import { RiNotification3Line } from '@oxy.so/bloom/icons/RiNotification3Line';
import { RiSearchFill } from '@oxy.so/bloom/icons/RiSearchFill';
import { RiSearchLine } from '@oxy.so/bloom/icons/RiSearchLine';
import { RiSettings3Fill } from '@oxy.so/bloom/icons/RiSettings3Fill';
import { RiSettings3Line } from '@oxy.so/bloom/icons/RiSettings3Line';
import { ClipsIcon } from '@/components/videos/ClipsIcon';
import type { AppDestination } from '@oxy.so/bloom/tab-pager';
import { TabPagerProvider } from '@oxy.so/bloom/tab-pager/expo-router';
import { useAuth, useOxy } from '@oxy.so/services/ui/client';
import { MEDIA_VARIANT_AVATAR } from '@mention/shared-types/post';
import { requestSettings } from '@/components/settings/settingsRoutes';
import { useCommunitiesPreview } from '@/hooks/useCommunitiesPreview';
import { useUnreadCount } from '@/hooks/useUnreadCount';
import { prepareNotificationsIsland } from '@/components/notifications/island/prepareNotificationsIsland';

/** The reader's own avatar, at whatever box the bar or the sidebar asks for. */
function ProfileAvatar({ width }: { width?: number }) {
  const { user } = useAuth();
  return (
    <AccountAvatar
      account={user ?? undefined}
      size={width ?? 26}
      source={user?.avatar}
      // Photo-less accounts get their initial, as in the Oxy account menu.
      name={user?.name?.displayName || user?.username || undefined}
      variant={MEDIA_VARIANT_AVATAR}
    />
  );
}

/**
 * Every place Mention's navigation leads, declared once. Bloom draws the rest
 * from it: the pager's pages, the bottom bar, and the app shell's sidebar with
 * its selection, badges and drawer.
 *
 * The pages, in pager order: the camera left of Home with no item anywhere —
 * reached by swiping right off the feed, as on Instagram, and never preloaded
 * (a neighbour would hold the sensor open behind the feed) — and the composer
 * last, past Profile on the side of the bar's FAB, mounted only when opened.
 * On web the profile is the viewer's own `/@handle`; on native it is `/you`.
 * The sidebar lists Profile second, right after Home (`sidebarAfter`).
 */
export function useMentionDestinations(): AppDestination[] {
  const { t } = useTranslation();
  const { user, showBottomSheet } = useAuth();
  const haptic = useHaptics();
  const unreadCount = useUnreadCount();
  const communitiesPreview = useCommunitiesPreview();
  const username = user?.username;
  const openAccounts = useCallback(() => {
    haptic('heavy');
    showBottomSheet?.('ManageAccount');
  }, [haptic, showBottomSheet]);

  return useMemo<AppDestination[]>(
    () => [
      { name: 'camera', href: '/camera', page: true },
      {
        name: 'index',
        href: '/',
        bar: true,
        preload: true,
        label: t('sidebar.home'),
        icon: RiHome5Line,
        activeIcon: RiHome5Fill,
      },
      {
        name: 'explore',
        href: '/explore',
        label: t('sidebar.explore'),
        icon: RiSearchLine,
        activeIcon: RiSearchFill,
      },
      {
        name: 'videos',
        href: '/videos',
        bar: true,
        preload: true,
        label: t('videos.clips'),
        icon: ClipsIcon,
      },
      { name: 'watch', href: '/watch', label: t('sidebar.watch'), icon: RiFilmLine },
      {
        name: 'notifications',
        href: '/notifications',
        bar: true,
        preload: true,
        label: t('sidebar.notifications'),
        icon: RiNotification3Line,
        activeIcon: RiNotification3Fill,
        badge: unreadCount,
        // A press-in on the tab hands the Compose island its last props and composes it ahead
        // (P3). `prepare` is Bloom's (#1128); spread so an older Bloom's type takes it, and ignores it.
        ...({ prepare: prepareNotificationsIsland } as object),
      },
      {
        name: 'live-rooms',
        href: '/live-rooms',
        label: t('sidebar.liveRooms'),
        icon: RiBroadcastLine,
      },
      {
        name: 'channels',
        href: '/channels',
        label: t('sidebar.channels'),
        icon: RiMegaphoneLine,
        activeIcon: RiMegaphoneFill,
      },
      ...(communitiesPreview
        ? [
            {
              name: 'communities',
              href: '/communities',
              label: t('sidebar.communities', { defaultValue: 'Communities' }),
              icon: RiGroupLine,
              activeIcon: RiGroupFill,
            },
          ]
        : []),
      {
        name: 'saved',
        href: '/saved',
        label: t('sidebar.saved'),
        icon: RiBookmarkLine,
        activeIcon: RiBookmarkFill,
      },
      { name: 'feeds', href: '/feeds', label: t('sidebar.feeds'), icon: RiHashtag },
      { name: 'lists', href: '/lists', label: t('sidebar.lists'), icon: RiListUnordered },
      {
        name: 'you',
        href: Platform.OS === 'web' && username ? `/@${username}` : '/you',
        bar: true,
        preload: true,
        // A signed-out reader has no profile to go to.
        sidebar: Boolean(user),
        // Second in the sidebar, right after Home; last in the bar, by the FAB.
        sidebarAfter: 'index',
        label: t('sidebar.profile'),
        icon: ProfileAvatar,
        onLongPress: openAccounts,
      },
      {
        // A sheet, not a page.
        name: 'settings',
        href: '/settings',
        label: t('sidebar.settings'),
        icon: RiSettings3Line,
        activeIcon: RiSettings3Fill,
        // Through the settings channel: the dialog's provider mounts below this
        // navigation.
        onPress: () => requestSettings('/settings'),
      },
      { name: 'write', href: '/write', page: true },
    ],
    [t, unreadCount, communitiesPreview, username, user, openAccounts],
  );
}

/**
 * Bloom's navigation over Mention's destinations; mounted above the app shell.
 * Pressing the place already in front takes the reader back to the top of it,
 * then reloads.
 */
export function MentionNavigation({ children }: { children: ReactNode }) {
  const { user, isAuthResolved, canUsePrivateApi } = useAuth();
  const { activeSessionId } = useOxy();
  // A predictive gesture cannot commit history from a different account or
  // session, including a new session belonging to the same account.
  const navigationScopeKey = JSON.stringify([
    isAuthResolved,
    canUsePrivateApi,
    user?.id ?? null,
    activeSessionId ?? null,
  ]);
  return (
    <TabPagerProvider
      destinations={useMentionDestinations()}
      navigationScopeKey={navigationScopeKey}
    >
      {children}
    </TabPagerProvider>
  );
}
