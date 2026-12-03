import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { EngagementAction, EngagementBar } from '@oxy.so/bloom/engagement-bar';
import { RiRocket2Line } from '@oxy.so/bloom/icons/RiRocket2Line';
import { toast } from '@oxy.so/bloom/toast';
import { useAuth, useOxy } from '@oxy.so/services/ui/client';
import { useTranslation } from 'react-i18next';
import { authenticatedClient, isNotFoundError } from '@/utils/api';
import { presentCancelableSheet } from '@/utils/sheet';
import type { BoostDetails, PromotionAmount } from '@/types/boost';

const BoostSheet = lazy(() => import('./BoostSheet'));

export interface BoostActionProps {
  postId: string;
  authorId?: string;
  balance: PromotionAmount;
  video?: boolean;
}

export function BoostAction(props: BoostActionProps) {
  const { user, canUsePrivateApi } = useAuth();
  const { activeSessionId } = useOxy();
  if (!canUsePrivateApi || !user?.id) return null;
  return (
    <BoostActionForViewer
      key={JSON.stringify([user.id, activeSessionId, props.postId, props.balance.currency])}
      {...props}
      ownPost={props.authorId === user.id}
    />
  );
}

function BoostActionForViewer({
  postId,
  balance,
  video,
  ownPost,
}: BoostActionProps & { ownPost: boolean }) {
  const { t, i18n } = useTranslation();
  const [unavailableBalance, setUnavailableBalance] = useState<PromotionAmount>();
  const [loading, setLoading] = useState(false);
  const [latest, setLatest] = useState<{ initial: PromotionAmount; current: PromotionAmount }>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const current = latest?.initial === balance ? latest.current : balance;
  const formatted = new Intl.NumberFormat(i18n.language, {
    style: 'currency',
    currency: current.currency,
  }).format(current.amount);

  async function openBoost() {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    const endpoint = `/posts/${encodeURIComponent(postId)}/boost`;
    const hide = () => setUnavailableBalance(balance);
    setLoading(true);
    try {
      const { data } = await authenticatedClient.get<BoostDetails>(endpoint, {
        params: { currency: current.currency },
        signal,
      });
      if (signal.aborted) return;
      if (!data.enabled) {
        hide();
        return;
      }
      const updateBalance = (next: PromotionAmount) =>
        setLatest({ initial: balance, current: next });
      updateBalance(data.remaining);
      setLoading(false);
      await presentCancelableSheet(
        (surface) => (
          <Suspense fallback={null}>
            <BoostSheet
              endpoint={endpoint}
              postId={postId}
              initial={data}
              ownPost={ownPost}
              signal={signal}
              onBalance={updateBalance}
              onUnavailable={hide}
              onClose={() => surface.dismiss()}
            />
          </Suspense>
        ),
        { label: t('promotion.title'), title: t('promotion.title'), contentPadding: 16, signal },
      );
    } catch (error) {
      if (signal.aborted) return;
      if (isNotFoundError(error)) hide();
      else toast.error(t('promotion.loadFailed'));
    } finally {
      if (!signal.aborted) {
        setLoading(false);
        request.current = null;
        controller.abort();
      }
    }
  }

  if (unavailableBalance === balance) return null;
  // Give this action its own count format while retaining the shared action
  // styling, including the vertical on-image actions in the video player.
  return (
    <EngagementBar
      formatCount={() => formatted}
      orientation={video ? 'vertical' : 'horizontal'}
      size={video ? 'lg' : 'md'}
      tone={video ? 'onImage' : undefined}
    >
      <EngagementAction
        icon={RiRocket2Line}
        accessibilityLabel={t('promotion.balance', { balance: formatted })}
        count={current.amount}
        busy={loading}
        onPress={openBoost}
      />
    </EngagementBar>
  );
}
