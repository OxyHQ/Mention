import { View } from 'react-native';
import { useAuth, useOxy } from '@oxy.so/services/ui/client';
import { useTranslation } from 'react-i18next';

import { LogoIcon } from '@/assets/logo';
import { useTheme } from '@oxy.so/bloom/theme';
import { Button as LButton, Embed, RawText, Text as LText, VStack, toElement } from '@oxy.so/bloom-language';

/** Sign in, and the way in for somebody who has no account yet. */
function AuthActions() {
  const { signIn } = useAuth();
  const { openAccountDialog } = useOxy();
  const { t } = useTranslation();

  return toElement(VStack(LButton(LText(t('auth.signIn.createAccount'))).style('solid').tint('accent').size('lg').onPress(() => openAccountDialog('signup')).frame({ width: 'full' }), LButton(LText(t('auth.signIn.withOxy'))).style('outline').tint('neutral').size('lg').onPress(() => signIn().catch(() => {})).frame({ width: 'full' })).frame({ width: 'full' }).spacing('md'));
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
        {toElement(VStack(VStack(Embed(<LogoIcon size={56} color="#fff" />), RawText('Mention').font('42').weight('bold').foreground('white').margin('top', 'sm'), RawText(t('auth.signIn.subtitle')).font('xl').foreground('white/85').leading('28px'), RawText(t('auth.signIn.valueProp')).font('16').foreground('white/75').leading('24px')).frame({ maxWidth: '400' }).align('start').spacing('lg')).padding('all', '48').background('primary').flex('1').justify('center').align('center'))}
        {toElement(VStack(VStack(RawText(t('auth.signIn.title')).font('24').leading('32px').weight('bold').foreground('foreground'), Embed(<AuthActions />)).frame({ width: 'full', maxWidth: '360' }).spacing('2xl')).padding('all', '48').flex('1').justify('center').align('center'))}
      </View>
      {/* Stacked mobile layout (< md) */}
      <View className="flex md:hidden flex-1 justify-center items-center px-6 pt-safe-offset-6 pb-safe-offset-6">
        {toElement(VStack(Embed(<LogoIcon size={48} color={colors.primary} />), RawText('Mention').font('28').weight('bold').margin('top', 'sm').foreground('foreground'), RawText(t('auth.signIn.subtitle')).frame({ maxWidth: '280' }).font('16').textAlign('center').leading('22px').foreground('muted'), RawText(t('auth.signIn.valueProp')).frame({ maxWidth: '280' }).font('14').textAlign('center').leading('20px').foreground('muted')).flex('1').justify('center').align('center').spacing('lg'))}
        {toElement(VStack(Embed(<AuthActions />)).padding('bottom', '3xl').frame({ width: 'full', maxWidth: '320' }))}
      </View>
    </>
  );
}
