import { Button } from '@oxy.so/bloom/button';
import { SettingsGeneralPage } from '@oxy.so/bloom/settings-modal';
import { SettingsSelect } from '@oxy.so/bloom/settings-modal/select';
import { toast } from '@oxy.so/bloom/toast';
import { OxyAuthPrompt, useAuth, useOxy } from '@oxy.so/services/ui/client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import { SettingsSkeleton } from '@/components/loading/ContentSkeleton';
import { settingsStyles } from '@/components/settings/settingsStyles';
import { usePublicationContinuation } from '@/hooks/usePublicationContinuation';
import { readMentionPlusAccess } from '@/lib/mentionPlusAccess';
import {
  effectiveUploadQuality,
  readUploadQuality,
  saveUploadQuality,
  type UploadQuality,
} from '@/lib/uploadQuality';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';

export default function UploadQualityPage() {
  const { t } = useTranslation();
  const { canUsePrivateApi, isPrivateApiPending, user } = useAuth();
  const { activeSessionId } = useOxy();
  if (isPrivateApiPending) return <SettingsSkeleton />;
  if (!canUsePrivateApi || !user?.id || !activeSessionId) {
    return (
      <OxyAuthPrompt
        style={settingsStyles.authPrompt}
        label={t('settings.uploadQuality.signInRequired')}
        description={t('settings.uploadQuality.description')}
      />
    );
  }
  return (
    <PhotoQuality
      key={`${user.id}:${activeSessionId}`}
      viewer={user.id}
      session={activeSessionId}
    />
  );
}

function PhotoQuality({ viewer, session }: { viewer: string; session: string }) {
  const { t } = useTranslation();
  const { oxyServices } = useAuth();
  const client = useQueryClient();
  const { capture } = usePublicationContinuation();
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const queryKey = viewerQueryKeys.uploadQuality(viewer, session);
  const preference = useQuery({
    queryKey,
    queryFn: async () => {
      const current = capture();
      if (!current) throw new Error('Upload preferences require an active account');
      const [choice, hasAccess] = await Promise.all([
        readUploadQuality(),
        readMentionPlusAccess(oxyServices, viewer),
      ]);
      if (!current()) throw new Error('Upload preferences belong to another session');
      return { choice, hasAccess };
    },
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  if (preference.isPending) return <SettingsSkeleton />;
  if (preference.isError) {
    return (
      <SettingsGeneralPage
        sections={[
          {
            key: 'error',
            rows: [
              {
                key: 'retry',
                label: t('settings.account.loadFailed'),
                control: (
                  <Button
                    appearance="subtle"
                    tone="neutral"
                    onPress={() => void preference.refetch()}
                  >
                    {t('common.retry')}
                  </Button>
                ),
              },
            ],
          },
        ]}
      />
    );
  }

  const { choice, hasAccess } = preference.data;
  const value = effectiveUploadQuality(choice, hasAccess);
  const label = t('settings.uploadQuality.title');
  type Option = UploadQuality | 'unchosen';
  const items: { value: Option; label: string }[] = [
    { value: 'standard', label: t('settings.uploadQuality.standard') },
    { value: 'hd', label: t('settings.uploadQuality.hd') },
  ];
  if (!value) items.unshift({ value: 'unchosen', label: t('settings.uploadQuality.choose') });
  if (hasAccess) items.push({ value: 'original', label: t('settings.uploadQuality.original') });

  async function select(next: Option) {
    if (
      saving.current ||
      next === 'unchosen' ||
      next === value ||
      !items.some((item) => item.value === next)
    )
      return;
    const current = capture();
    if (!current) return;
    saving.current = true;
    setBusy(true);
    try {
      const saved = await saveUploadQuality(next);
      if (current()) client.setQueryData(queryKey, { choice: saved, hasAccess });
    } catch {
      if (current()) toast.error(t('settings.saveFailed'));
    } finally {
      saving.current = false;
      if (current()) setBusy(false);
    }
  }

  return (
    <SettingsGeneralPage
      sections={[
        {
          key: 'upload-quality',
          description: t('settings.uploadQuality.description'),
          rows: [
            {
              key: 'photos',
              label,
              control: (
                <SettingsSelect<Option>
                  testID="upload-quality"
                  label={label}
                  value={value ?? 'unchosen'}
                  onChange={select}
                  items={items}
                  disabled={busy || preference.isFetching}
                />
              ),
            },
          ],
        },
      ]}
    />
  );
}
