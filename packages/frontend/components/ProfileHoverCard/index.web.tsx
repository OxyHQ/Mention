import { AccountTrustBadge } from '@/components/Trust/AccountTrustBadge';
import type React from 'react';
import { lazy, Suspense, useCallback, useState } from 'react';
import { View } from 'react-native';
import { useRouter } from '@/lib/navigation/router';
import { useTranslation } from 'react-i18next';
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@oxy.so/bloom/hover-card';
import { UserHoverCard } from '@oxy.so/bloom/user-hover-card';
import * as Skeleton from '@oxy.so/bloom/skeleton';
import { BloomColorScope } from '@oxy.so/bloom/theme';
import { Muted } from '@oxy.so/bloom/typography';
import { FollowButton } from '@/components/FollowButton';
import { ProfileChatButton } from '@/components/Profile/ProfileChatButton';
import { MEDIA_VARIANT_AVATAR_LG } from '@mention/shared-types/post';
import { profileHrefForUser } from '@/components/Profile/profileRoute';
import { useFederatedFollowSync } from '@/components/Profile/hooks/useFederatedFollowSync';
import { AccountBadge } from '@/components/AccountBadge';
import { useProfileData } from '@/hooks/useProfileData';
import { resolveProfileColor } from '@oxy.so/bloom/color-presets';
import { usePostActivity } from '@/hooks/usePostActivity';
import { formatCompactNumber } from '@/utils/formatNumber';
import { formatDateInput } from '@/utils/dateUtils';
import type { ProfileHoverCardProps } from './types';

// The profile itself opens immediately. Only a populated activity footer
// needs the chart, after the hover and the visibility-aware activity read.
const ActivityHeatmap = lazy(() =>
  import('@oxy.so/bloom/activity-heatmap').then((module) => ({ default: module.ActivityHeatmap })),
);

/**
 * A profile preview on hover. Bloom owns WHEN and WHERE it appears (`HoverCard`:
 * the open/close delays, the bridge onto the card, placement, Escape and outside
 * presses, touch pointers ignored) and HOW it looks (`UserHoverCard`); this file
 * only supplies the person — the profile, the follow action and the activity graph.
 */

// A device with no hovering pointer can never open the card (Bloom ignores touch
// pointers), so it gets the bare target instead of a trigger per name and mention.
// `any-hover`, not `ontouchstart`: a touch laptop with a mouse still hovers.
const CAN_HOVER =
  typeof window !== 'undefined' && window.matchMedia?.('(any-hover: hover)').matches === true;

export function ProfileHoverCard({ username, disable, style, children }: ProfileHoverCardProps) {
  // No handle ⇒ nothing to preview (degraded author): render the target alone.
  if (!username || disable || !CAN_HOVER) {
    return children as React.ReactElement;
  }
  return (
    <ProfileHoverCardLive username={username} style={style}>
      {children}
    </ProfileHoverCardLive>
  );
}

function ProfileHoverCardLive({
  username,
  style,
  children,
}: Pick<ProfileHoverCardProps, 'style' | 'children'> & { username: string }) {
  const [open, setOpen] = useState(false);
  // The content — Bloom's floating panel with its anchor tracking and animation
  // hooks — mounts on the first open and stays for the close animation. A closed
  // panel renders nothing yet still runs those hooks, once per name and mention
  // in a feed that almost never opens a card.
  const [armed, setArmed] = useState(false);
  const onOpenChange = useCallback((next: boolean) => {
    setOpen(next);
    if (next) setArmed(true);
  }, []);
  const close = useCallback(() => setOpen(false), []);

  return (
    <HoverCard open={open} onOpenChange={onOpenChange}>
      <HoverCardTrigger style={style}>{children}</HoverCardTrigger>
      {armed ? <ProfilePreview username={username} onNavigate={close} /> : null}
    </HoverCard>
  );
}

function ProfilePreview({ username, onNavigate }: { username: string; onNavigate: () => void }) {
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
                <AccountTrustBadge score={profile.trustScore} accountId={profile.id} size={13} />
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
              <View className="flex-row items-center gap-1">
                <ProfileChatButton
                  profile={profile}
                  handle={profile.username || username}
                  compact
                  onNavigate={onNavigate}
                />
                <FollowButton
                  userId={profile.id}
                  username={profile.username || username}
                  size="sm"
                />
              </View>
            ) : undefined
          }
          onPressProfile={handlePressProfile}
          footer={
            activity.length > 0 ? (
              <View style={{ gap: 4 }}>
                <Muted>{t('profile.activity', { defaultValue: 'Activity' })}</Muted>
                {/* 119 days is 18 columns at 11px + 3px gaps: 249px, inside the
                    card's 256px content width. */}
                <Suspense
                  fallback={
                    <Skeleton.Region
                      testID="profile-hover-activity-loading"
                      style={{ alignSelf: 'flex-start' }}
                    >
                      {/* Bloom's 16px month row above 7 cells and 6 gaps. */}
                      <Skeleton.Box width={249} height={16 + 7 * 11 + 6 * 3} />
                    </Skeleton.Region>
                  }
                >
                  <ActivityHeatmap
                    testID="profile-hover-activity"
                    data={activity}
                    endDate={formatDateInput(new Date())}
                    numDays={119}
                    cellSize={11}
                    gap={3}
                  />
                </Suspense>
              </View>
            ) : undefined
          }
        />
      </HoverCardContent>
    </BloomColorScope>
  );
}
