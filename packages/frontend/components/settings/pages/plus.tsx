import { SettingsSkeleton } from '@/components/loading/ContentSkeleton';
import { loadPlusCheckoutRuntime } from '@/lib/payments/loadPlusCheckoutRuntime';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { Button } from '@oxy.so/bloom/button';
import { GroupedSection, GroupedSectionItem } from '@oxy.so/bloom/grouped-section';
import { Text } from '@oxy.so/bloom/typography';
import type { ProductSubscriptionSummary } from '@oxy.so/contracts';
import { authenticatedApiCall } from '@oxy.so/core';
import { useAuth, useOxy } from '@oxy.so/services/ui/client';
import { useQuery } from '@tanstack/react-query';
import { useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

const mentionOfferIds = new Set(['mention_plus_monthly', 'mention_plus_annual']);

export default function PlusSettingsPage() {
  const { user, canUsePrivateApi, isPrivateApiPending } = useAuth();
  const { activeSessionId } = useOxy();
  const { t } = useTranslation();
  if (isPrivateApiPending) return <SettingsSkeleton />;
  if (!canUsePrivateApi || !user?.id || !activeSessionId)
    return <Text>{t('plus.payment.signInRequired')}</Text>;
  return (
    <Subscriptions
      key={`${user.id}:${activeSessionId}`}
      accountId={user.id}
      sessionId={activeSessionId}
    />
  );
}

function Subscriptions({ accountId, sessionId }: { accountId: string; sessionId: string }) {
  const { oxyServices } = useAuth();
  const { t } = useTranslation();
  const subscriptions = useQuery({
    queryKey: viewerQueryKeys.mentionPlusSubscriptions(accountId, sessionId),
    queryFn: () =>
      authenticatedApiCall(oxyServices, sessionId, async () => {
        const sources = await oxyServices.billing.productSubscriptions(accountId);
        return sources.filter((source) => {
          const offer = source.offers.at(-1);
          return (
            offer?.origin === 'individual' &&
            mentionOfferIds.has(offer.offerId) &&
            offer.products.some((product) => product.id === 'mention')
          );
        });
      }),
    retry: false,
    gcTime: 0,
  });
  const withdrawals = useQuery({
    queryKey: viewerQueryKeys.mentionPlusWithdrawals(accountId, sessionId),
    queryFn: async () => {
      const { getPlusWithdrawals } = await loadPlusCheckoutRuntime();
      return authenticatedApiCall(oxyServices, sessionId, () => getPlusWithdrawals(accountId));
    },
    retry: false,
    gcTime: 0,
  });
  if (subscriptions.isPending) return <SettingsSkeleton />;
  if (subscriptions.isError)
    return (
      <View className="gap-4">
        <Text>{t('plus.settings.loadFailed')}</Text>
        <Button onPress={() => void subscriptions.refetch()}>{t('common.retry')}</Button>
      </View>
    );
  const sources = subscriptions.data.filter(
    (source) =>
      !['canceled', 'incomplete_expired'].includes(source.status) ||
      withdrawals.data?.some(({ sourceId }) => source.sourceId === sourceId),
  );
  if (!sources.length) return <Text>{t('plus.settings.noSubscription')}</Text>;
  return (
    <View className="gap-4">
      {sources.map((source) => (
        <Subscription
          key={source.sourceId}
          {...{ source, accountId, sessionId }}
          withdrawal={withdrawals.data?.find(({ sourceId }) => source.sourceId === sourceId)}
        />
      ))}
    </View>
  );
}

function Subscription({
  source,
  accountId,
  sessionId,
  withdrawal,
}: {
  source: ProductSubscriptionSummary;
  accountId: string;
  sessionId: string;
  withdrawal?: { requestedAt: string | null };
}) {
  const { oxyServices } = useAuth();
  const { t, i18n } = useTranslation();
  const [status, setStatus] = useState<'idle' | 'saving' | 'scheduled' | 'failed'>('idle');
  const [withdrawalStep, setWithdrawalStep] = useState<
    'idle' | 'confirm' | 'saving' | 'received' | 'failed'
  >('idle');
  const actionId = useRef<string | null>(null);
  const pending = useRef(false);
  const scope = useRef({ active: false });
  useLayoutEffect(() => {
    const current = { active: true };
    scope.current = current;
    return () => {
      current.active = false;
    };
  }, []);

  async function cancel() {
    const current = scope.current;
    if (!current.active || pending.current || !source.canCancel || source.cancelAtPeriodEnd) return;
    pending.current = true;
    setStatus('saving');
    try {
      const { randomUUID } = await loadPlusCheckoutRuntime();
      const requestId = (actionId.current ??= randomUUID());
      await authenticatedApiCall(oxyServices, sessionId, () => {
        if (!current.active) throw new Error('Account changed');
        return oxyServices.billing.cancelProductSubscriptionWithStatus(
          source.sourceId,
          accountId,
          requestId,
        );
      });
      if (current.active) setStatus('scheduled');
    } catch {
      if (current.active) setStatus('failed');
    } finally {
      pending.current = false;
    }
  }

  async function confirmWithdrawal() {
    const current = scope.current;
    if (!current.active || pending.current || !withdrawal || withdrawal.requestedAt) return;
    pending.current = true;
    setWithdrawalStep('saving');
    try {
      const { withdrawPlus } = await loadPlusCheckoutRuntime();
      await authenticatedApiCall(oxyServices, sessionId, () => {
        if (!current.active) throw new Error('Account changed');
        return withdrawPlus(accountId, source.sourceId);
      });
      if (current.active) setWithdrawalStep('received');
    } catch {
      if (current.active) setWithdrawalStep('failed');
    } finally {
      pending.current = false;
    }
  }

  const scheduled = source.cancelAtPeriodEnd || status === 'scheduled';
  const date = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: 'long',
    timeZone: 'UTC',
  }).format(new Date(source.period.end));
  const withdrawn = withdrawalStep === 'received' || !!withdrawal?.requestedAt;
  const description = withdrawn
    ? t('plus.settings.withdrawalReceived')
    : scheduled
      ? t('plus.settings.canceled', { date })
      : source.status === 'active' || source.status === 'trialing'
        ? t('plus.settings.renews', { date })
        : t('plus.settings.status');
  return (
    <GroupedSection>
      <GroupedSectionItem
        title={source.offers.at(-1)?.displayName ?? 'Mention Plus'}
        description={status === 'failed' ? t('plus.settings.cancelFailed') : description}
        wrapControl
        rightElement={
          source.canCancel && !scheduled && !withdrawn ? (
            <Button
              tone="danger"
              appearance="subtle"
              loading={status === 'saving'}
              disabled={status === 'saving' || withdrawalStep === 'saving'}
              onPress={() => void cancel()}
            >
              {t('plus.settings.cancel')}
            </Button>
          ) : undefined
        }
      />
      {withdrawal &&
        !withdrawn &&
        (withdrawalStep === 'idle' ? (
          <Button appearance="subtle" onPress={() => setWithdrawalStep('confirm')}>
            {t('plus.settings.withdraw')}
          </Button>
        ) : (
          <GroupedSectionItem
            title={t('plus.settings.withdraw')}
            description={
              withdrawalStep === 'failed' ? t('plus.settings.withdrawalFailed') : undefined
            }
            wrapControl
            rightElement={
              <View className="flex-row gap-2">
                <Button
                  appearance="subtle"
                  disabled={withdrawalStep === 'saving'}
                  onPress={() => setWithdrawalStep('idle')}
                >
                  {t('common.cancel')}
                </Button>
                <Button
                  tone="danger"
                  loading={withdrawalStep === 'saving'}
                  disabled={status === 'saving' || withdrawalStep === 'saving'}
                  onPress={() => void confirmWithdrawal()}
                >
                  {t('plus.settings.confirmWithdrawal')}
                </Button>
              </View>
            }
          />
        ))}
    </GroupedSection>
  );
}
