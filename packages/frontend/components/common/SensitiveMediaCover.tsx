import { BlurView } from 'expo-blur';
import { Platform, Pressable, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { useTranslation } from 'react-i18next';
import { tokens } from '@oxy.so/bloom/styles';
import { RiEyeOffLine } from '@oxy.so/bloom/icons/RiEyeOffLine';

import { Icon, RawText, VStack, defineTokens, toElement } from '@oxy.so/bloom-language';
const appColors = defineTokens({ color: { hexfff: '#fff' } });

const SENSITIVE_BLUR_INTENSITY = 80;

/**
 * The "Sensitive content — Tap to reveal" cover, for every surface that lets the
 * reader open the media in place. Rendered ON TOP of whatever is behind it: on
 * iOS expo-blur applies a GPU blur, on web its BlurView fork applies a CSS
 * `backdrop-filter: blur()`, and `tint="dark"` adds the dim layer. Android blurs
 * only what a `BlurTargetView` wraps; without one expo-blur draws the translucent
 * tint alone, so there the cover is opaque. The whole cover is one Pressable
 * that, while present, intercepts taps so the media's own press handler cannot
 * fire until revealed.
 *
 * `warning` is the post's content warning: when given, it stands in for the
 * generic title.
 */
export function SensitiveMediaCover({
  onReveal,
  warning,
  style,
}: {
  onReveal: () => void;
  warning?: string;
  style?: StyleProp<ViewStyle>;
}) {
  const { t } = useTranslation();
  return (
    <Pressable
      onPress={onReveal}
      style={[styles.cover, Platform.OS === 'android' && styles.opaque, style]}
      accessibilityRole="button"
      accessibilityLabel={t('post.sensitiveContentTap', { defaultValue: 'Tap to reveal' })}
      hitSlop={tokens.hitSlop.md}
    >
      <BlurView
        intensity={SENSITIVE_BLUR_INTENSITY}
        tint="dark"
        experimentalBlurMethod="dimezisBlurView"
        style={StyleSheet.absoluteFill}
      />
      {toElement(VStack(Icon(RiEyeOffLine).size('lg').foreground(appColors.color.hexfff), RawText(warning || t('post.sensitiveContent', { defaultValue: 'Sensitive content' })).foreground('white').textAlign('center').font('md').weight('semibold'), RawText(t('post.sensitiveContentTap', { defaultValue: 'Tap to reveal' })).foreground('white/60').font('sm')).padding('horizontal', '2xl').align('center').spacing('xs'))}
    </Pressable>
  );
}

/**
 * The covered form of a thumbnail: the media is not requested at all, and the
 * tile says why. It takes no press of its own, so a tap opens the post, where
 * the reader decides.
 */
export function SensitiveThumbnail({ iconSize, color }: { iconSize: number; color: string }) {
  const { t } = useTranslation();
  return (
    <View
      className="h-full w-full items-center justify-center bg-muted"
      accessible
      accessibilityRole="image"
      accessibilityLabel={t('post.sensitiveContent', { defaultValue: 'Sensitive content' })}
      testID="sensitive-thumbnail"
    >
      <RiEyeOffLine width={iconSize} height={iconSize} fill={color} />
    </View>
  );
}

const styles = StyleSheet.create({
  cover: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 10,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  opaque: {
    backgroundColor: '#191919',
  },
});
