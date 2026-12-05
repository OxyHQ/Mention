import { View, Text, StyleSheet } from 'react-native';
import { useAuth, useOxy } from '@oxy.so/services/ui/client';
import { useTranslation } from 'react-i18next';

import { LogoIcon } from '@/assets/logo';
import { SignupLegalNotice } from '@/components/auth/SignupLegalNotice.bloom';
import { toElement } from '@oxy.so/bloom-language/core';
import { useTheme } from '@oxy.so/bloom/theme';
import { Button } from '@oxy.so/bloom/button';

/** Sign in, and the way in for somebody who has no account yet. */
function AuthActions() {
  const { signIn } = useAuth();
  const { openAccountDialog } = useOxy();
  const { t } = useTranslation();

  return (
    <View className="w-full gap-3">
      <Button
        appearance="solid"
        tone="accent"
        size="lg"
        style={styles.action}
        onPress={() => openAccountDialog('signup')}
      >
        {t('auth.signIn.createAccount')}
      </Button>
      <Button
        appearance="outline"
        tone="neutral"
        size="lg"
        style={styles.action}
        onPress={() => signIn().catch(() => {})}
      >
        {t('auth.signIn.withOxy')}
      </Button>
      {toElement(SignupLegalNotice())}
    </View>
  );
}

export default function AuthScreen() {
  const { t } = useTranslation();
  const { colors } = useTheme();

  // Both layouts render always; NativeWind's `md` breakpoint (768px) toggles
  // which is displayed \u2014 the desktop split-screen at >=md, the stacked mobile
  // layout below it. Pure class-driven responsiveness, no JS media-query hook.
  return (
    <>
      {/* Desktop split-screen (>= md) */}
      <View className="hidden md:flex flex-1 md:flex-row">
        <View className="flex-1 justify-center items-center p-12 bg-primary">
          <View className="max-w-[400px] items-start gap-4">
            <LogoIcon size={56} color="#fff" />
            <Text className="text-[42px] font-bold text-white mt-2">Mention</Text>
            <Text className="text-xl text-white/85 leading-7">{t('auth.signIn.subtitle')}</Text>
            <Text className="text-base text-white/75 leading-6">{t('auth.signIn.valueProp')}</Text>
          </View>
        </View>
        <View className="flex-1 justify-center items-center p-12">
          <View className="w-full max-w-[360px] gap-6">
            <Text className="text-2xl font-bold text-foreground">{t('auth.signIn.title')}</Text>
            <AuthActions />
          </View>
        </View>
      </View>

      {/* Stacked mobile layout (< md) */}
      <View className="flex md:hidden flex-1 justify-center items-center px-6 pt-safe-offset-6 pb-safe-offset-6">
        <View className="flex-1 justify-center items-center gap-4">
          <LogoIcon size={48} color={colors.primary} />
          <Text className="text-[28px] font-bold mt-2 text-foreground">Mention</Text>
          <Text className="text-base text-center max-w-[280px] leading-[22px] text-muted-foreground">
            {t('auth.signIn.subtitle')}
          </Text>
          <Text className="text-sm text-center max-w-[280px] leading-5 text-muted-foreground">
            {t('auth.signIn.valueProp')}
          </Text>
        </View>
        <View className="w-full max-w-[320px] pb-8">
          <AuthActions />
        </View>
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  action: {
    width: '100%',
  },
});
