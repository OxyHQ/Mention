import { memo } from 'react';
import { Text } from 'react-native';
import { useTranslation } from 'react-i18next';
import { BottomPromo } from '@oxy.so/bloom/bottom-promo';
import { SignupLegalNotice } from '@/components/auth/SignupLegalNotice.bloom';
import { toElement } from '@oxy.so/bloom-language/core';
import { useAccountEntry } from '@/components/auth/useAccountEntry';

/**
 * The anonymous reader's invitation in the main panel's bottom slot opens the Oxy sign-in dialog.
 * The sign-up legal notice is not a second action, so it rides in the description under the
 * headline (Bloom's BottomPromo has no slot below the button).
 */
export const SignInBanner = memo(function SignInBanner() {
  const { t } = useTranslation();
  const { signInAccount } = useAccountEntry();

  return (
    <BottomPromo
      testID="sign-in-banner"
      title={t('auth.banner.title')}
      description={
        <>
          <Text>{`${t('auth.banner.subtitle')}\n`}</Text>
          {toElement(SignupLegalNotice())}
        </>
      }
      actionLabel={t('auth.banner.continueWithOxy')}
      onAction={signInAccount}
    />
  );
});
