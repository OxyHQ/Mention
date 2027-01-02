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
import { formatBoostBalance, NO_BOOST_BALANCE } from './boostBalance';
import { openPostBoostInfo } from './PostBoostInfo';

/** Undoes the edge bleed a horizontal `EngagementBar` gives its first and last action. */
const NO_BLEED = { marginLeft: 0, marginRight: 0 };

const BoostSheet = lazy(() => import('./BoostSheet'));

export interface BoostActionProps {
  postId: string;
  authorId?: string;
  /** Absent on a post with no money behind it, which offers the button all the same. */
  balance?: PromotionAmount;
  video?: boolean;
  /** Drawn outside an action bar (a quote card), so it bleeds to the text column itself. */
  standalone?: boolean;
  /** Set while a Boost funds the post: the amount must then reach every reader. */
  promotion?: PaidPromotion;
}

/**
 * The Boost button of the action bar, with the money the post has received counted as a
 * like is. Every post has it for every reader: whether this post or this person may
 * boost is answered in the sheet. Only a post marked `promotionBarred` has none. On a boosted post
 * the amount is the paid disclosure, so it is not a lazy chunk.
 */
export function BoostAction({ balance = NO_BOOST_BALANCE, ...props }: BoostActionProps) {
  const { user, canUsePrivateApi, signIn } = useAuth();
  const { activeSessionId } = useOxy();
  if (!canUsePrivateApi || !user?.id) {
    const { promotion } = props;
    return (
      <BoostButton
        balance={balance}
        video={props.video}
        standalone={props.standalone}
        onPress={() => {
          // Who paid is owed to a signed-out reader too; that sheet offers the sign-in.
          if (promotion) openPostBoostInfo(promotion);
          else void signIn().catch(() => {});
        }}
      />
    );
  }
  return (
    <BoostActionForViewer
      key={JSON.stringify([user.id, activeSessionId, props.postId, balance.currency])}
      {...props}
      balance={balance}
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
}: BoostActionProps & { balance: PromotionAmount; ownPost: boolean }) {
  const { t } = useTranslation();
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
    const explainUnavailable = () => toast.error(t('promotion.ineligible.unavailable'));
    setLoading(true);
    try {
      const { data } = await authenticatedClient.get<BoostDetails>(endpoint, {
        params: { currency: current.currency },
        signal,
      });
      if (signal.aborted) return;
      const updateBalance = (next: PromotionAmount) =>
        setLatest({ initial: balance, current: next });
      if (data.received) updateBalance(data.received);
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
              onUnavailable={explainUnavailable}
              onClose={() => surface.dismiss()}
            />
          </Suspense>
        ),
        {
          label: t('promotion.title'),
          // The dialog's own bar, which carries the close button. Under a bar the content
          // sets its own side insets: Bloom leaves `contentPadding` out of them.
          header: { title: t('promotion.title'), largeTitle: false },
          signal,
        },
      );
    } catch (error) {
      if (signal.aborted) return;
      if (!isNotFoundError(error)) toast.error(t('promotion.loadFailed'));
      else if (promotion) openPostBoostInfo(promotion);
      else explainUnavailable();
    } finally {
      if (!signal.aborted) {
        setLoading(false);
        request.current = null;
        controller.abort();
      }
    }
  }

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
  const formatted = formatBoostBalance(balance, i18n.language);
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
        accessibilityLabel={t('promotion.received', { amount: formatted })}
        count={balance.amount}
        busy={busy}
        onPress={onPress}
      />
    </EngagementBar>
  );
}
