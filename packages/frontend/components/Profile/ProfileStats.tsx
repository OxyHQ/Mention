import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { StatItem, StatsRow } from '@/components/StatsRow';
import { formatCompactNumber } from '@/utils/formatNumber';
import type { ProfileStatsProps } from './types';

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
    <StatsRow testID="profile-stats">
      {followerCount !== undefined && (
        <StatItem
          label={t(accountKind === 'community' ? 'profile.members' : 'profile.followers')}
          value={formatCompactNumber(followerCount)}
          href={followersHref}
        />
      )}
      {followingCount !== undefined && (
        <StatItem
          label={t('profile.following')}
          value={formatCompactNumber(followingCount)}
          href={followingHref}
        />
      )}
      <StatItem
        label={t('profile.stats.posts', { count: postsCount })}
        value={formatCompactNumber(postsCount)}
        onPress={onPostsPress}
      />
      {showReplies && (
        <StatItem
          label={t('profile.stats.replies', { count: repliesCount })}
          value={formatCompactNumber(repliesCount)}
          onPress={onRepliesPress}
        />
      )}
      <StatItem
        label={t('profile.stats.reposts', { count: boostsCount })}
        value={formatCompactNumber(boostsCount)}
        onPress={onRepostsPress}
      />
      {reputationTotal !== undefined && reputationTotal > 0 && (
        <StatItem
          label={t('profile.stats.reputation')}
          value={formatCompactNumber(reputationTotal)}
        />
      )}
      {Number.isFinite(joinedYear) && (
        <StatItem label={t('profile.joined')} value={String(joinedYear)} href={aboutHref} />
      )}
    </StatsRow>
  );
});
