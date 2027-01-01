import { useContext } from 'react';
import { useRouter } from '@/lib/navigation/router';
import { CompactTabsContext } from '@/components/shell/CompactTabsContext';
import { useTranslation } from 'react-i18next';
import { useAskGemie } from '@gemies/sdk/ask/lean';
import { GemieAvatarIcon } from '@gemies/sdk/avatar';
import { HeaderActions, PageHeader } from '@oxy.so/bloom/page-header';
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
  // A sheet, not a page. Signed out, the press opens the Oxy sign-in dialog
  // (`MentionAskProvider`).
  const { ask } = useAskGemie();
  const askLabel = t('header.askAlia');
  // Short guest windows also show tabs. Wide layouts never draw the compact bar.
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
        <HeaderActions
          testID="mention-home"
          accessibilityLabel={t('common.actions', { defaultValue: 'Page actions' })}
          actions={[
            { id: 'ask', icon: GemieAvatarIcon, label: askLabel, onPress: () => ask() },
            {
              id: 'activity',
              visible: showActivity,
              icon: OxyLike,
              label: t('notifications.title'),
              labelVisibility: 'hidden',
              onPress: () => router.push('/activity'),
            },
          ]}
        />
      }
    />
  );
}
