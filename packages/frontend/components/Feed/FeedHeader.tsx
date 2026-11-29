import { memo, useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import { Platform } from 'react-native';
import { useAuth } from '@oxy.so/services/ui/client';
import { useRouter } from '@/lib/navigation/router';
import { AccountAvatar } from '@/components/ui/AccountAvatar';
import { Button } from '@oxy.so/bloom/button';
import { RiCameraLine } from '@oxy.so/bloom/icons/RiCameraLine';
import { createTokenStyles, useTheme } from '@oxy.so/bloom/theme';
import { MediaAttachmentIcon } from '@oxy.so/bloom/icons/MediaAttachmentIcon';
import { MEDIA_VARIANT_AVATAR } from '@mention/shared-types/post';
import { Text } from '@oxy.so/bloom/typography';
import { Embed, HStack, Icon, toElement } from '@oxy.so/bloom-language';

const useTextStyles = createTokenStyles((t) => ({
  prompt: { fontSize: 16, lineHeight: 20, flex: 1, color: t.mutedForeground },
}));

interface FeedHeaderProps {
  showComposeButton?: boolean;
  onComposePress?: () => void;
  hideHeader?: boolean;
  promptText?: string;
}

/** 56px composer plus its 12px outer margins; reply footers reserve this height. */
export const FEED_COMPOSER_PROMPT_HEIGHT = 80;

/** Social template composer, with Mention's real account and camera destinations. */
export const FeedHeader = memo<FeedHeaderProps>(
  ({ showComposeButton, onComposePress, hideHeader, promptText }) => {
    const textStyles = useTextStyles();
    const { t } = useTranslation();
    const router = useRouter();
    const { user } = useAuth();
    const theme = useTheme();
    const compose = useCallback(() => {
      if (onComposePress) onComposePress();
      else router.push('/compose');
    }, [onComposePress, router]);
    if (!showComposeButton || hideHeader || !user) return null;
    return toElement(HStack(HStack(Embed(<AccountAvatar
      account={user ?? undefined}
      source={user.avatar || undefined}
      size={32}
      variant={MEDIA_VARIANT_AVATAR}
    />), Embed(<Text style={textStyles.prompt}>{promptText || t('compose.placeholder')}</Text>)).frame({ minWidth: 'none' }).align('center').spacing('md').grow().onPress(compose).role('button').label(t('settings.quickActions.createPost')).pressScale(), Embed(Platform.OS !== 'web' && (
      <Button
        appearance="plain"
        tone="neutral"
        size="xs"
        iconOnly
        icon={RiCameraLine}
        accessibilityLabel={t('camera.open')}
        onPress={() => router.navigate('/camera')}
      />
    )), Embed(<Button
      appearance="plain"
      tone="neutral"
      size="xs"
      iconOnly
      icon={toElement(Icon(MediaAttachmentIcon).size('md').foreground('muted'))}
      accessibilityLabel={t('compose.toolbar.media')}
      onPress={() => router.push('/compose')}
    />)).padding('horizontal', 'md').padding('vertical', 'md').frame({ minHeight: '56' }).background('surface').corner('infinite').margin('all', 'md').align('center').spacing('md'));
  },
);
FeedHeader.displayName = 'FeedHeader';
