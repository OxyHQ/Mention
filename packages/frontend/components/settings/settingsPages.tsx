import { useMentionSettings } from '@/context/MentionSettingsContext';
import { useAuth } from '@oxy.so/services/ui/client';
import CommerceSettingsPage from './pages/commerce';
import TipsSettingsPage from './pages/tips';
import { RiHandCoinLine } from '@oxy.so/bloom/icons/RiHandCoinLine';
import { RiShoppingBag3Line } from '@oxy.so/bloom/icons/RiShoppingBag3Line';
import DeckSettingsPage from './pages/deck';
import { useTranslation } from 'react-i18next';
import type { SettingsModalPage, SettingsNavGroup } from '@oxy.so/bloom/settings-modal';
import { RiAccessibilityLine } from '@oxy.so/bloom/icons/RiAccessibilityLine';
import { OxyBroadcast } from '@oxy.so/bloom/icons/OxyBroadcast';
import { RiChat3Line } from '@oxy.so/bloom/icons/RiChat3Line';
import { OxyEdit } from '@oxy.so/bloom/icons/OxyEdit';
import { OxyEarth } from '@oxy.so/bloom/icons/OxyEarth';
import { OxyEyeOff } from '@oxy.so/bloom/icons/OxyEyeOff';
import { RiGlobalLine } from '@oxy.so/bloom/icons/RiGlobalLine';
import { OxyHeart } from '@oxy.so/bloom/icons/OxyHeart';
import { OxyInformation } from '@oxy.so/bloom/icons/OxyInformation';
import { OxyListUnordered } from '@oxy.so/bloom/icons/OxyListUnordered';
import { RiNotification3Line } from '@oxy.so/bloom/icons/RiNotification3Line';
import { RiPaletteLine } from '@oxy.so/bloom/icons/RiPaletteLine';
import { OxyImage } from '@oxy.so/bloom/icons/OxyImage';
import { OxyPlay } from '@oxy.so/bloom/icons/OxyPlay';
import { RiSparklingLine } from '@oxy.so/bloom/icons/RiSparklingLine';
import { RiUserLine } from '@oxy.so/bloom/icons/RiUserLine';
import Page0 from './pages/account';
import Page1 from './pages/about';
import Page2 from './pages/accessibility';
import Page3 from './pages/appearance';
import Page4 from './pages/connected-ai';
import Page5 from './pages/external-media';
import UploadQualityPage from './pages/upload-quality';
import Page6 from './pages/fediverse/index';
import TransparencySettingsPage from './pages/fediverse/transparency';
import Page8 from './pages/feed';
import Page9 from './pages/for-you';
import Page10 from './pages/interests';
import Page11 from './pages/language';
import Page12 from './pages/live-presence';
import Page13 from './pages/notifications/subscriptions';
import Page14 from './pages/notifications';
import Page15 from './pages/privacy/blocked';
import CloseFriendsPage from './pages/privacy/close-friends';
import Page16 from './pages/privacy/hidden-words';
import Page17 from './pages/privacy/hide-counts';
import Page18 from './pages/privacy/muted-lanes';
import MutedAccountsPage from './pages/privacy/muted-accounts';
import WatchHistoryPage from './pages/privacy/watch-history';
import Page19 from './pages/privacy/online-status';
import Page20 from './pages/privacy/profile-visibility';
import Page21 from './pages/privacy/restricted';
import Page22 from './pages/privacy/tags-mentions';
import Page23 from './pages/privacy';
import Page24 from './pages/thread-preferences';
import EditProfilePage from './pages/edit-profile';

export interface MentionSettingsPages {
  pages: Record<string, SettingsModalPage>;
  groups: SettingsNavGroup[];
}

/**
 * Every settings page and the navigation that lists them. Only
 * `MentionSettingsModal` imports this, so the pages share its async chunk.
 */
