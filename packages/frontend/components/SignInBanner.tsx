import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { BottomPromo } from '@oxy.so/bloom/bottom-promo';
import { SignupLegalNotice } from '@/components/auth/SignupLegalNotice';
import { useAccountEntry } from '@/components/auth/useAccountEntry';

/** The shell measures the invitation in its bottom bar slot. */
export const SignInBanner = memo(function SignInBanner() {
  const { t } = useTranslation();
  const { signInAccount } = useAccountEntry();

  return (
    <BottomPromo
      testID="sign-in-banner"
      title={t('auth.banner.title')}
      description={t('auth.banner.subtitle')}
      supportingContent={<SignupLegalNotice />}
      actionLabel={t('auth.banner.continueWithOxy')}
      actionMaxWidth={400}
      onAction={signInAccount}
    />
  );
});
