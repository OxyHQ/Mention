import { useContext } from 'react';
import { useRouter } from '@/lib/navigation/router';
import { CompactTabsContext } from '@/components/shell/CompactTabsContext';
import { useTranslation } from 'react-i18next';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { MentionAssistant } from './MentionAssistant';
import { useAppShell } from '@oxy.so/bloom/app-shell/hooks';
import { Button } from '@oxy.so/bloom/button';
import { OxyClose } from '@oxy.so/bloom/icons/OxyClose';
import { OxyMenu } from '@oxy.so/bloom/icons/OxyMenu';

import { RiSearchLine } from '@oxy.so/bloom/icons/RiSearchLine';
import { OxyLike } from '@oxy.so/bloom/icons/OxyLike';
import type { SharedValue } from 'react-native-reanimated';
import { useTheme } from '@oxy.so/bloom/theme';
import { MentionLoadingMark } from './MentionLoadingMark';
import { HomeMarkButton, type HomeMarkActions } from './HomeMarkButton';

export function MentionHomeHeader({
  refreshing,
  progress,
  ...markActions
}: HomeMarkActions & {
  refreshing: boolean;
  progress: SharedValue<number>;
}) {
  const { colors, mode } = useTheme();
  const router = useRouter();
  const shell = useAppShell();
  const { t } = useTranslation();
  // Compact tabs already offer Activity, including in short guest windows.
  const compactTabs = useContext(CompactTabsContext);
  const showActivity = !shell.drawerAvailable || !compactTabs;
  return (
    <PageHeader
      testID="mention-home-header"
      title={
        <HomeMarkButton {...markActions}>
          <MentionLoadingMark
            size={28}
            color={mode === 'dark' ? colors.tertiary : colors.text}
            accentColor={mode === 'dark' ? colors.primary : colors.tertiary}
            refreshing={refreshing}
            progress={progress}
          />
        </HomeMarkButton>
      }
      titleAlign="center"
      titleReveal="always"
      presentation="floating"
      leading={
        <>
          {shell.drawerAvailable && (
            <Button
              appearance="outline"
              tone="neutral"
              iconOnly
              size="md"
              leadingIcon={shell.drawerOpen ? OxyClose : OxyMenu}
              accessibilityLabel={t('navigation.menu')}
              aria-expanded={shell.drawerOpen}
              onPress={shell.toggleDrawer}
              testID="sidebar-menu-button"
            />
          )}
          <Button.Group accessibilityLabel={t('common.search')}>
            <Button
              iconOnly
              leadingIcon={RiSearchLine}
              accessibilityLabel={t('common.search')}
              onPress={() => router.push('/search')}
            />
          </Button.Group>
        </>
      }
      actions={
        <MentionAssistant
          activityAction={
            showActivity
              ? {
                  id: 'activity',
                  icon: OxyLike,
                  label: t('notifications.title'),
                  labelVisibility: 'hidden',
                  onPress: () => router.push('/activity'),
                }
              : undefined
          }
        />
      }
    />
  );
}
