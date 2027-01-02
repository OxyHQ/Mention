import { View } from 'react-native';
import { Button } from '@oxy.so/bloom/button';
import { Text } from '@oxy.so/bloom/typography';
import { useAuth } from '@oxy.so/services/ui/client';
import { useTranslation } from 'react-i18next';
import type { PaidPromotion } from '@mention/shared-types/post';
import { requestSettings } from '@/components/settings/settingsRoutes';
import { API_URL } from '@/config';
import { OXY_BOOST_TERMS_URL } from '@/constants/legal';
import { Link, type Href } from '@/lib/navigation/router';
import i18n from '@/lib/i18n';
import { presentSheet } from '@/utils/sheet';

export const BOOST_TRANSPARENCY_URL = `${API_URL.replace(/\/+$/, '')}/transparency/boosts`;

/** The "Post info" sheet of a boosted post: that it is boosted, who paid and why it is shown. */
export function openPostBoostInfo(promotion: PaidPromotion): void {
  const title = i18n.t('promotion.postInfo');
  void presentSheet(
    (surface) => <PostBoostInfo promotion={promotion} onClose={() => surface.dismiss()} />,
    { label: title, header: { title, largeTitle: false }, contentPadding: 16 },
  );
}

export function PostBoostInfo({
  promotion,
  onClose,
}: {
  promotion: PaidPromotion;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const { user, signIn } = useAuth();
  const { payer } = promotion;
  const handle = payer ? `@${payer.handle.replace(/^@/, '')}` : '';
  const name = payer?.displayName ? `${payer.displayName} (${handle})` : handle;

  return (
    <View className="gap-3 pb-3">
      <Text className="font-semibold">{t('promotion.boosted')}</Text>
      {payer ? <Text>{t('promotion.paidBy', { payer: name })}</Text> : null}
      {promotion.isDonation && <Text>{t('promotion.donation')}</Text>}
      <Text>{t('promotion.whyRanking')}</Text>
      <Text>{t('promotion.whyTargeting')}</Text>
      {user ? (
        <>
          <Text className="text-muted-foreground">{t('promotion.whyOptOut')}</Text>
          <Button
            appearance="subtle"
            onPress={() => {
              onClose();
              requestSettings('/settings/privacy');
            }}
          >
            {t('promotion.privacySettings')}
          </Button>
        </>
      ) : (
        <Button
          onPress={() => {
            onClose();
            void signIn().catch(() => {});
          }}
        >
          {t('auth.banner.signIn')}
        </Button>
      )}
      {[
        { href: BOOST_TRANSPARENCY_URL, label: 'promotion.transparency' },
        { href: OXY_BOOST_TERMS_URL, label: 'promotion.termsLink' },
      ].map((link) => (
        <Link
          key={link.href}
          href={link.href as Href}
          target="_blank"
          rel="noopener noreferrer"
          className="text-primary underline"
        >
          {t(link.label)}
        </Link>
      ))}
    </View>
  );
}
