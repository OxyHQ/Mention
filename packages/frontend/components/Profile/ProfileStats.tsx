import { memo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Link, type Href } from '@/lib/navigation/router';
import { formatCompactNumber } from '@/utils/formatNumber';
import type { ProfileStatsProps } from './types';

interface ProfileStatProps {
  label: string;
  value: string;
  href?: Href | null;
  onPress?: () => void;
}

function ProfileStat({ label, value, href, onPress }: ProfileStatProps) {
  const [hovered, setHovered] = useState(false);
  const labelText = (
    <Text className="text-muted-foreground" style={styles.label}>
      {label}
    </Text>
  );
  const valueText = (
    <Text className="text-foreground" style={[styles.value, hovered && styles.underlined]}>
      {value}
    </Text>
  );
  const body = (
    <>
      {labelText}
      {valueText}
    </>
  );
  if (!href && !onPress) return <View style={styles.item}>{body}</View>;

  const trigger = (
    <Pressable
      accessibilityRole={href ? 'link' : 'button'}
      onPress={onPress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={styles.item}
    >
      {body}
    </Pressable>
  );

  return href ? (
    <Link href={href} asChild>
      {trigger}
    </Link>
  ) : (
    trigger
  );
}

/** Unknown follow totals and registration dates are omitted. */
export const ProfileStats = memo(function ProfileStats({
  followingCount,
  followerCount,
  accountKind,
  postsCount,
  createdAt,
  aboutHref,
  followingHref,
  followersHref,
  onPostsPress,
  boostsCount,
  repliesCount,
  reputationTotal,
  showReplies = true,
  onRepostsPress,
  onRepliesPress,
}: ProfileStatsProps) {
  const { t } = useTranslation();
  const joinedYear = createdAt ? new Date(createdAt).getUTCFullYear() : NaN;

  return (
    <View style={styles.container} testID="profile-stats">
      {followerCount !== undefined && (
        <ProfileStat
          label={t(accountKind === 'community' ? 'profile.members' : 'profile.followers')}
          value={formatCompactNumber(followerCount)}
          href={followersHref}
        />
      )}
      {followingCount !== undefined && (
        <ProfileStat
          label={t('profile.following')}
          value={formatCompactNumber(followingCount)}
          href={followingHref}
        />
      )}
      <ProfileStat
        label={t('profile.stats.posts', { count: postsCount })}
        value={formatCompactNumber(postsCount)}
        onPress={onPostsPress}
      />
      {Number.isFinite(joinedYear) && (
        <ProfileStat label={t('profile.joined')} value={String(joinedYear)} href={aboutHref} />
      )}
      <ProfileStat
        label={t('profile.stats.reposts', { count: boostsCount })}
        value={formatCompactNumber(boostsCount)}
        onPress={onRepostsPress}
      />
      {showReplies && (
        <ProfileStat
          label={t('profile.stats.replies', { count: repliesCount })}
          value={formatCompactNumber(repliesCount)}
          onPress={onRepliesPress}
        />
      )}
      {reputationTotal !== undefined && reputationTotal > 0 && (
        <ProfileStat
          label={t('profile.stats.reputation')}
          value={formatCompactNumber(reputationTotal)}
        />
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: 20,
    rowGap: 8,
    marginBottom: 12,
  },
  item: {
    alignItems: 'flex-start',
    gap: 2,
  },
  value: {
    fontSize: 17,
    lineHeight: 21,
    fontWeight: '700',
  },
  label: {
    fontSize: 14,
    lineHeight: 18,
  },
  underlined: {
    textDecorationLine: 'underline',
  },
});
