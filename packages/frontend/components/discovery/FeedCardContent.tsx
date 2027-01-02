import { AccountAvatarGroup } from '@/components/ui/AccountAvatarGroup';
import { useCallback, useMemo } from 'react';
import { View } from 'react-native';
import { PressableScale } from '@oxy.so/bloom/pressable-scale';
import { useRouter } from '@/lib/navigation/router';
import { Text } from '@oxy.so/bloom/typography';
import { AccountAvatar } from '@/components/ui/AccountAvatar';
import { MEDIA_VARIANT_AVATAR } from '@mention/shared-types/post';
import { formatCompactNumber } from '@/utils/formatNumber';
import { getNormalizedUserHandle } from '@oxy.so/core';
import { ProfileHoverCard } from '@/components/ProfileHoverCard';
import { createTokenStyles } from '@oxy.so/bloom/theme';

import { memberAvatarItems } from '../ui/memberAvatarItems';
import type { FeedCardProps } from '../FeedCard';
import { useFeedCardStyles } from './cardLayout';

const useTextStyles = createTokenStyles((t) => ({
  name: { fontSize: 14, lineHeight: 18, fontWeight: '600' },
  quiet: { fontSize: 14, lineHeight: 18, color: t.mutedForeground },
  description: { fontSize: 14, lineHeight: 20, color: t.mutedForeground },
  pinned: { fontSize: 14, lineHeight: 18, fontWeight: '600', color: t.mutedForeground },
}));

/**
 * Feed card matching Bluesky's FeedSourceCard layout:
 * - 36px algo avatar on the left
 * - Feed name (bold, single line)
 * - "Feed by @handle" byline (muted, single line)
 * - Optional description (muted, up to 3 lines)
 * - Optional "Pinned by N users" stat line
 * - Optional memberAvatars stack or headerRight slot on the right
 */
export default function FeedCardContent({
  feed,
  onPress,
  headerRight,
  showDescription = true,
  showLikes = false,
  variant = 'card',
}: FeedCardProps) {
  const textStyles = useTextStyles();
  const router = useRouter();
  const outerStyles = useFeedCardStyles();
  const handlePress = useCallback(() => {
    if (onPress) {
      onPress();
    } else if (feed.id) {
      router.push(`/feeds/${feed.id}`);
    }
  }, [onPress, feed.id, router]);

  const statsLine = useMemo(() => {
    const parts: string[] = [];
    if (feed.topicCount && feed.topicCount > 0) {
      parts.push(`${feed.topicCount} ${feed.topicCount === 1 ? 'topic' : 'topics'}`);
    }
    if (feed.memberCount && feed.memberCount > 0) {
      parts.push(`${feed.memberCount} ${feed.memberCount === 1 ? 'profile' : 'profiles'}`);
    }
    return parts.join(' · ');
  }, [feed.topicCount, feed.memberCount]);

  const accessibilityLabel = useMemo(() => {
    const parts = [feed.displayName];
    if (feed.creator) {
      parts.push(`a feed by @${feed.creator.username}`);
    }
    if (feed.memberCount && feed.memberCount > 0) {
      parts.push(`${feed.memberCount} ${feed.memberCount === 1 ? 'profile' : 'profiles'}`);
    }
    if (showLikes && feed.likeCount && feed.likeCount > 0) {
      parts.push(`pinned by ${feed.likeCount} ${feed.likeCount === 1 ? 'user' : 'users'}`);
    }
    return parts.join(', ');
  }, [feed.displayName, feed.creator, feed.memberCount, feed.likeCount, showLikes]);

  const avatarItems = useMemo(
    () => memberAvatarItems(feed.id, feed.memberProfiles, feed.memberAvatars),
    [feed.id, feed.memberProfiles, feed.memberAvatars],
  );

  return (
    <PressableScale
      onPress={handlePress}
      style={outerStyles[variant]}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      testID={`feed-${feed.id}`}
    >
      <View className="flex-row items-center gap-3">
        {/* Avatar */}
        <AccountAvatar
          account={feed.avatar ? undefined : feed.creator}
          source={feed.avatar || feed.creator?.avatar}
          size={36}
          variant={MEDIA_VARIANT_AVATAR}
          shape="squircle"
        />

        {/* Text content */}
        <View className="flex-1">
          <Text style={textStyles.name} numberOfLines={1}>
            {feed.displayName}
          </Text>
          {feed.creator && (
            <ProfileHoverCard username={getNormalizedUserHandle(feed.creator) ?? undefined}>
              <Text style={textStyles.quiet} numberOfLines={1}>
                Feed by @{feed.creator.username}
              </Text>
            </ProfileHoverCard>
          )}
        </View>

        {/* Right side: avatar cluster or custom slot */}
        {avatarItems.length > 0 ? (
          <AccountAvatarGroup
            items={avatarItems}
            size={28}
            max={3}
            variant={MEDIA_VARIANT_AVATAR}
          />
        ) : headerRight ? (
          <View>{headerRight}</View>
        ) : null}
      </View>

      {showDescription && feed.description ? (
        <Text style={textStyles.description} numberOfLines={variant === 'row' ? 2 : 3}>
          {feed.description}
        </Text>
      ) : null}

      {statsLine ? (
        <Text style={textStyles.quiet} numberOfLines={1}>
          {statsLine}
        </Text>
      ) : null}

      {showLikes && feed.likeCount && feed.likeCount > 0 ? (
        <Text style={textStyles.pinned} numberOfLines={1}>
          Pinned by {formatCompactNumber(feed.likeCount)} {feed.likeCount === 1 ? 'user' : 'users'}
        </Text>
      ) : null}
    </PressableScale>
  );
}