export function useMentionSettingsPages(): MentionSettingsPages {
  const { t } = useTranslation();
  const { navigate } = useMentionSettings();
  const { isAuthResolved, isAuthenticated } = useAuth();
  const pages = {
    commerce: {
      title: t('commerce.shop', { defaultValue: 'Shop' }),
      content: <CommerceSettingsPage />,
    },
    tips: { title: t('tips.settings.title'), content: <TipsSettingsPage /> },
    deck: { title: t('deck.workspace.title', 'Deck'), content: <DeckSettingsPage /> },
    account: {
      title: t('settings.account.manageAccount', { defaultValue: 'Account' }),
      content: <Page0 />,
    },
    'edit-profile': {
      title: t('profile.editProfile'),
      content: <EditProfilePage />,
    },
    about: {
      title: t('settings.aboutMention.title', { defaultValue: 'About' }),
      content: <Page1 />,
    },
    accessibility: {
      title: t('settings.accessibility.title', {
        defaultValue: 'Accessibility',
      }),
      content: <Page2 />,
    },
    appearance: {
      title: t('settings.appearance.title', 'Appearance'),
      content: <Page3 />,
    },
    'connected-ai': {
      title: t('mcp.connections.title', { defaultValue: 'Connected AI' }),
      content: <Page4 />,
    },
    'external-media': {
      title: t('settings.externalMedia.title', {
        defaultValue: 'External media',
      }),
      content: <Page5 />,
    },
    'upload-quality': {
      title: t('settings.uploadQuality.title'),
      content: <UploadQualityPage />,
    },
    fediverse: {
      title: t('fediverse.settings.title'),
      content: <Page6 />,
    },
    'fediverse/transparency': {
      title: t('transparency.title'),
      content: <TransparencySettingsPage />,
    },
    feed: {
      title: t('settings.feed.title'),
      content: <Page8 />,
    },
    'for-you': {
      title: t('feed.tuning.title', { defaultValue: 'For You' }),
      content: <Page9 />,
    },
    interests: {
      title: t('settings.interests.title', { defaultValue: 'Your interests' }),
      content: <Page10 />,
    },
    language: {
      title: t('settings.language.title'),
      content: <Page11 />,
    },
    'live-presence': {
      title: t('settings.livePresence.title', {
        defaultValue: 'Live presence',
      }),
      content: <Page12 />,
    },
    'notifications/subscriptions': {
      title: t('subscription.list.title', {
        defaultValue: 'Activity notifications',
      }),
      content: <Page13 />,
    },
    notifications: {
      title: t('settings.notifications.title', {
        defaultValue: 'Notifications',
      }),
      content: <Page14 />,
    },
    'privacy/blocked': {
      title: t('settings.privacy.blockedProfiles'),
      content: <Page15 />,
    },
    'privacy/close-friends': {
      title: t('stories.create.closeFriendsShort'),
      content: <CloseFriendsPage />,
    },
    'privacy/hidden-words': {
      title: t('settings.privacy.hiddenWords'),
      content: <Page16 />,
    },
    'privacy/hide-counts': {
      title: t('settings.privacy.hideAllCounts'),
      content: <Page17 />,
    },
    'privacy/muted-accounts': {
      title: t('settings.privacy.mutedAccounts.title'),
      content: <MutedAccountsPage />,
    },
    'privacy/muted-lanes': {
      title: t('lanes.muted.title', { defaultValue: 'Muted lanes' }),
      content: <Page18 />,
    },
    'privacy/watch-history': {
      title: t('settings.privacy.watchHistory'),
      content: <WatchHistoryPage />,
    },
    'privacy/online-status': {
      title: t('settings.privacy.onlineStatus.title'),
      content: <Page19 />,
    },
    'privacy/profile-visibility': {
      title: t('settings.privacy.privateProfile'),
      content: <Page20 />,
    },
    'privacy/restricted': {
      title: t('settings.privacy.restrictedProfiles'),
      content: <Page21 />,
    },
    'privacy/tags-mentions': {
      title: t('settings.privacy.tagsAndMentions'),
      content: <Page22 />,
    },
    privacy: {
      title: t('settings.privacy.title'),
      content: <Page23 />,
    },
    'thread-preferences': {
      title: t('settings.threadPreferences.title', {
        defaultValue: 'Thread preferences',
      }),
      content: <Page24 />,
    },
  };
  const groups: SettingsNavGroup[] = [
    {
      key: 'personal',
      label: t('settings.title', { defaultValue: 'Settings' }),
      items: [
        {
          key: 'account',
          page: 'account',
          label: pages.account.title,
          icon: RiUserLine,
        },
        {
          key: 'edit-profile',
          page: 'edit-profile',
          label: pages['edit-profile'].title,
          icon: OxyEdit,
        },
        {
          key: 'commerce',
          page: 'commerce',
          label: pages.commerce.title,
          icon: RiShoppingBag3Line,
        },
        {
          key: 'tips',
          page: 'tips',
          label: pages.tips.title,
          icon: RiHandCoinLine,
        },
        {
          key: 'privacy',
          page: 'privacy',
          label: pages.privacy.title,
          icon: OxyEyeOff,
        },
        {
          key: 'notifications',
          page: 'notifications',
          label: pages.notifications.title,
          icon: RiNotification3Line,
        },
        {
          key: 'fediverse',
          page: 'fediverse',
          label: pages.fediverse.title,
          icon: OxyEarth,
        },
        {
          key: 'connected-ai',
          page: 'connected-ai',
          label: pages['connected-ai'].title,
          icon: RiSparklingLine,
        },
      ],
    },
    {
      key: 'preferences',
      label: t('settings.preferences.title', { defaultValue: 'Preferences' }),
      items: [
        {
          key: 'appearance',
          page: 'appearance',
          label: pages.appearance.title,
          icon: RiPaletteLine,
        },
        {
          key: 'accessibility',
          page: 'accessibility',
          label: pages.accessibility.title,
          icon: RiAccessibilityLine,
        },
        {
          key: 'deck',
          page: 'deck',
          label: pages.deck.title,
          icon: OxyListUnordered,
        },
        {
          key: 'feed',
          page: 'feed',
          label: pages.feed.title,
          icon: OxyListUnordered,
        },
        {
          key: 'for-you',
          page: 'for-you',
          label: pages['for-you'].title,
          icon: RiSparklingLine,
        },
        {
          key: 'live-presence',
          page: 'live-presence',
          label: pages['live-presence'].title,
          icon: OxyBroadcast,
        },
        {
          key: 'interests',
          page: 'interests',
          label: pages.interests.title,
          icon: OxyHeart,
        },
        {
          key: 'external-media',
          page: 'external-media',
          label: pages['external-media'].title,
          icon: OxyPlay,
        },
        {
          key: 'upload-quality',
          page: 'upload-quality',
          label: pages['upload-quality'].title,
          icon: OxyImage,
        },
        {
          key: 'thread-preferences',
          page: 'thread-preferences',
          label: pages['thread-preferences'].title,
          icon: RiChat3Line,
        },
        {
          key: 'language',
          page: 'language',
          label: pages.language.title,
          icon: RiGlobalLine,
        },
        // The account menu's Plus destination owns platform availability
        // and subscription state. Leave the dialog before navigating there.
        ...(isAuthResolved && isAuthenticated
          ? [
              {
                key: 'plus',
                label: t('sidebar.accountMenu.plus'),
                icon: RiSparklingLine,
                onPress: () => navigate('/plus'),
              },
            ]
          : []),
        {
          key: 'about',
          page: 'about',
          label: pages.about.title,
          icon: OxyInformation,
        },
      ],
    },
  ];
  return { pages, groups };
}
