import { useCallback, useMemo, type ReactNode } from 'react';
import { Platform } from 'react-native';
import { useTranslation } from 'react-i18next';
import { AccountAvatar } from '@/components/ui/AccountAvatar';
import { useHaptics } from '@oxy.so/bloom/hooks';
import { OxyBookmarkFill } from '@oxy.so/bloom/icons/OxyBookmarkFill';
import { OxyBookmark } from '@oxy.so/bloom/icons/OxyBookmark';
import { OxyLiveRoom } from '@oxy.so/bloom/icons/OxyLiveRoom';
import { OxyWatch } from '@oxy.so/bloom/icons/OxyWatch';
import { OxySendPlane } from '@oxy.so/bloom/icons/OxySendPlane';
import { OxySendPlaneFill } from '@oxy.so/bloom/icons/OxySendPlaneFill';
import { OxyGroupFill } from '@oxy.so/bloom/icons/OxyGroupFill';
import { OxyGroup } from '@oxy.so/bloom/icons/OxyGroup';
import { OxyHashtag } from '@oxy.so/bloom/icons/OxyHashtag';
import { OxyHomeFill } from '@oxy.so/bloom/icons/OxyHomeFill';
import { OxyHome } from '@oxy.so/bloom/icons/OxyHome';
import { OxyListUnordered } from '@oxy.so/bloom/icons/OxyListUnordered';
import { OxyLikeFill } from '@oxy.so/bloom/icons/OxyLikeFill';
import { OxyLike } from '@oxy.so/bloom/icons/OxyLike';
import { RiSearchFill } from '@oxy.so/bloom/icons/RiSearchFill';
import { RiSearchLine } from '@oxy.so/bloom/icons/RiSearchLine';
import { RiSettings3Fill } from '@oxy.so/bloom/icons/RiSettings3Fill';
import { RiSettings3Line } from '@oxy.so/bloom/icons/RiSettings3Line';
import { OxyClips } from '@oxy.so/bloom/icons/OxyClips';
import { OxyClipsFill } from '@oxy.so/bloom/icons/OxyClipsFill';
import { OxyLiveRoomFill } from '@oxy.so/bloom/icons/OxyLiveRoomFill';
import { OxyWatchFill } from '@oxy.so/bloom/icons/OxyWatchFill';
import type { AppDestination } from '@oxy.so/bloom/tab-pager';
import { TabPagerProvider } from '@oxy.so/bloom/tab-pager/expo-router';
import { useAuth, useOxy } from '@oxy.so/services/ui/client';
import { MEDIA_VARIANT_AVATAR } from '@mention/shared-types/post';
import { requestSettings } from '@/components/settings/settingsRoutes';
import { useCommunitiesPreview } from '@/hooks/useCommunitiesPreview';
import { useCanPost } from '@/hooks/useCanPost';
import { useUnreadCount } from '@/hooks/useUnreadCount';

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
  const canPost = useCanPost();
  const unreadCount = useUnreadCount();
  const communitiesPreview = useCommunitiesPreview();
  const username = user?.username;
  const openAccounts = useCallback(() => {
    haptic('heavy');
    showBottomSheet?.('ManageAccount');
  }, [haptic, showBottomSheet]);

  return useMemo<AppDestination[]>(
    () => [
      ...(canPost ? [{ name: 'camera', href: '/camera', page: true }] : []),
      {
        name: 'index',
        href: '/',
        bar: true,
        preload: true,
        label: t('sidebar.home'),
        icon: OxyHome,
        activeIcon: OxyHomeFill,
      },
      {
        name: 'explore',
        href: '/explore',
        label: t('sidebar.explore'),
        icon: RiSearchLine,
        activeIcon: RiSearchFill,
      },
      {
        name: 'clips',
        href: '/clips',
        bar: true,
        preload: true,
        label: t('videos.clips'),
        icon: OxyClips,
        activeIcon: OxyClipsFill,
      },
      {
        name: 'watch',
        href: '/watch',
        label: t('sidebar.watch'),
        icon: OxyWatch,
        activeIcon: OxyWatchFill,
      },
      {
        name: 'activity',
        href: '/activity',
        bar: true,
        preload: true,
        label: t('sidebar.notifications'),
        icon: OxyLike,
        activeIcon: OxyLikeFill,
        badge: unreadCount,
      },
      ...(user?.id
        ? [
            {
              name: 'chat',
              href: '/chat' as const,
              label: t('sidebar.chat', { defaultValue: 'Chat' }),
              icon: OxySendPlane,
              activeIcon: OxySendPlaneFill,
            },
          ]
        : []),
      {
        name: 'live-rooms',
        href: '/live-rooms',
        label: t('sidebar.liveRooms'),
        icon: OxyLiveRoom,
        activeIcon: OxyLiveRoomFill,
      },
      ...(communitiesPreview
        ? [
            {
              name: 'communities',
              href: '/communities',
              label: t('sidebar.communities', { defaultValue: 'Communities' }),
              icon: OxyGroup,
              activeIcon: OxyGroupFill,
            },
          ]
        : []),
      {
        name: 'saved',
        href: '/saved',
        label: t('sidebar.saved'),
        icon: OxyBookmark,
        activeIcon: OxyBookmarkFill,
      },
      { name: 'feeds', href: '/feeds', label: t('sidebar.feeds'), icon: OxyHashtag },
      { name: 'lists', href: '/lists', label: t('sidebar.lists'), icon: OxyListUnordered },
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
      ...(canPost ? [{ name: 'write', href: '/write', page: true }] : []),
    ],
    [canPost, t, unreadCount, communitiesPreview, username, user, openAccounts],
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
