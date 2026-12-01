import { memo, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Link, type Href } from '@/lib/navigation/router';
import { formatCompactNumber } from '@/utils/formatNumber';
import type { ProfileActivityStatsProps, ProfileStatsProps } from './types';

interface ProfileStatProps {
  label: string;
  value: string;
  href?: Href | null;
  onPress?: () => void;
  inline?: boolean;
}

function ProfileStat({ label, value, href, onPress, inline }: ProfileStatProps) {
  const [hovered, setHovered] = useState(false);
  const labelText = (
    <Text className="text-muted-foreground" style={styles.label}>
      {label}
    </Text>
  );
  const valueText = (
    <Text
      className="text-foreground"
      style={[styles.value, inline && styles.inlineValue, hovered && styles.underlined]}
    >
      {value}
    </Text>
  );
  const body = (
    <>
      {inline ? valueText : labelText}
      {inline ? labelText : valueText}
    </>
  );
  const style = inline ? styles.inlineItem : styles.item;

  if (!href && !onPress) return <View style={style}>{body}</View>;

  const trigger = (
    <Pressable
      accessibilityRole={href ? 'link' : 'button'}
      onPress={onPress}
      onHoverIn={() => setHovered(true)}
      onHoverOut={() => setHovered(false)}
      style={style}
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
    </View>
  );
});

export const ProfileActivityStats = memo(function ProfileActivityStats({
  boostsCount,
  repliesCount,
  reputationTotal,
  showReplies = true,
  onRepostsPress,
  onRepliesPress,
}: ProfileActivityStatsProps) {
  const { t } = useTranslation();

  return (
    <View style={styles.activity}>
      <ProfileStat
        label={t('profile.stats.reposts', { count: boostsCount })}
        value={formatCompactNumber(boostsCount)}
        onPress={onRepostsPress}
        inline
      />
      {showReplies && (
        <ProfileStat
          label={t('profile.stats.replies', { count: repliesCount })}
          value={formatCompactNumber(repliesCount)}
          onPress={onRepliesPress}
          inline
        />
      )}
      {reputationTotal !== undefined && reputationTotal > 0 && (
        <ProfileStat
          label={t('profile.stats.reputation')}
          value={formatCompactNumber(reputationTotal)}
          inline
        />
      )}
    </View>
  );
});

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    columnGap: 24,
    rowGap: 8,
    marginBottom: 16,
  },
  activity: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginBottom: 12,
  },
  item: {
    alignItems: 'flex-start',
    gap: 2,
  },
  inlineItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  value: {
    fontSize: 17,
    lineHeight: 21,
    fontWeight: '700',
  },
  inlineValue: {
    fontSize: 14,
    lineHeight: 18,
  },
  label: {
    fontSize: 14,
    lineHeight: 18,
  },
  underlined: {
    textDecorationLine: 'underline',
  },
});
