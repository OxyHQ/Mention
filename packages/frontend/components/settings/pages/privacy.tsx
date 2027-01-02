import { GroupedSection, GroupedSectionItem } from '@oxy.so/bloom/grouped-section';
import { SettingsSkeleton } from '@/components/loading/ContentSkeleton';
import { SupervisedFeatureGate } from '@/components/SupervisedFeatureGate';
import type { BloomIcon } from '@/components/settings/RowIcon';
import { useSettingsRouter } from '@/context/MentionSettingsContext';
import { queryClient } from '@/lib/queryClient';
import {
  DEFAULT_RECOMMENDATION_FILTERS,
  getRecommendationFilters,
  saveRecommendationFilters,
  type RecommendationFilters,
} from '@/lib/recommendationFilters';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { useViewerSettingsSection } from '@/hooks/useViewerSettings';
import { notifyFeedRankingChanged } from '@/stores/feedRankingInvalidation';
import { invalidateSafetyFilters } from '@/stores/safetyInvalidation';
import { Button } from '@oxy.so/bloom/button';
import { OxyEarth } from '@oxy.so/bloom/icons/OxyEarth';
import { RiRefreshLine } from '@oxy.so/bloom/icons/RiRefreshLine';
import { RiSparklingLine } from '@oxy.so/bloom/icons/RiSparklingLine';
import { SettingsSection } from '@oxy.so/bloom/settings-modal';
import { Switch } from '@oxy.so/bloom/switch';
import { logger } from '@oxy.so/core/logger';
import { OxyAuthPrompt, useAuth } from '@oxy.so/services/ui/client';
import { settingsStyles } from '@/components/settings/settingsStyles';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

const FILTER_TOGGLES: {
  icon: BloomIcon;
  titleKey: string;
  descKey: string;
  titleDefault: string;
  descDefault: string;
  filterKey: keyof RecommendationFilters;
}[] = [
  {
    icon: OxyEarth,
    titleKey: 'settings.privacy.showFediverse',
    descKey: 'settings.privacy.showFediverseDesc',
    titleDefault: 'Fediverse accounts in suggestions',
    descDefault: 'Show accounts from Mastodon and other fediverse instances',
    filterKey: 'showFederated',
  },
  {
    icon: RiSparklingLine,
    titleKey: 'settings.privacy.showAgents',
    descKey: 'settings.privacy.showAgentsDesc',
    titleDefault: 'AI agents in suggestions',
    descDefault: 'Show AI-powered bot accounts',
    filterKey: 'showAgents',
  },
  {
    icon: RiRefreshLine,
    titleKey: 'settings.privacy.showAutomated',
    descKey: 'settings.privacy.showAutomatedDesc',
    titleDefault: 'Automated accounts in suggestions',
    descDefault: 'Show scheduled and feed-based accounts',
    filterKey: 'showAutomated',
  },
];

