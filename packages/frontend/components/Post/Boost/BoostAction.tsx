import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { EngagementAction, EngagementBar } from '@oxy.so/bloom/engagement-bar';
import { RiRocket2Line } from '@oxy.so/bloom/icons/RiRocket2Line';
import { toast } from '@oxy.so/bloom/toast';
import { useAuth, useOxy } from '@oxy.so/services/ui/client';
import { useTranslation } from 'react-i18next';
import type { PaidPromotion } from '@mention/shared-types/post';
import { authenticatedClient, isNotFoundError } from '@/utils/api';
import { presentCancelableSheet } from '@/utils/sheet';
import type { BoostDetails, PromotionAmount } from '@/types/boost';
import { openPostBoostInfo } from './PostBoostInfo';

/** Undoes the edge bleed a horizontal `EngagementBar` gives its first and last action. */
const NO_BLEED = { marginLeft: 0, marginRight: 0 };

const BoostSheet = lazy(() => import('./BoostSheet'));

export interface BoostActionProps {
  postId: string;
  authorId?: string;
  balance: PromotionAmount;
  video?: boolean;
  /** Drawn outside an action bar (a quote card), so it bleeds to the text column itself. */
  standalone?: boolean;
  /** Set while a Boost funds the post: the amount must then reach every reader. */
  promotion?: PaidPromotion;
}

/**
 * The Boost button of the action bar, with the money behind the post counted as a
 * like is. On a boosted post that amount is the paid disclosure, so it is drawn
 * for every reader and is not a lazy chunk.
 */
export function BoostAction(props: BoostActionProps) {
  const { user, canUsePrivateApi } = useAuth();
  const { activeSessionId } = useOxy();
  if (!canUsePrivateApi || !user?.id) {
    const { promotion } = props;
    // A signed-out reader cannot pay: the button says who did and why it is shown.
    return promotion ? (
      <BoostButton
        balance={props.balance}
        video={props.video}
        standalone={props.standalone}
        onPress={() => openPostBoostInfo(promotion)}
      />
    ) : null;
  }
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
  standalone,
  ownPost,
  promotion,
}: BoostActionProps & { ownPost: boolean }) {
  const { t } = useTranslation();
  const [unavailableBalance, setUnavailableBalance] = useState<PromotionAmount>();
  const [loading, setLoading] = useState(false);
  const [latest, setLatest] = useState<{ initial: PromotionAmount; current: PromotionAmount }>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const current = latest?.initial === balance ? latest.current : balance;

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
      // A boosted post keeps its amount even once it is no longer readable here.
      if (!isNotFoundError(error)) toast.error(t('promotion.loadFailed'));
      else if (promotion) openPostBoostInfo(promotion);
      else hide();
    } finally {
      if (!signal.aborted) {
        setLoading(false);
        request.current = null;
        controller.abort();
      }
    }
  }

  if (!promotion && unavailableBalance === balance) return null;
  return (
    <BoostButton
      balance={current}
      video={video}
      standalone={standalone}
      busy={loading}
      onPress={openBoost}
    />
  );
}

function BoostButton({
  balance,
  video,
  standalone,
  busy,
  onPress,
}: {
  balance: PromotionAmount;
  video?: boolean;
  standalone?: boolean;
  busy?: boolean;
  onPress: () => void;
}) {
  const { t, i18n } = useTranslation();
  // Money left below a cent must still read as money, not as zero.
  const amount = balance.amount > 0 ? Math.max(balance.amount, 0.01) : 0;
  const formatted = new Intl.NumberFormat(i18n.language, {
    style: 'currency',
    currency: balance.currency,
  }).format(amount);
  // Give this action its own count format while retaining the shared action
  // styling, including the vertical on-image actions in the video player.
  return (
    <EngagementBar
      formatCount={() => formatted}
      orientation={video ? 'vertical' : 'horizontal'}
      size={video ? 'lg' : 'md'}
      tone={video ? 'onImage' : undefined}
      // Inside the post's own bar, which already bleeds to the text column.
      style={video || standalone ? undefined : NO_BLEED}
    >
      <EngagementAction
        icon={RiRocket2Line}
        accessibilityLabel={t('promotion.balance', { balance: formatted })}
        count={amount}
        busy={busy}
        onPress={onPress}
      />
    </EngagementBar>
  );
}
