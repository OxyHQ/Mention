import { MEDIA_VARIANT_AVATAR_LG } from '@mention/shared-types/post';
import { resolveProfileColor } from '@oxy.so/bloom/color-presets';
import { HoverCardContent } from '@oxy.so/bloom/hover-card';
import { BloomColorScope, useTheme } from '@oxy.so/bloom/theme';
import { UserHoverCard } from '@oxy.so/bloom/user-hover-card';
import { getNormalizedUserHandle, OXY_CLOUD_URL } from '@oxy.so/core';
import { useAuth } from '@oxy.so/services/ui/client';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';

import { AccountBadge } from '@/components/AccountBadge';
import { FollowButton } from '@/components/FollowButton';
import { useFollowedByRow } from '@/components/Profile/FollowedByRow';
import { ProfileChatButton } from '@/components/Profile/ProfileChatButton';
import { federatedFollowBridge } from '@/components/Profile/federatedFollow';
import { profileHrefForUser } from '@/components/Profile/profileRoute';
import { isProfilePrivate, viewerOwnsProfile } from '@/components/Profile/profileViewer';
import { followVerbForAccountKind } from '@/components/Profile/types';
import { AccountTrustBadge } from '@/components/Trust/AccountTrustBadge';
import { LinkifiedText } from '@/components/common/LinkifiedText';
import { useProfileData, type ProfileData } from '@/hooks/useProfileData';
import { useSupervisionState } from '@/hooks/useSupervisionState';
import { useRouter } from '@/lib/navigation/router';
import { formatCompactNumber } from '@/utils/formatNumber';
import { MutedButton } from './MutedButton';

interface PreviewProps {
  username: string;
  onNavigate: () => void;
}

export default function ProfilePreview(props: PreviewProps) {
  const { data, loading, layoutPending, notFound } = useProfileData(props.username);
  const profile = loading ? null : data;
  return (
    <BloomColorScope {...resolveProfileColor(profile?.design.color)} asChild>
      <HoverCardContent label={props.username} padded={false}>
        <Person
          {...props}
          profile={profile}
          loading={loading}
          layoutPending={layoutPending}
          notFound={notFound}
        />
      </HoverCardContent>
    </BloomColorScope>
  );
}

function Person({
  username,
  onNavigate,
  profile,
  loading,
  layoutPending,
  notFound,
}: PreviewProps & {
  profile: ProfileData | null;
  loading: boolean;
  layoutPending: boolean;
  notFound: boolean;
}) {
  const { t } = useTranslation();
  const router = useRouter();
  const { isDark } = useTheme();
  const { user, canUsePrivateApi } = useAuth();
  const { supervised, ready } = useSupervisionState();
  const handle = getNormalizedUserHandle(profile) || username;
  const own = viewerOwnsProfile(profile, user?.id, !!profile?.isFederated);
  const visible = ready && !supervised && !profile?.isBlocked && !profile?.isBlockedBy;
  const canInteract = visible && !!profile?.id && !own;
  const privateActions = canInteract && canUsePrivateApi && !!user?.id;
  const showCounts = visible && !layoutPending && (own || !isProfilePrivate(profile));

  const followedBy = useFollowedByRow({
    profileId: privateActions ? profile.id : undefined,
    username: handle,
    onNavigate,
    compact: true,
  });
  const open = (list?: 'following' | 'followers') => {
    const href = profileHrefForUser({ username: handle }, list);
    if (!href) return;
    onNavigate();
    router.push(href);
  };

  if (!profile) {
    return (
      <UserHoverCard
        testID="profile-hover"
        displayName={username}
        cover=""
        loading={loading}
        bio={loading ? undefined : t(notFound ? 'profile.notFound.title' : 'profile.loadFailed')}
        onPressProfile={loading ? undefined : () => open()}
        animateIn={false}
      />
    );
  }

  const stats = [];
  if (showCounts && profile.followingCount !== undefined) {
    stats.push({
      label: t('profile.following'),
      value: formatCompactNumber(profile.followingCount),
      onPress: () => open('following'),
    });
  }
  if (showCounts && profile.followersCount !== undefined) {
    stats.push({
      label: t(profile.kind === 'community' ? 'profile.members' : 'profile.followers'),
      value: formatCompactNumber(profile.followersCount),
      onPress: () => open('followers'),
    });
  }
  const { bannerUrl, bannerDarkUrl } = profile.design;
  const banner = (isDark && bannerDarkUrl ? bannerDarkUrl : bannerUrl) || '';
  // The public design DTO supplies a final Oxy URL at the full-header rung.
  // Leave unrelated and signed addresses alone.
  const cover = banner.startsWith(`${OXY_CLOUD_URL}/`)
    ? banner.replace(/\?variant=w1280$/, '?variant=w640')
    : banner;

  return (
    <UserHoverCard
      animateIn={false}
      testID="profile-hover"
      cover={cover}
      coverVariant="w640"
      avatar={profile.design.avatar || profile.avatar}
      variant={MEDIA_VARIANT_AVATAR_LG}
      displayName={profile.design.displayName.trim() || handle}
      username={handle}
      onPressProfile={() => open()}
      badge={
        <>
          <AccountTrustBadge
            score={profile.trustScore}
            accountId={profile.id}
            size={16}
            interactive={false}
          />
          <AccountBadge isFederated={profile.isFederated} kind={profile.kind} size={16} />
        </>
      }
      bio={
        visible && profile.bio?.trim() ? (
          <LinkifiedText
            text={profile.bio}
            className="text-foreground text-[15px] leading-5"
            numberOfLines={3}
            disableHoverCard
            onOpenLink={onNavigate}
          />
        ) : undefined
      }
      stats={stats}
      action={
        canInteract ? (
          <View className="flex-row items-center gap-1">
            {privateActions ? (
              <MutedButton key={profile.id} profileId={profile.id} handle={handle} />
            ) : null}
            <ProfileChatButton profile={profile} compact handle={handle} onNavigate={onNavigate} />
            <FollowButton
              userId={profile.id}
              username={handle}
              initiallyFollowing={profile.isFollowing}
              verb={followVerbForAccountKind(profile.kind)}
              size="sm"
              onFollowChange={federatedFollowBridge(profile.isFederated, profile.actorUri)}
            />
          </View>
        ) : undefined
      }
      footer={followedBy}
    />
  );
}
