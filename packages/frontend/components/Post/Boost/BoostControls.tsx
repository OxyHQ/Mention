import { useRef, useState } from 'react';
import { View } from 'react-native';
import { Button } from '@oxy.so/bloom/button';
import { Text } from '@oxy.so/bloom/typography';
import { useTranslation } from 'react-i18next';
import { confirmDialog } from '@/utils/alerts';
import { authenticatedClient } from '@/utils/api';
import { normalizeApiError } from '@/utils/apiError';
import type { WithdrawableContribution } from '@/types/boost';

interface Props {
  removal?: { endpoint: string; onRemoved: () => void };
  withdrawals: WithdrawableContribution[];
  getSignal: () => AbortSignal | undefined;
  title?: string;
  moreWithdrawals?: { load: () => void; busy: boolean; failed: boolean };
  onWithdraw: (id: string) => void;
}

export function BoostControls({
  removal,
  withdrawals,
  getSignal,
  title,
  moreWithdrawals,
  onWithdraw,
}: Props) {
  const { t, i18n } = useTranslation();
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<
    'removed' | 'withdrawn' | 'removeFailed' | 'withdrawFailed' | 'withdrawUnavailable'
  >();

  async function change(contribution?: WithdrawableContribution) {
    const signal = getSignal();
    const url = contribution
      ? `/posts/boost/contributions/${encodeURIComponent(contribution.id)}/withdrawal`
      : removal?.endpoint;
    if (!signal || signal.aborted || pending.current || !url) return;
    pending.current = true;
    setBusy(true);
    setFeedback(undefined);
    try {
      const confirmed = await confirmDialog({
        title: t(contribution ? 'promotion.withdraw' : 'promotion.remove'),
        message: contribution ? undefined : t('promotion.removeDescription'),
        okText: t(contribution ? 'promotion.confirmWithdrawal' : 'common.remove'),
        destructive: true,
        signal,
      });
      if (!confirmed || signal.aborted) return;
      await authenticatedClient.post(url, undefined, { signal });
      if (signal.aborted) return;
      if (contribution) {
        onWithdraw(contribution.id);
        setFeedback('withdrawn');
      } else {
        removal?.onRemoved();
        setFeedback('removed');
      }
    } catch (error) {
      if (signal.aborted) return;
      const { status, code } = normalizeApiError(error);
      if (contribution && (status === 503 || code === 'payment_unavailable'))
        setFeedback('withdrawUnavailable');
      else setFeedback(contribution ? 'withdrawFailed' : 'removeFailed');
    } finally {
      pending.current = false;
      if (!signal.aborted) setBusy(false);
    }
  }

  if (!removal && !withdrawals.length && !moreWithdrawals && !feedback) return null;
  return (
    <View className="gap-2">
      {title && (
        <Text accessibilityRole="header" className="font-semibold">
          {title}
        </Text>
      )}
      {removal && (
        <Button appearance="subtle" tone="danger" disabled={busy} onPress={() => void change()}>
          {t('promotion.remove')}
        </Button>
      )}
      {withdrawals.map((contribution) => (
        <View className="gap-1" key={contribution.id}>
          <Text className="text-muted-foreground">
            {new Intl.NumberFormat(i18n.language, {
              style: 'currency',
              currency: contribution.currency,
            }).format(contribution.amount)}
            {' · '}
            {new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' }).format(
              new Date(contribution.contributedAt),
            )}
          </Text>
          <Button appearance="subtle" disabled={busy} onPress={() => void change(contribution)}>
            {t('promotion.withdraw')}
          </Button>
        </View>
      ))}
      {moreWithdrawals && (
        <>
          {moreWithdrawals.failed && (
            <Text accessibilityRole="alert">{t('promotion.withdrawalsLoadFailed')}</Text>
          )}
          <Button appearance="plain" loading={moreWithdrawals.busy} onPress={moreWithdrawals.load}>
            {moreWithdrawals.failed ? t('common.retry') : t('promotion.moreWithdrawals')}
          </Button>
        </>
      )}
      {feedback && <Text accessibilityRole="alert">{t(`promotion.${feedback}`)}</Text>}
    </View>
  );
}
