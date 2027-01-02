import { useTranslation } from 'react-i18next';
import type { SettingsPageSection } from '@oxy.so/bloom/settings-modal';
import { Switch } from '@oxy.so/bloom/switch';
import { toast } from '@oxy.so/bloom/toast';
import { useAuth, useOxy } from '@oxy.so/services/ui/client';
import { useEthosCheck } from '@/hooks/useEthosCheck';
import { useMentionPlusAccess } from '@/hooks/useMentionPlusAccess';
import { usePublicationContinuation } from '@/hooks/usePublicationContinuation';
import { useAppearanceStore, type UserAppearance } from '@/stores/appearanceStore';
import { trustScoreOf } from '@/utils/trustScore';

/** The public badge is the *result* of applying the preference. Its gold
 * flag must not gate the switch or an opted-out owner could never opt in. */
export function useGoldEthosCheck(settings: UserAppearance | null): SettingsPageSection | null {
  const { t } = useTranslation();
  const auth = useAuth();
  const { user, canUsePrivateApi } = auth;
  const { activeSessionId } = useOxy();
  const viewer = user?.id;
  const candidate =
    !!viewer &&
    !!activeSessionId &&
    canUsePrivateApi &&
    settings?.oxyUserId === viewer &&
    trustScoreOf(user) === 100;
  const badge = useEthosCheck(viewer ?? '', candidate);
  const enabled = candidate && !badge.isError && badge.data?.enabled === true;
  const { hasAccess } = useMentionPlusAccess(auth, enabled);
  if (!viewer || !enabled || !hasAccess) return null;

  const label = t('settings.appearance.goldEthosCheck.title');
  return {
    key: 'ethos',
    rows: [
      {
        key: 'goldEthosCheck',
        label,
        description: t('settings.appearance.goldEthosCheck.description'),
        control: (
          <GoldSwitch
            key={activeSessionId}
            viewer={viewer}
            label={label}
            checked={settings?.appearance?.goldEthosCheck ?? true}
          />
        ),
      },
    ],
  };
}

function GoldSwitch({
  viewer,
  label,
  checked,
}: {
  viewer: string;
  label: string;
  checked: boolean;
}) {
  const { t } = useTranslation();
  const { capture } = usePublicationContinuation();
  const loading = useAppearanceStore((state) => state.loading);

  async function change(next: boolean) {
    const current = capture();
    // The store takes its optimistic snapshot and marks itself busy before
    // the PUT, so even a second tap in the same frame cannot race the save.
    const state = useAppearanceStore.getState();
    if (
      !current ||
      state.loading ||
      state.mySettings?.oxyUserId !== viewer ||
      (state.mySettings.appearance?.goldEthosCheck ?? true) === next
    )
      return;
    const saved = await state.updateMySettings({ appearance: { goldEthosCheck: next } });
    if (!saved && current()) toast.error(t('settings.saveFailed'));
  }

  return (
    <Switch
      checked={checked}
      onCheckedChange={change}
      disabled={loading}
      accessibilityLabel={label}
    />
  );
}
