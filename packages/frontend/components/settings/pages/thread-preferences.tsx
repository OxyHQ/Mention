import { GroupedSection, GroupedSectionItem } from '@oxy.so/bloom/grouped-section';
import { ThreadSortGroup } from '@/components/settings/ThreadSortGroup';
import { useThreadPreferencesStore } from '@/hooks/useThreadPreferences';
import { SettingsSection } from '@oxy.so/bloom/settings-modal';
import { Switch } from '@oxy.so/bloom/switch';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

export default function ThreadPreferencesScreen() {
  const { t } = useTranslation();

  const { treeView, setTreeView } = useThreadPreferencesStore();

  return (
    <View className="gap-4">
      <View className="gap-4">
        <ThreadSortGroup
          title={t('settings.threadPreferences.sortReplies', {
            defaultValue: 'Sort replies',
          })}
        />

        <SettingsSection
          label={t('settings.threadPreferences.display', {
            defaultValue: 'Display',
          })}
        >
          <GroupedSection>
            <GroupedSectionItem
              wrapControl
              title={t('settings.threadPreferences.treeView', {
                defaultValue: 'Threaded tree view',
              })}
              description={t('settings.threadPreferences.treeViewDesc', {
                defaultValue: 'Show replies in a threaded tree structure',
              })}
              rightElement={
                <>
                  {
                    <Switch
                      checked={treeView}
                      onCheckedChange={setTreeView}
                      accessibilityLabel={t('settings.threadPreferences.treeView', {
                        defaultValue: 'Threaded tree view',
                      })}
                    />
                  }
                </>
              }
            />
          </GroupedSection>
        </SettingsSection>
      </View>
    </View>
  );
}
