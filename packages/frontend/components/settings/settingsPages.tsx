import { CommerceSettingsPage } from './pages/commerce.bloom';
import { PlusSettingsPage } from './pages/plus.bloom';
import { RiShoppingBag3Line } from '@oxy.so/bloom/icons/RiShoppingBag3Line';
import { DeckSettingsPage } from './pages/deck.bloom';
import { useTranslation } from 'react-i18next';
import type { SettingsModalPage, SettingsNavGroup } from '@oxy.so/bloom/settings-modal';
import { RiAccessibilityLine } from '@oxy.so/bloom/icons/RiAccessibilityLine';
import { RiBroadcastLine } from '@oxy.so/bloom/icons/RiBroadcastLine';
import { RiChat3Line } from '@oxy.so/bloom/icons/RiChat3Line';
import { RiEditLine } from '@oxy.so/bloom/icons/RiEditLine';
import { RiEarthLine } from '@oxy.so/bloom/icons/RiEarthLine';
import { RiEyeOffLine } from '@oxy.so/bloom/icons/RiEyeOffLine';
import { RiGlobalLine } from '@oxy.so/bloom/icons/RiGlobalLine';
import { RiHeartLine } from '@oxy.so/bloom/icons/RiHeartLine';
import { RiInformationLine } from '@oxy.so/bloom/icons/RiInformationLine';
import { RiListUnordered } from '@oxy.so/bloom/icons/RiListUnordered';
import { RiNotification3Line } from '@oxy.so/bloom/icons/RiNotification3Line';
import { RiPaletteLine } from '@oxy.so/bloom/icons/RiPaletteLine';
import { RiPlayLine } from '@oxy.so/bloom/icons/RiPlayLine';
import { RiSparklingLine } from '@oxy.so/bloom/icons/RiSparklingLine';
import { RiUserLine } from '@oxy.so/bloom/icons/RiUserLine';
import { AccountSettingsContent as Page0 } from './pages/account.bloom';
import { AboutScreen as Page1 } from './pages/about.bloom';
import { AccessibilitySettingsContent as Page2 } from './pages/accessibility.bloom';
import { AppearanceSettingsScreen as Page3 } from './pages/appearance.bloom';
import Page4 from './pages/connected-ai';
import { ExternalMediaSettingsScreen as Page5 } from './pages/external-media.bloom';
import { FediverseSettingsScreen as Page6 } from './pages/fediverse/index.bloom';
import TransparencySettingsPage from './pages/fediverse/transparency';
import { FeedSettingsScreen as Page8 } from './pages/feed.bloom';
import { ForYouTuningScreen as Page9 } from './pages/for-you.bloom';
import { InterestsSettingsScreen as Page10 } from './pages/interests.bloom';
import { LanguageSettingsScreen as Page11 } from './pages/language.bloom';
import { LivePresenceScreen as Page12 } from './pages/live-presence.bloom';
import { ActivitySubscriptionsScreen as Page13 } from './pages/notifications/subscriptions.bloom';
import { NotificationSettingsScreen as Page14 } from './pages/notifications.bloom';
import { BlockedUsersScreen as Page15 } from './pages/privacy/blocked.bloom';
import Page16 from './pages/privacy/hidden-words';
import { HideCountsScreen as Page17 } from './pages/privacy/hide-counts.bloom';
import Page18 from './pages/privacy/muted-lanes';
import { MutedAccountsScreen as MutedAccountsPage } from './pages/privacy/muted-accounts.bloom';
import { OnlineStatusScreen as Page19 } from './pages/privacy/online-status.bloom';
import { AvailableProfileVisibilityScreen as Page20 } from './pages/privacy/profile-visibility.bloom';
import { RestrictedUsersScreen as Page21 } from './pages/privacy/restricted.bloom';
import { TagsMentionsScreen as Page22 } from './pages/privacy/tags-mentions.bloom';
import { AvailablePrivacySettingsScreen as Page23 } from './pages/privacy.bloom';
import { ThreadPreferencesScreen as Page24 } from './pages/thread-preferences.bloom';
import { EditProfileSettingsPage as EditProfilePage } from './pages/edit-profile.bloom';
import { toElement } from '@oxy.so/bloom-language/core';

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
  const pages = {
    commerce: {
      title: t('commerce.shop', { defaultValue: 'Shop' }),
      content: toElement(CommerceSettingsPage()),
    },
    deck: { title: t('deck.workspace.title', 'Deck'), content: toElement(DeckSettingsPage()) },
    account: {
      title: t('settings.account.manageAccount', { defaultValue: 'Account' }),
      content: toElement(Page0()),
    },
    plus: {
      title: 'Plus',
      content: toElement(PlusSettingsPage()),
    },
    'edit-profile': {
      title: t('profile.editProfile'),
      content: toElement(EditProfilePage()),
    },
    about: {
      title: t('settings.aboutMention.title', { defaultValue: 'About' }),
      content: toElement(Page1()),
    },
    accessibility: {
      title: t('settings.accessibility.title', {
        defaultValue: 'Accessibility',
      }),
      content: toElement(Page2()),
    },
    appearance: {
      title: t('settings.appearance.title', 'Appearance'),
      content: toElement(Page3()),
    },
    'connected-ai': {
      title: t('mcp.connections.title', { defaultValue: 'Connected AI' }),
      content: <Page4 />,
    },
    'external-media': {
      title: t('settings.externalMedia.title', {
        defaultValue: 'External media',
      }),
      content: toElement(Page5()),
    },
    fediverse: {
      title: t('fediverse.settings.title'),
      content: toElement(Page6()),
    },
    'fediverse/transparency': {
      title: t('transparency.title'),
      content: <TransparencySettingsPage />,
    },
    feed: {
      title: t('settings.feed.title'),
      content: toElement(Page8()),
    },
    'for-you': {
      title: t('feed.tuning.title', { defaultValue: 'For You' }),
      content: toElement(Page9()),
    },
    interests: {
      title: t('settings.interests.title', { defaultValue: 'Your interests' }),
      content: toElement(Page10()),
    },
    language: {
      title: t('settings.language.title'),
      content: toElement(Page11()),
    },
    'live-presence': {
      title: t('settings.livePresence.title', {
        defaultValue: 'Live presence',
      }),
      content: toElement(Page12()),
    },
    'notifications/subscriptions': {
      title: t('subscription.list.title', {
        defaultValue: 'Activity notifications',
      }),
      content: toElement(Page13()),
    },
    notifications: {
      title: t('settings.notifications.title', {
        defaultValue: 'Notifications',
      }),
      content: toElement(Page14()),
    },
    'privacy/blocked': {
      title: t('settings.privacy.blockedProfiles'),
      content: toElement(Page15()),
    },
    'privacy/hidden-words': {
      title: t('settings.privacy.hiddenWords'),
      content: <Page16 />,
    },
    'privacy/hide-counts': {
      title: t('settings.privacy.hideAllCounts'),
      content: toElement(Page17()),
    },
    'privacy/muted-accounts': {
      title: t('settings.privacy.mutedAccounts.title'),
      content: toElement(MutedAccountsPage()),
    },
    'privacy/muted-lanes': {
      title: t('lanes.muted.title', { defaultValue: 'Muted lanes' }),
      content: <Page18 />,
    },
    'privacy/online-status': {
      title: t('settings.privacy.onlineStatus.title'),
      content: toElement(Page19()),
    },
    'privacy/profile-visibility': {
      title: t('settings.privacy.privateProfile'),
      content: toElement(Page20()),
    },
    'privacy/restricted': {
      title: t('settings.privacy.restrictedProfiles'),
      content: toElement(Page21()),
    },
    'privacy/tags-mentions': {
      title: t('settings.privacy.tagsAndMentions'),
      content: toElement(Page22()),
    },
    privacy: {
      title: t('settings.privacy.title'),
      content: toElement(Page23()),
    },
    'thread-preferences': {
      title: t('settings.threadPreferences.title', {
        defaultValue: 'Thread preferences',
      }),
      content: toElement(Page24()),
    },
  };
  const groups: SettingsNavGroup[] = [
    {
      key: 'personal',
      label: t('settings.title', { defaultValue: 'Settings' }),
      items: [
        {
          key: 'commerce',
          page: 'commerce',
          label: pages.commerce.title,
          icon: RiShoppingBag3Line,
        },
        {
          key: 'account',
          page: 'account',
          label: pages.account.title,
          icon: RiUserLine,
        },
        {
          key: 'plus',
          page: 'plus',
          label: pages.plus.title,
          icon: RiSparklingLine,
        },
        {
          key: 'edit-profile',
          page: 'edit-profile',
          label: pages['edit-profile'].title,
          icon: RiEditLine,
        },
        {
          key: 'privacy',
          page: 'privacy',
          label: pages.privacy.title,
          icon: RiEyeOffLine,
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
          icon: RiEarthLine,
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
          icon: RiListUnordered,
        },
        {
          key: 'feed',
          page: 'feed',
          label: pages.feed.title,
          icon: RiListUnordered,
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
          icon: RiBroadcastLine,
        },
        {
          key: 'interests',
          page: 'interests',
          label: pages.interests.title,
          icon: RiHeartLine,
        },
        {
          key: 'external-media',
          page: 'external-media',
          label: pages['external-media'].title,
          icon: RiPlayLine,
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
        {
          key: 'about',
          page: 'about',
          label: pages.about.title,
          icon: RiInformationLine,
        },
      ],
    },
  ];
  return { pages, groups };
}
