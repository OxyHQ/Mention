import { type GestureResponderEvent, Pressable, View } from 'react-native';
import { Button } from '@oxy.so/bloom/button';
import { RiRocket2Line } from '@oxy.so/bloom/icons/RiRocket2Line';
import { useColorTokens } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { useTranslation } from 'react-i18next';
import type { PaidPromotion } from '@mention/shared-types/post';
import { OXY_BOOST_TERMS_URL } from '@/constants/mentionLegal';
import { requestSettings } from '@/components/settings/settingsRoutes';
import { Link } from '@/lib/navigation/router';
import { presentSheet } from '@/utils/sheet';
import { POST_CONTEXT_ROW_HEIGHT } from '../postContextRowLayout';

/**
 * The paid disclosure of a post served with paid ranking weight: the label, who
 * paid, and why it is being shown. Drawn from the post's own `paidPromotion`,
 * with no request of its own and no lazy chunk, so it cannot fail to appear.
 */
export function PaidPromotionLabel({
  promotion,
  placement = 'context',
}: {
  promotion: PaidPromotion;
  /**
   * `context`: a post row's context line, its icon hanging into the avatar
   * column. `panel`: flush with the text around it. `video`: over the picture,
   * where theme colours would not be readable.
   */
  placement?: 'context' | 'panel' | 'video';
}) {
  const { t } = useTranslation();
  const tokens = useColorTokens();
  const onImage = placement === 'video';
  const label = `${t('promotion.promoted')} · ${t('promotion.whyTitle')}`;

  const openWhy = (event: GestureResponderEvent) => {
    // The label sits inside the post's own press target.
    event.stopPropagation?.();
    void presentSheet(
      (surface) => (
        <PaidPromotionWhy
          promotion={promotion}
          onOpenPrivacy={() => {
            surface.dismiss();
            requestSettings('/settings/privacy');
          }}
        />
      ),
      { label: t('promotion.whyTitle'), title: t('promotion.whyTitle'), contentPadding: 16 },
    );
  };

  return (
    <Pressable
      testID="paid-promotion-label"
      className="flex-row items-center"
      style={{ height: POST_CONTEXT_ROW_HEIGHT }}
      accessibilityRole="button"
      accessibilityLabel={label}
      onPress={openWhy}
    >
      <View className={placement === 'context' ? '-ml-4 mr-[3px]' : 'mr-[3px]'}>
        <RiRocket2Line width={13} height={13} fill={onImage ? '#FFFFFF' : tokens.mutedForeground} />
      </View>
      <Text
        className={`text-[13px] font-semibold shrink ${onImage ? 'text-white' : 'text-muted-foreground'}`}
        numberOfLines={1}
      >
        {label}
      </Text>
    </Pressable>
  );
}

export function PaidPromotionWhy({
  promotion,
  onOpenPrivacy,
}: {
  promotion: PaidPromotion;
  onOpenPrivacy: () => void;
}) {
  const { t } = useTranslation();
  const handle = `@${promotion.payer.handle.replace(/^@/, '')}`;
  const payer = promotion.payer.displayName ? `${promotion.payer.displayName} (${handle})` : handle;

  return (
    <View className="gap-3 pb-3">
      <Text className="font-semibold">{t('promotion.paidBy', { payer })}</Text>
      {promotion.isDonation && <Text>{t('promotion.donation')}</Text>}
      <Text>{t('promotion.whyRanking')}</Text>
      <Text>{t('promotion.whyTargeting')}</Text>
      <Text className="text-muted-foreground">{t('promotion.whyOptOut')}</Text>
      <Button appearance="subtle" onPress={onOpenPrivacy}>
        {t('promotion.privacySettings')}
      </Button>
      <Link
        href={OXY_BOOST_TERMS_URL}
        target="_blank"
        rel="noopener noreferrer"
        className="text-primary underline"
      >
        {t('promotion.termsLink')}
      </Link>
    </View>
  );
}
