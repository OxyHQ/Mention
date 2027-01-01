import { View } from 'react-native';
import { Button } from '@oxy.so/bloom/button';
import { RiArrowUpLine } from '@oxy.so/bloom/icons/RiArrowUpLine';
import { FloatingSection } from '@oxy.so/bloom/layout';
import { useTheme } from '@oxy.so/bloom/theme';
import { useTranslation } from 'react-i18next';
import {
  AccountAvatarGroup,
  type AccountAvatarGroupItem,
} from '@/components/ui/AccountAvatarGroup';

interface NewPostsPillProps {
  count: number;
  overflow: boolean;
  faces: AccountAvatarGroupItem[];
  inset?: number;
  onPress: () => void;
}

/** The list keeps its place until the reader accepts the newer posts. */
export function NewPostsPill({ count, overflow, faces, inset, onPress }: NewPostsPillProps) {
  const { t } = useTranslation();
  const theme = useTheme();
  if (count <= 0) return null;
  const label = overflow ? t('feed.newPostsOverflow', { count }) : t('feed.newPosts', { count });
  return (
    <FloatingSection inset={inset}>
      <View pointerEvents="box-none" accessibilityLiveRegion="polite" style={{ flexShrink: 0 }}>
        <Button
          testID="new-posts"
          size="sm"
          appearance="solid"
          tone="action"
          accessibilityLabel={label}
          leading={
            faces.length ? (
              <AccountAvatarGroup
                items={faces}
                max={3}
                size={20}
                variant="w96"
                ringColor={theme.colors.tertiary}
              />
            ) : undefined
          }
          icon={RiArrowUpLine}
          onPress={onPress}
        >
          {label}
        </Button>
      </View>
    </FloatingSection>
  );
}
