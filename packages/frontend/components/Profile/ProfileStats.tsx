import { memo, useCallback } from 'react';
import { View, Text, TouchableOpacity, StyleSheet } from 'react-native';
import { useRouter } from '@/lib/navigation/router';
import { useTranslation } from 'react-i18next';
import { formatCompactNumber } from '@/utils/formatNumber';
import { showTrustInfo } from '@/components/Trust/TrustInfoDialog';
import type { ProfileStatsProps } from './types';

/**
 * Profile statistics component
 * Displays following, followers, posts, boosts, and replies counts with navigation.
 * A follow-graph count that is `undefined` is unknown and its stat is omitted.
 */
export const ProfileStats = memo(function ProfileStats({
  followingCount,
  followerCount,
  accountKind,
  postsCount,
  boostsCount: repostsCount,
  repliesCount,
  ethosTotal,
  trustScore,
  showReplies = true,
  followingHref,
  followersHref,
  onPostsPress,
  onRepostsPress,
  onRepliesPress,
}: ProfileStatsProps) {
  const router = useRouter();
  const { t } = useTranslation();

  const handleFollowingPress = useCallback(() => {
    if (followingHref) router.push(followingHref);
  }, [followingHref, router]);

  const handleFollowersPress = useCallback(() => {
    if (followersHref) router.push(followersHref);
  }, [followersHref, router]);

  return (
    <View className="gap-2.5" style={styles.container}>
      {followingCount !== undefined && (
        <TouchableOpacity
          className="gap-1"
          style={styles.statItem}
          onPress={handleFollowingPress}
          disabled={!followingHref}
        >
          <Text className="text-foreground" style={styles.statNumber}>
            {formatCompactNumber(followingCount)}
          </Text>
          <Text className="text-muted-foreground" style={styles.statLabel}>
            {t('profile.following')}
          </Text>
        </TouchableOpacity>
      )}

      {followerCount !== undefined && (
        <TouchableOpacity
          className="gap-1"
          style={styles.statItem}
          onPress={handleFollowersPress}
          disabled={!followersHref}
        >
          <Text className="text-foreground" style={styles.statNumber}>
            {formatCompactNumber(followerCount)}
          </Text>
          <Text className="text-muted-foreground" style={styles.statLabel}>
            {t(accountKind === 'community' ? 'profile.members' : 'profile.followers')}
          </Text>
        </TouchableOpacity>
      )}

      <TouchableOpacity className="gap-1" style={styles.statItem} onPress={onPostsPress}>
        <Text className="text-foreground" style={styles.statNumber}>
          {formatCompactNumber(postsCount ?? 0)}
        </Text>
        <Text className="text-muted-foreground" style={styles.statLabel}>
          {t('profile.stats.posts', { count: postsCount ?? 0 })}
        </Text>
      </TouchableOpacity>

      <TouchableOpacity className="gap-1" style={styles.statItem} onPress={onRepostsPress}>
        <Text className="text-foreground" style={styles.statNumber}>
          {formatCompactNumber(repostsCount ?? 0)}
        </Text>
        <Text className="text-muted-foreground" style={styles.statLabel}>
          {t('profile.stats.reposts', { count: repostsCount ?? 0 })}
        </Text>
      </TouchableOpacity>

      {showReplies && (
        <TouchableOpacity className="gap-1" style={styles.statItem} onPress={onRepliesPress}>
          <Text className="text-foreground" style={styles.statNumber}>
            {formatCompactNumber(repliesCount ?? 0)}
          </Text>
          <Text className="text-muted-foreground" style={styles.statLabel}>
            {t('profile.stats.replies', { count: repliesCount ?? 0 })}
          </Text>
        </TouchableOpacity>
      )}

      {ethosTotal !== undefined && (
        <TouchableOpacity
          accessibilityRole="button"
          className="gap-1"
          style={styles.statItem}
          onPress={() => showTrustInfo({ score: trustScore })}
        >
          <Text className="text-foreground" style={styles.statNumber}>
            {ethosTotal === null ? '--' : formatCompactNumber(ethosTotal)}
          </Text>
          <Text className="text-muted-foreground" style={styles.statLabel}>
            {t('profile.stats.ethos')}
          </Text>
        </TouchableOpacity>
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginBottom: 12,
  },
  statItem: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  statNumber: {
    fontSize: 15,
    fontWeight: '700',
  },
  statLabel: {
    fontSize: 15,
  },
});
