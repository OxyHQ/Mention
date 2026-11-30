import { memo, useCallback } from 'react';
import { useRouter } from '@/lib/navigation/router';
import { useTranslation } from 'react-i18next';
import { formatCompactNumber } from '@/utils/formatNumber';
import type { ProfileStatsProps } from './types';

import { Embed, HStack, RawText, toElement } from '@oxy.so/bloom-language';

/**
 * Profile statistics component
 * Displays following, followers, posts, boosts, and replies counts with navigation.
 * A follow-graph count that is `undefined` is unknown and its stat is omitted.
 * The reputation stat is drawn only for a positive total: zero, private, federated
 * and loading are all "nothing to show", never a placeholder that reads as bad standing.
 */
export const ProfileStats = memo(function ProfileStats({
  followingCount,
  followerCount,
  accountKind,
  postsCount,
  boostsCount: repostsCount,
  repliesCount,
  reputationTotal,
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

  return toElement(HStack(followingCount !== undefined ? HStack(RawText(formatCompactNumber(followingCount)).foreground('foreground').weight('bold').font('md'), RawText(t('profile.following')).foreground('muted').font('md')).spacing('xs').align('center').onPress(handleFollowingPress).disabled(!followingHref).pressFade() : null, followerCount !== undefined ? HStack(RawText(formatCompactNumber(followerCount)).foreground('foreground').weight('bold').font('md'), RawText(t(accountKind === 'community' ? 'profile.members' : 'profile.followers')).foreground('muted').font('md')).spacing('xs').align('center').onPress(handleFollowersPress).disabled(!followersHref).pressFade() : null, HStack(RawText(formatCompactNumber(postsCount ?? 0)).foreground('foreground').weight('bold').font('md'), RawText(t('profile.stats.posts', { count: postsCount ?? 0 })).foreground('muted').font('md')).spacing('xs').align('center').onPress(onPostsPress).pressFade(), HStack(RawText(formatCompactNumber(repostsCount ?? 0)).foreground('foreground').weight('bold').font('md'), RawText(t('profile.stats.reposts', { count: repostsCount ?? 0 })).foreground('muted').font('md')).spacing('xs').align('center').onPress(onRepostsPress).pressFade(), Embed(showReplies && (
    toElement(HStack(RawText(formatCompactNumber(repliesCount ?? 0)).foreground('foreground').weight('bold').font('md'), RawText(t('profile.stats.replies', { count: repliesCount ?? 0 })).foreground('muted').font('md')).spacing('xs').align('center').onPress(onRepliesPress).pressFade())
  )), reputationTotal !== undefined && reputationTotal > 0 ? HStack(RawText(formatCompactNumber(reputationTotal)).foreground('foreground').weight('bold').font('md'), RawText(t('profile.stats.reputation')).foreground('muted').font('md')).spacing('xs').align('center') : null).spacing('10').wrap().margin('bottom', 'md'));
});
