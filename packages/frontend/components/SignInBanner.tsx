import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { BottomPromo } from '@oxy.so/bloom/bottom-promo';
import { useAccountEntry } from '@/components/auth/useAccountEntry';

/** The anonymous reader's invitation in the main panel's bottom slot. */
export const SignInBanner = memo(function SignInBanner() {
  const { t } = useTranslation();
  const { createAccount } = useAccountEntry();

  return (
    <BottomPromo
      testID="sign-in-banner"
      title={t('auth.banner.title')}
      description={t('auth.banner.subtitle')}
      actionLabel={t('auth.banner.createAccount')}
      onAction={createAccount}
    />
  );
});
