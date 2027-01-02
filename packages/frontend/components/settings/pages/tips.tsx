import { useEffect, useRef } from 'react';
import { Platform, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import * as WebBrowser from 'expo-web-browser';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Admonition } from '@oxy.so/bloom/admonition';
import { Button } from '@oxy.so/bloom/button';
import { GroupedSection, GroupedSectionItem } from '@oxy.so/bloom/grouped-section';
import { SettingsSection } from '@oxy.so/bloom/settings-modal';
import { Switch } from '@oxy.so/bloom/switch';
import { toast } from '@oxy.so/bloom/toast';
import { createLogger } from '@oxy.so/core/logger';
import { OxyAuthPrompt, useAuth } from '@oxy.so/services/ui/client';
import { formatFairBaseUnits, type TipSettings } from '@mention/shared-types/tips';
import { SettingsSkeleton } from '@/components/loading/ContentSkeleton';
import { settingsStyles } from '@/components/settings/settingsStyles';
import { tipErrorKey } from '@/components/Tips/tipErrors';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { tipService } from '@/services/tipService';

const logger = createLogger('TipSettings');

/** Peable's own page: the same tab on the web (it returns here), an in-app browser on a phone. */
async function openPeablePage(url: string): Promise<void> {
  if (Platform.OS === 'web') {
    window.location.assign(url);
    return;
  }
  await WebBrowser.openBrowserAsync(url);
}

/**
 * Settings → Tips: link your own Peable wallet to receive FairCoin tips, switch them on or off, and see what
 * you received. The link is Peable's page, where you confirm signed in as yourself; Mention holds no key and
 * no balance, and a tip goes straight from the sender's wallet to yours.
 */
export default function TipSettingsPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { user, canUsePrivateApi, isPrivateApiPending } = useAuth();
  const viewerId = user?.id;
  const queryKey = viewerQueryKeys.tipSettings(viewerId);

  const settings = useQuery({
    queryKey,
    queryFn: () => tipService.settings(),
    enabled: canUsePrivateApi && Boolean(viewerId),
  });
  const remember = (next: TipSettings) => queryClient.setQueryData(queryKey, next);
  const fail = (error: unknown) => {
    logger.warn('A tip setting failed', { error });
    toast(t(tipErrorKey(error)), { type: 'error' });
  };

  const sync = useMutation({
    mutationFn: () => tipService.sync(),
    onSuccess: remember,
    onError: fail,
  });
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => tipService.setEnabled(enabled),
    onSuccess: remember,
    onError: fail,
  });
  const link = useMutation({
    mutationFn: async () => {
      const { url } = await tipService.link();
      await openPeablePage(url);
    },
    // Back from Peable (a phone's in-app browser resolves when it closes): read what the creator confirmed.
    onSuccess: () => sync.mutate(),
    onError: fail,
  });

  // A creator coming back from Peable's page lands here still pending: read Peable once, rather than make them ask.
  const syncedOnEntry = useRef(false);
  const status = settings.data?.status;
  useEffect(() => {
    if (status === 'pending' && !syncedOnEntry.current) {
      syncedOnEntry.current = true;
      sync.mutate();
    }
  }, [status, sync]);

  const working = link.isPending || sync.isPending || toggle.isPending;

  if (isPrivateApiPending || (canUsePrivateApi && settings.isLoading)) {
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
          label={t('tips.settings.signInRequired')}
          description={t('tips.settings.signInRequiredDesc')}
        />
      </View>
    );
  }

  const data = settings.data;
  if (!data) {
    return (
      <View className="gap-4">
        <Admonition type="error">{t('tips.errors.generic')}</Admonition>
        <Button appearance="outline" tone="neutral" onPress={() => void settings.refetch()}>
          {t('common.retry')}
        </Button>
      </View>
    );
  }

  const statusLabel = t(`tips.settings.status.${data.status}`);
  const person = (tip: TipSettings['received']['recent'][number]) =>
    tip.tipper?.displayName ||
    (tip.tipper?.username ? `@${tip.tipper.username}` : t('notification.someone'));

  return (
    <View className="gap-4">
      <SettingsSection label={t('tips.settings.walletSection')}>
        <GroupedSection>
          <GroupedSectionItem
            wrapControl
            title={t('tips.settings.walletTitle')}
            description={t(`tips.settings.walletDescription.${data.status}`)}
            rightElement={
              data.status === 'active' ? null : (
                <Button
                  size="sm"
                  disabled={working}
                  loading={link.isPending}
                  onPress={() => link.mutate()}
                >
                  {data.status === 'pending'
                    ? t('tips.settings.continueLinking')
                    : t('tips.settings.link')}
                </Button>
              )
            }
          />
          <GroupedSectionItem
            wrapControl
            title={t('tips.settings.statusTitle')}
            description={statusLabel}
            rightElement={
              <Button
                size="sm"
                appearance="subtle"
                tone="neutral"
                disabled={working}
                loading={sync.isPending}
                onPress={() => sync.mutate()}
              >
                {t('tips.settings.refresh')}
              </Button>
            }
          />
          {data.status === 'active' ? (
            <GroupedSectionItem
              wrapControl
              title={t('tips.settings.receive')}
              description={t('tips.settings.receiveDescription')}
              rightElement={
                <Switch
                  checked={data.enabled}
                  disabled={working}
                  onCheckedChange={(enabled) => toggle.mutate(enabled)}
                  accessibilityLabel={t('tips.settings.receive')}
                />
              }
            />
          ) : null}
        </GroupedSection>
      </SettingsSection>

      <Admonition type="info">{t('tips.settings.direct')}</Admonition>
      <Admonition type="warning">{t('tips.settings.risk')}</Admonition>

      {data.status === 'active' ? (
        <SettingsSection label={t('tips.settings.receivedSection')}>
          <GroupedSection>
            <GroupedSectionItem
              title={t('tips.settings.receivedTotal', {
                amount: formatFairBaseUnits(data.received.fairBaseUnits),
              })}
              description={t('tips.settings.receivedCount', { count: data.received.count })}
            />
            {data.received.recent.length === 0 ? (
              <GroupedSectionItem title={t('tips.settings.receivedEmpty')} />
            ) : (
              data.received.recent.map((tip) => (
                <GroupedSectionItem
                  key={tip.id}
                  title={t('tips.settings.receivedRow', {
                    amount: formatFairBaseUnits(tip.amountFairBaseUnits),
                  })}
                  description={t('tips.settings.receivedFrom', {
                    name: person(tip),
                    date: new Date(tip.settledAt).toLocaleDateString(),
                  })}
                />
              ))
            )}
          </GroupedSection>
        </SettingsSection>
      ) : null}
    </View>
  );
}