function PrivacySettingsScreen() {
  const router = useSettingsRouter();
  const { t } = useTranslation();

  const { isAuthenticated, isAuthResolved, canUsePrivateApi, isPrivateApiPending, user } =
    useAuth();
  const viewerId = user?.id;

  const {
    value: privacySettings,
    isLoading: loading,
    update: updatePrivacy,
  } = useViewerSettingsSection('privacy');
  const [recFilters, setRecFilters] = useState<RecommendationFilters>(
    DEFAULT_RECOMMENDATION_FILTERS,
  );

  useEffect(() => {
    if (!isAuthResolved || isPrivateApiPending || !isAuthenticated || !viewerId) return;
    getRecommendationFilters(viewerId).then(setRecFilters);
  }, [isAuthResolved, isPrivateApiPending, isAuthenticated, viewerId]);

  const updateRecFilter = (key: keyof RecommendationFilters, value: boolean) => {
    const updated = { ...recFilters, [key]: value };
    setRecFilters(updated);
    void saveRecommendationFilters(updated, viewerId);
    // Prime the shared filters query so `useRecommendations` re-derives its
    // `excludeTypes` cache key and refetches every recommendation surface
    // (explore tab, widget, suggestions) reactively — no manual invalidation.
    if (viewerId) {
      queryClient.setQueryData(viewerQueryKeys.recommendationFilters(viewerId), updated);
    }
  };

  const updatePrivacyToggle = async (
    field:
      | 'showSensitiveContent'
      | 'searchEngineIndexing'
      | 'showLikes'
      | 'hideBoostedPosts'
      | 'allowBoostsFromOthers',
    value: boolean,
  ) => {
    try {
      await updatePrivacy({ [field]: value });
      // Sensitive content is excluded by the SERVER's feed/search queries,
      // so a cache filled under the previous answer is now showing (or
      // withholding) exactly what the viewer just decided about. One
      // authority tells both read caches: `stores/safetyInvalidation`.
      if (field === 'showSensitiveContent') invalidateSafetyFilters();
      // Ranked on the server too: feeds read before the change still carry paid weight.
      if (field === 'hideBoostedPosts') notifyFeedRankingChanged(viewerId);
    } catch (error) {
      logger.error('Error updating privacy setting', error, { field });
    }
  };

  const getProfileVisibilityText = () => {
    const visibility = privacySettings.profileVisibility || 'public';
    if (visibility === 'private') return t('settings.privacy.private');
    if (visibility === 'followers_only') return t('settings.privacy.followersOnly');
    return t('settings.privacy.public');
  };

  if (!isAuthResolved || isPrivateApiPending) {
    return (
      <View className="gap-4">
        <SettingsSkeleton />
      </View>
    );
  }

  if (!canUsePrivateApi) {
    return (
      <View className="gap-4">
        <OxyAuthPrompt
          style={settingsStyles.authPrompt}
          label={t('settings.privacy.signInRequired', {
            defaultValue: 'Sign in to manage your privacy settings',
          })}
          description={t('settings.privacy.signInRequiredDesc', {
            defaultValue: 'Control who can see your profile, mention you, and more.',
          })}
        />
      </View>
    );
  }

  if (loading) {
    return (
      <View className="gap-4">
        <SettingsSkeleton />
      </View>
    );
  }

  return (
    <View className="gap-4">
      <View className="gap-4">
        <SettingsSection>
          <GroupedSection>
            <GroupedSectionItem
              wrapControl
              title={t('settings.privacy.privateProfile')}
              description={t('settings.privacy.privateProfileDesc', {
                defaultValue: 'Control who can see your profile',
              })}
              rightElement={
                <>
                  <Button
                    size="sm"
                    appearance="subtle"
                    tone="neutral"
                    onPress={() => router.push('/settings/privacy/profile-visibility')}
                    accessibilityLabel={t('settings.privacy.privateProfile')}
                  >
                    {getProfileVisibilityText()}
                  </Button>
                </>
              }
            />
            <GroupedSectionItem
              wrapControl
              title={t('settings.privacy.searchEngines')}
              description={t('settings.privacy.searchEnginesDesc')}
              rightElement={
                <>
                  <Switch
                    checked={privacySettings.searchEngineIndexing ?? true}
                    onCheckedChange={(value) => updatePrivacyToggle('searchEngineIndexing', value)}
                    accessibilityLabel={t('settings.privacy.searchEngines')}
                  />
                </>
              }
            />
            <GroupedSectionItem
              wrapControl
              title={t('settings.privacy.showLikes')}
              description={t('settings.privacy.showLikesDesc')}
              rightElement={
                <>
                  <Switch
                    checked={privacySettings.showLikes ?? false}
                    onCheckedChange={(value) => updatePrivacyToggle('showLikes', value)}
                    accessibilityLabel={t('settings.privacy.showLikes')}
                  />
                </>
              }
            />
            <GroupedSectionItem
              wrapControl
              title={t('settings.privacy.tagsAndMentions')}
              description={t('settings.privacy.tagsAndMentionsDesc', {
                defaultValue: 'Choose who can tag or mention you',
              })}
              rightElement={
                <>
                  <Button
                    size="sm"
                    appearance="subtle"
                    tone="neutral"
                    onPress={() => router.push('/settings/privacy/tags-mentions')}
                    accessibilityLabel={t('settings.privacy.tagsAndMentions')}
                  >
                    {t('common.open', { defaultValue: 'Open' })}
                  </Button>
                </>
              }
            />
            <GroupedSectionItem
              wrapControl
              title={t('settings.privacy.onlineStatus.title')}
              description={t('settings.privacy.onlineStatusDesc', {
                defaultValue: 'Show when you are active',
              })}
              rightElement={
                <>
                  <Button
                    size="sm"
                    appearance="subtle"
                    tone="neutral"
                    onPress={() => router.push('/settings/privacy/online-status')}
                    accessibilityLabel={t('settings.privacy.onlineStatus.title')}
                  >
                    {t('common.open', { defaultValue: 'Open' })}
                  </Button>
                </>
              }
            />
          </GroupedSection>
        </SettingsSection>

        <SettingsSection>
          <GroupedSection>
            <GroupedSectionItem
              wrapControl
              title={t('stories.create.closeFriendsShort')}
              description={t('settings.privacy.closeFriendsDesc')}
              rightElement={
                <Button
                  size="sm"
                  appearance="subtle"
                  tone="neutral"
                  onPress={() => router.push('/settings/privacy/close-friends')}
                  accessibilityLabel={t('stories.create.closeFriendsShort')}
                >
                  {t('common.open')}
                </Button>
              }
            />
            <GroupedSectionItem
              wrapControl
              title={t('settings.privacy.restrictedProfiles')}
              description={t('settings.privacy.restrictedProfilesDesc', {
                defaultValue: 'Limit interactions from specific people',
              })}
              rightElement={
                <>
                  <Button
                    size="sm"
                    appearance="subtle"
                    tone="neutral"
                    onPress={() => router.push('/settings/privacy/restricted')}
                    accessibilityLabel={t('settings.privacy.restrictedProfiles')}
                  >
                    {t('common.open', { defaultValue: 'Open' })}
                  </Button>
                </>
              }
            />
            <GroupedSectionItem
              wrapControl
              title={t('settings.privacy.mutedAccounts.title')}
              description={t('settings.privacy.mutedAccounts.entry')}
              rightElement={
                <>
                  <Button
                    size="sm"
                    appearance="subtle"
                    tone="neutral"
                    onPress={() => router.push('/settings/privacy/muted-accounts')}
                    accessibilityLabel={t('settings.privacy.mutedAccounts.title')}
                  >
                    {t('common.open', { defaultValue: 'Open' })}
                  </Button>
                </>
              }
            />
            <GroupedSectionItem
              wrapControl
              title={t('settings.privacy.blockedProfiles')}
              description={t('settings.privacy.blockedProfilesDesc', {
                defaultValue: 'People you have blocked',
              })}
              rightElement={
                <>
                  <Button
                    size="sm"
                    appearance="subtle"
                    tone="neutral"
                    onPress={() => router.push('/settings/privacy/blocked')}
                    accessibilityLabel={t('settings.privacy.blockedProfiles')}
                  >
                    {t('common.open', { defaultValue: 'Open' })}
                  </Button>
                </>
              }
            />
          </GroupedSection>
        </SettingsSection>

        <SettingsSection>
          <GroupedSection>
            <GroupedSectionItem
              wrapControl
              title={t('settings.privacy.hiddenWords')}
              description={t('settings.privacy.hiddenWordsDesc', {
                defaultValue: 'Filter posts containing specific words',
              })}
              rightElement={
                <>
                  <Button
                    size="sm"
                    appearance="subtle"
                    tone="neutral"
                    onPress={() => router.push('/settings/privacy/hidden-words')}
                    accessibilityLabel={t('settings.privacy.hiddenWords')}
                  >
                    {t('common.open', { defaultValue: 'Open' })}
                  </Button>
                </>
              }
            />
            {/* Beside muted words because a reader looking for "stop
                        showing me this" looks in one place — but a separate
                        screen, because the two are different rules: a muted word
                        is a safety filter that reaches search and notifications,
                        a muted lane is a timeline preference that reaches feeds
                        only. */}
            <GroupedSectionItem
              wrapControl
              title={t('lanes.muted.title', { defaultValue: 'Muted lanes' })}
              description={t('lanes.muted.settingsDesc', {
                defaultValue: 'Hide one track of an account you follow',
              })}
              rightElement={
                <>
                  <Button
                    size="sm"
                    appearance="subtle"
                    tone="neutral"
                    onPress={() => router.push('/settings/privacy/muted-lanes')}
                    accessibilityLabel={t('lanes.muted.title', {
                      defaultValue: 'Muted lanes',
                    })}
                  >
                    {t('common.open', { defaultValue: 'Open' })}
                  </Button>
                </>
              }
            />
            <GroupedSectionItem
              wrapControl
              title={t('settings.privacy.watchHistory')}
              description={t('settings.privacy.watchHistoryDesc')}
              rightElement={
                <Button
                  size="sm"
                  appearance="subtle"
                  tone="neutral"
                  onPress={() => router.push('/settings/privacy/watch-history')}
                  accessibilityLabel={t('settings.privacy.watchHistory')}
                >
                  {t('common.open', { defaultValue: 'Open' })}
                </Button>
              }
            />
            <GroupedSectionItem
              wrapControl
              title={t('settings.privacy.hideLikeShareCounts')}
              description={t('settings.privacy.hideLikeShareCountsDesc', {
                defaultValue: 'Hide engagement counts on posts',
              })}
              rightElement={
                <>
                  <Button
                    size="sm"
                    appearance="subtle"
                    tone="neutral"
                    onPress={() => router.push('/settings/privacy/hide-counts')}
                    accessibilityLabel={t('settings.privacy.hideLikeShareCounts')}
                  >
                    {t('common.open', { defaultValue: 'Open' })}
                  </Button>
                </>
              }
            />
          </GroupedSection>
        </SettingsSection>

        <SettingsSection label={t('settings.privacy.content')}>
          <GroupedSection>
            <GroupedSectionItem
              wrapControl
              title={t('settings.privacy.showSensitiveContent')}
              description={t('settings.privacy.showSensitiveContentDesc', {
                defaultValue:
                  "Sensitive and NSFW posts never appear in your feeds. They remain visible on the author's profile.",
              })}
              rightElement={
                <>
                  {
                    <Switch
                      checked={privacySettings.showSensitiveContent ?? false}
                      onCheckedChange={(value) =>
                        updatePrivacyToggle('showSensitiveContent', value)
                      }
                    />
                  }
                </>
              }
            />
            <GroupedSectionItem
              wrapControl
              title={t('settings.privacy.hideBoostedPosts')}
              description={t('settings.privacy.hideBoostedPostsDesc')}
              rightElement={
                <Switch
                  checked={privacySettings.hideBoostedPosts ?? false}
                  onCheckedChange={(value) => updatePrivacyToggle('hideBoostedPosts', value)}
                  accessibilityLabel={t('settings.privacy.hideBoostedPosts')}
                />
              }
            />
            <GroupedSectionItem
              wrapControl
              title={t('settings.privacy.allowBoostsFromOthers')}
              rightElement={
                <Switch
                  checked={privacySettings.allowBoostsFromOthers ?? true}
                  onCheckedChange={(value) => updatePrivacyToggle('allowBoostsFromOthers', value)}
                  accessibilityLabel={t('settings.privacy.allowBoostsFromOthers')}
                />
              }
            />
          </GroupedSection>
        </SettingsSection>

        <SettingsSection>
          <GroupedSection>
            {FILTER_TOGGLES.map(
              ({ icon, titleKey, descKey, titleDefault, descDefault, filterKey }) => (
                <GroupedSectionItem
                  wrapControl
                  title={t(titleKey, { defaultValue: titleDefault })}
                  description={t(descKey, { defaultValue: descDefault })}
                  key={filterKey}
                  rightElement={
                    <>
                      {
                        <Switch
                          checked={recFilters[filterKey]}
                          onCheckedChange={(v) => updateRecFilter(filterKey, v)}
                        />
                      }
                    </>
                  }
                />
              ),
            )}
          </GroupedSection>
        </SettingsSection>
      </View>
    </View>
  );
}

export default function AvailablePrivacySettingsScreen() {
  return (
    <SupervisedFeatureGate>
      <PrivacySettingsScreen />
    </SupervisedFeatureGate>
  );
}
