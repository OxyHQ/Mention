import { useCallback } from 'react';
import { View } from 'react-native';
import { useRouter } from '@/lib/navigation/router';
import { useTranslation } from 'react-i18next';
import { HoverCardContent } from '@oxy.so/bloom/hover-card';
import { UserHoverCard } from '@oxy.so/bloom/user-hover-card';
import { ActivityHeatmap } from '@oxy.so/bloom/activity-heatmap';
import { BloomColorScope } from '@oxy.so/bloom/theme';
import { Muted } from '@oxy.so/bloom/typography';
import { FollowButton } from '@/components/FollowButton';
import { MEDIA_VARIANT_AVATAR_LG } from '@mention/shared-types/post';
import { profileHrefForUser } from '@/components/Profile/profileRoute';
import { useFederatedFollowSync } from '@/components/Profile/hooks/useFederatedFollowSync';
import { AccountBadge } from '@/components/AccountBadge';
import { TrustBadge } from '@oxy.so/bloom/trust-badge';
import { useProfileData } from '@/hooks/useProfileData';
import { resolveProfileColor } from '@oxy.so/bloom/color-presets';
import { usePostActivity } from '@/hooks/usePostActivity';
import { formatCompactNumber } from '@/utils/formatNumber';
import { formatDateInput } from '@/utils/dateUtils';
import { trustLevelOf } from '@/utils/trustLevel';

/**
 * The open hover card's content (web): the person, the follow action and the
 * activity graph. Web only: its own chunk, loaded by `./index.web` when a hover-capable
 * page is idle, so the card's pieces (Bloom's user card and activity heatmap,
 * the activity read) are not startup JavaScript.
 */
export default function ProfilePreview({
  username,
  onNavigate,
}: {
  username: string;
  onNavigate: () => void;
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const { data: profile, loading } = useProfileData(username);

  // Following from the card has to reach the ActivityPub layer too, exactly as
  // it does from the profile screen.
  useFederatedFollowSync(profile?.id, profile?.isFederated, profile?.actorUri);
  // Empty while loading, for private profiles and for federated actors with no
  // local posts — the footer is then omitted rather than drawn empty.
  const activity = usePostActivity(profile?.id);

  const handlePressProfile = useCallback(() => {
    const href = profileHrefForUser({
      username: profile?.username || username,
      instance: profile?.instance,
      isFederated: profile?.isFederated,
    });
    onNavigate();
    if (href) router.push(href);
  }, [onNavigate, router, username, profile?.username, profile?.instance, profile?.isFederated]);

  // The card is a small piece of that profile, so it wears the profile's own
  // colour, including the floating surface (see `resolveProfileColor`).
  // asChild carries the scoped CSS variables onto the portaled panel.
  const profileColor = resolveProfileColor(profile?.design?.color);

  return (
    <BloomColorScope {...profileColor} asChild>
      <HoverCardContent label={username}>
        <UserHoverCard
          loading={!profile || loading}
          avatar={profile?.design.avatar || profile?.avatar}
          variant={MEDIA_VARIANT_AVATAR_LG}
          displayName={profile?.design.displayName?.trim() || username}
          username={profile?.username || username}
          badge={
            profile ? (
              <>
                {/* Inert, like the fediverse marker: the card's own tap goes to the profile. */}
                <TrustBadge level={trustLevelOf(profile) ?? 0} size="xs" />
                <AccountBadge isFederated={profile.isFederated} kind={profile.kind} size={13} />
              </>
            ) : undefined
          }
          bio={profile?.bio || undefined}
          stats={
            profile
              ? [
                  {
                    label: t('profile.followers', { defaultValue: 'Followers' }),
                    value: formatCompactNumber(profile.followersCount ?? 0),
                  },
                  {
                    label: t('profile.following', { defaultValue: 'Following' }),
                    value: formatCompactNumber(profile.followingCount ?? 0),
                  },
                ]
              : undefined
          }
          action={
            profile?.id ? (
              <FollowButton userId={profile.id} username={profile.username || username} size="sm" />
            ) : undefined
          }
          onPressProfile={handlePressProfile}
          footer={
            activity.length > 0 ? (
              <View style={{ gap: 4 }}>
                <Muted>{t('profile.activity', { defaultValue: 'Activity' })}</Muted>
                {/* 119 days is 18 columns at 11px + 3px gaps: 249px, inside the
                    card's 256px content width. */}
                <ActivityHeatmap
                  data={activity}
                  endDate={formatDateInput(new Date())}
                  numDays={119}
                  cellSize={11}
                  gap={3}
                />
              </View>
            ) : undefined
          }
        />
      </HoverCardContent>
    </BloomColorScope>
  );
}
