import { resolveBloomColors } from '@oxy.so/bloom/appearance';
import { useTheme } from '@oxy.so/bloom/theme';
import { LogoIcon } from '@/assets/logo';

export function useMentionNavigationColors() {
  const { mode, colors } = useTheme();
  if (mode === 'dark') {
    const { background, foreground } = resolveBloomColors(colors, 'action', 'solid');
    return { background, foreground };
  }
  return { background: colors.text, foreground: colors.background };
}

export function MentionNavigationLogo() {
  const { background } = useMentionNavigationColors();
  return <LogoIcon size={28} color={background} />;
}
