import { GroupedSection } from '@oxy.so/bloom/grouped-section';
import { SettingsSkeleton } from '@/components/loading/ContentSkeleton';
import { TopicPicker } from '@/components/interests/LazyTopicPicker';
import { Search } from '@oxy.so/bloom/search';
import { SettingsSection } from '@oxy.so/bloom/settings-modal';
import { OxyAuthPrompt, useAuth } from '@oxy.so/services/ui/client';
import { settingsStyles } from '@/components/settings/settingsStyles';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

/**
 * Search the same catalogue as Welcome. Oxy owns each topic follow.
 * Mention also records the accepted choice for its own feed ranking.
 * Friends and family is a local ranking preference with no public target.
 */
export default function InterestsSettingsScreen() {
  const { t } = useTranslation();

  const { canUsePrivateApi, isPrivateApiPending } = useAuth();

  const [query, setQuery] = useState('');

  if (isPrivateApiPending) {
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
          label={t('settings.interests.signInRequired', {
            defaultValue: 'Sign in to choose your interests',
          })}
          description={t('settings.interests.signInRequiredDesc', {
            defaultValue: 'Pick topics so we can tailor your feed.',
          })}
        />
      </View>
    );
  }

  return (
    <View className="gap-4">
      <View className="gap-4">
        <View className="pb-2">
          <Search
            value={query}
            onValueChange={setQuery}
            autoCapitalize="none"
            autoCorrect={false}
            placeholder={t('settings.interests.searchPlaceholder', {
              defaultValue: 'Search topics',
            })}
            accessibilityLabel={t('settings.interests.searchLabel', {
              defaultValue: 'Search topics',
            })}
            label={t('settings.interests.searchLabel', {
              defaultValue: 'Search topics',
            })}
            onClearText={() => setQuery('')}
          />
        </View>

        <SettingsSection
          label={t('settings.interests.title', {
            defaultValue: 'Your interests',
          })}
          description={t('settings.interests.description', {
            defaultValue: 'Topics you follow shape your feed, and come with you to every Oxy app.',
          })}
        >
          <GroupedSection>
            <TopicPicker query={query} />
          </GroupedSection>
        </SettingsSection>
      </View>
    </View>
  );
}
