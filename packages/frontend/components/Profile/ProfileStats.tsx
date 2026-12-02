import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { StatItem, StatsRow } from '@/components/StatsRow';
import { formatCompactNumber } from '@/utils/formatNumber';
import type { ProfileStatsProps } from './types';

const UNAVAILABLE_STAT = '—';

function formatCount(value?: number): string {
  return value !== undefined && Number.isFinite(value)
    ? formatCompactNumber(value)
    : UNAVAILABLE_STAT;
}

/** Keep the categories visible even when an account has missing data. */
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
  canOpenReplies = true,
  onRepostsPress,
  onRepliesPress,
}: ProfileStatsProps) {
  const { t } = useTranslation();
  const joinedYear = createdAt ? new Date(createdAt).getUTCFullYear() : NaN;

  return (
    <StatsRow testID="profile-stats">
      <StatItem
        label={t(accountKind === 'community' ? 'profile.members' : 'profile.followers')}
        value={formatCount(followerCount)}
        href={followersHref}
      />
      <StatItem
        label={t('profile.following')}
        value={formatCount(followingCount)}
        href={followingHref}
      />
      <StatItem
        label={t('profile.stats.posts', { count: postsCount ?? 0 })}
        value={formatCount(postsCount)}
        onPress={onPostsPress}
      />
      <StatItem
        label={t('profile.stats.replies', { count: repliesCount ?? 0 })}
        value={formatCount(repliesCount)}
        onPress={canOpenReplies ? onRepliesPress : undefined}
      />
      <StatItem
        label={t('profile.stats.reposts', { count: boostsCount ?? 0 })}
        value={formatCount(boostsCount)}
        onPress={onRepostsPress}
      />
      <StatItem label={t('profile.stats.reputation')} value={formatCount(reputationTotal)} />
      <StatItem
        label={t('profile.joined')}
        value={Number.isFinite(joinedYear) ? String(joinedYear) : UNAVAILABLE_STAT}
        href={aboutHref}
      />
    </StatsRow>
  );
});
