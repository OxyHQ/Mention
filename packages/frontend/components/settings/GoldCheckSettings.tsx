import { useQueryClient } from '@tanstack/react-query';
import { SettingsGeneralPage, type SettingsPageSection } from '@oxy.so/bloom/settings-modal';
import { Switch } from '@oxy.so/bloom/switch';
import { toast } from '@oxy.so/bloom/toast';
import { useAuth } from '@oxy.so/services/ui/client';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMentionPlusAccess } from '@/hooks/useMentionPlusAccess';
import { useReputationCheck } from '@/hooks/useReputationCheck';
import { useViewerSettingsSection } from '@/hooks/useViewerSettings';
import { publicQueryKeys } from '@/lib/viewerQueryKeys';
import { trustScoreOf } from '@/utils/trustScore';

export function useGoldCheckSettingsSection(): SettingsPageSection[] {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { hasAccess } = useMentionPlusAccess();
  const { value, update, isLoading } = useViewerSettingsSection('appearance');
  const client = useQueryClient();
  const [saving, setSaving] = useState(false);
  const accountId = trustScoreOf(user) === 100 ? user?.id : undefined;
  const { data, isError } = useReputationCheck(accountId);
  if (!accountId || !data?.enabled || isError || !hasAccess) return [];

  const label = t('settings.appearance.goldReputationCheck.title');
  const setGold = async (goldReputationCheck: boolean) => {
    setSaving(true);
    try {
      await update({ goldReputationCheck });
      await client.invalidateQueries({ queryKey: publicQueryKeys.reputationCheck(accountId) });
    } catch {
      toast.error(t('settings.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  return [
    {
      key: 'reputation-check',
      rows: [
        {
          key: 'gold',
          label,
          description: t('settings.appearance.goldReputationCheck.description'),
          control: (
            <Switch
              accessibilityLabel={label}
              checked={value.goldReputationCheck ?? true}
              disabled={isLoading || saving}
              onCheckedChange={(checked) => void setGold(checked)}
            />
          ),
        },
      ],
    },
  ];
}

export function GoldCheckSettings() {
  const sections = useGoldCheckSettingsSection();
  return sections.length ? <SettingsGeneralPage sections={sections} /> : null;
}
