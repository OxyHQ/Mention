import { Button } from '@oxy.so/bloom/button';
import { OxyClose } from '@oxy.so/bloom/icons/OxyClose';
import { OxyDraft } from '@oxy.so/bloom/icons/OxyDraft';
import { RiDeleteBinLine } from '@oxy.so/bloom/icons/RiDeleteBinLine';
import { RiSettings3Line } from '@oxy.so/bloom/icons/RiSettings3Line';
import { HeaderActions, PageHeader } from '@oxy.so/bloom/page-header';
import { Text } from '@oxy.so/bloom/typography';
import { useTranslation } from 'react-i18next';
import type { ComposePresentation } from './useComposeExit';

interface ComposeHeaderProps {
  presentation: ComposePresentation;
  title: string;
  onDismiss: () => void;
  modeOptionsVisible: boolean;
  onToggleModeOptions: () => void;
  draftsDisabled: boolean;
  onOpenDrafts: () => void;
  onClear: () => void;
}

/** The composer owns the safe inset. Bloom measures the actual controls and
 * moves trailing commands into More when their row would crowd the title. */
export function ComposeHeader({
  presentation,
  title,
  onDismiss,
  modeOptionsVisible,
  onToggleModeOptions,
  draftsDisabled,
  onOpenDrafts,
  onClear,
}: ComposeHeaderProps) {
  const { t } = useTranslation();
  const tab = presentation === 'tab';
  const close = t('compose.close.a11y', { defaultValue: 'Close composer' });
  return (
    <PageHeader
      testID="compose-header"
      title={
        <Text
          role="heading"
          aria-level={1}
          variant="headline-medium"
          numberOfLines={2}
          style={{ textAlign: 'center', maxWidth: '100%' }}
          testID="compose-header-title"
        >
          {title}
        </Text>
      }
      titleAlign="center"
      titleReveal="always"
      presentation="bar"
      border="none"
      safeArea={false}
      sticky={false}
      onBack={tab ? null : onDismiss}
      backLabel={close}
      leading={
        tab ? (
          <Button
            appearance="outline"
            tone="neutral"
            iconOnly
            leadingIcon={OxyClose}
            onPress={onDismiss}
            accessibilityLabel={close}
            testID="compose-close"
          />
        ) : null
      }
      actions={
        <HeaderActions
          testID="compose-header-actions"
          actions={[
            {
              id: 'mode',
              icon: RiSettings3Line,
              labelVisibility: 'hidden',
              label: modeOptionsVisible
                ? t('compose.hideModeOptions.a11y', { defaultValue: 'Hide posting mode options' })
                : t('compose.showModeOptions.a11y', { defaultValue: 'Show posting mode options' }),
              selected: modeOptionsVisible,
              onPress: onToggleModeOptions,
            },
            {
              id: 'drafts',
              icon: OxyDraft,
              labelVisibility: 'hidden',
              label: t('compose.openDrafts.a11y', {
                defaultValue: 'Open drafts and scheduled posts',
              }),
              disabled: draftsDisabled,
              onPress: onOpenDrafts,
            },
            {
              id: 'clear',
              group: 'clear',
              icon: RiDeleteBinLine,
              labelVisibility: 'hidden',
              label: t('compose.clearAll.a11y', { defaultValue: 'Clear all content' }),
              onPress: onClear,
            },
          ]}
        />
      }
    />
  );
}
