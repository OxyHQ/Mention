import { View } from 'react-native';
import { useTranslation } from 'react-i18next';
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

/**
 * Settings → Tips: one switch, on for everyone until they turn it off, and what you received. There is nothing to
 * link: a tip goes straight from the sender's wallet to your own Peable wallet, which is your Oxy ID, found from
 * your Oxy account. Only an account that signs in by email has no wallet yet; only its owner can create one, so
 * only its owner is asked to, here.
 */
export default function TipSettingsPage() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { user, canUsePrivateApi, isPrivateApiPending, showBottomSheet } = useAuth();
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

  const toggle = useMutation({
    mutationFn: (accept: boolean) => tipService.setAcceptTips(accept),
    onSuccess: remember,
    onError: fail,
  });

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

  const person = (tip: TipSettings['received']['recent'][number]) =>
    tip.tipper?.displayName ||
    (tip.tipper?.username ? `@${tip.tipper.username}` : t('notification.someone'));
  const walletMissing = data.wallet === 'missing';

  return (
    <View className="gap-4">
      <SettingsSection label={t('tips.settings.section')}>
        <GroupedSection>
          <GroupedSectionItem
            wrapControl
            title={t('tips.settings.accept')}
            description={t('tips.settings.acceptDescription')}
            rightElement={
              <Switch
                checked={data.acceptTips}
                disabled={toggle.isPending}
                onCheckedChange={(accept) => toggle.mutate(accept)}
                accessibilityLabel={t('tips.settings.accept')}
              />
            }
          />
          <GroupedSectionItem
            wrapControl
            title={t('tips.settings.walletTitle')}
            description={t(`tips.settings.wallet.${data.wallet}`)}
            rightElement={
              walletMissing ? (
                <Button size="sm" onPress={() => showBottomSheet?.({ screen: 'LinkCommons' })}>
                  {t('tips.settings.createWallet')}
                </Button>
              ) : null
            }
          />
        </GroupedSection>
      </SettingsSection>

      {walletMissing ? (
        <>
          <Admonition type="warning">{t('tips.settings.createWalletWhat')}</Admonition>
          <Button
            appearance="outline"
            tone="neutral"
            loading={settings.isFetching}
            onPress={() => void settings.refetch()}
          >
            {t('tips.settings.refresh')}
          </Button>
        </>
      ) : null}

      <Admonition type="info">{t('tips.settings.direct')}</Admonition>
      <Admonition type="warning">{t('tips.settings.risk')}</Admonition>

      {data.wallet === 'ready' ? (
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
