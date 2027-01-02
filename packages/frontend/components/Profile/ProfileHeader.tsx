import { useScrollOffset } from '@oxy.so/bloom/layout';
import { lazy, memo, Suspense, useCallback, useEffect } from 'react';
import { View } from 'react-native';
import { useRouter } from '@/lib/navigation/router';
import Animated, {
  useDerivedValue,
  useSharedValue,
  useAnimatedStyle,
  interpolate,
  Extrapolation,
} from 'react-native-reanimated';
import { useTranslation } from 'react-i18next';
import { ZoomableAvatar } from '@/components/ZoomableAvatar';
import { LiveAvatar } from '@/components/ui/LiveAvatar';
import { MEDIA_VARIANT_AVATAR_LG } from '@mention/shared-types/post';
import { useLiveUser } from '@/stores/livePresenceStore';
import { PresenceIndicator } from '@/components/PresenceIndicator';
import { Button } from '@oxy.so/bloom/button';
import { useSurfaceFill } from '@oxy.so/bloom/styles';
import { useScreenVisible } from '@oxy.so/bloom/screen';
import { useStoryAccess } from '@/components/Stories/useStoryAccess';

import { RiLineChartLine } from '@oxy.so/bloom/icons/RiLineChartLine';
import { RiSettings3Line } from '@oxy.so/bloom/icons/RiSettings3Line';
import { preloadSettingsModal } from '@/components/settings/settingsModalChunk';
import { requestSettings } from '@/components/settings/settingsRoutes';
import { federatedFollowBridge } from './federatedFollow';
import { LAYOUT, PUBLICATION_AVATAR_RING, PUBLICATION_AVATAR_SIZE } from './types';
import { PROFILE_AVATAR_RING } from './ProfilePageHeader';
import type { ProfileHeaderProps } from './types';

const ProfileStoryRing = lazy(() => import('@/components/Stories/ProfileStoryRing'));

// Shrink the 90px header avatar toward these values as the profile scrolls. The
// same constants drive both the ZoomableAvatar (non-live) collapse and the live
// avatar's collapse wrapper so the two stay pixel-identical during scroll.
const PROFILE_AVATAR_COLLAPSE_MIN_SCALE = 0.45;
const PROFILE_AVATAR_COLLAPSE_TRANSLATE_Y = 16;

// Both layouts share the same controls. Publications center the masthead.
// Settings is an app-level action with no profile-specific dependencies.
const goSettings = () => requestSettings('/settings');
const openEditProfile = () => requestSettings('/settings/edit-profile');

export const ProfileHeader = memo(function ProfileHeader({
  username,
  avatarUri,
  galleryShareUrl,
  account,
  isOwnProfile,
  currentUsername,
  profileId,
  isFederated,
  actorUri,
  isFollowing: initialIsFollowing,
  FollowButtonComponent,
  followVerb,
  interactionActions,
  publicationIdentity,
}: ProfileHeaderProps) {
  const router = useRouter();
  const goInsights = useCallback(() => router.push('/insights'), [router]);
  const { t } = useTranslation();
  // The ring cuts the avatar out of the banner, so it is the colour of the
  // surface the summary sits on — not the theme background, which the profile
  // is not painted in.
  const surfaceFill = useSurfaceFill();
  const publication = !!publicationIdentity;
  const isChannel = account?.kind === 'channel';
  const size = publication ? PUBLICATION_AVATAR_SIZE : 90;
  const ring = publication ? PUBLICATION_AVATAR_RING : PROFILE_AVATAR_RING;
  const controls = publication
    ? 'flex-row flex-wrap justify-center items-center gap-2'
    : 'flex-row flex-wrap justify-end items-center gap-2';

  // Edit profile and Settings are the owner's two main actions here.
  const ownsProfile = Boolean(isOwnProfile && currentUsername === username);
  useEffect(() => {
    if (ownsProfile) preloadSettingsModal();
  }, [ownsProfile]);

  // Normalized 0 → 1 collapse driver for the avatar shrink, derived on the UI
  // thread from this profile's own Screen offset, so a previous route cannot
  // leave this avatar collapsed. Maps the first HEADER_HEIGHT_EXPANDED px of
  // scroll to the full shrink; clamped past that.
  const screenOffset = useScrollOffset();
  const atRest = useSharedValue(0);
  const scrollPosition = screenOffset ?? atRest;
  const avatarCollapseProgress = useDerivedValue(() =>
    interpolate(
      scrollPosition.value,
      [0, LAYOUT.HEADER_HEIGHT_EXPANDED],
      [0, 1],
      Extrapolation.CLAMP,
    ),
  );

  // When the profile owner is live, swap the zoom-to-fullscreen avatar for the
  // live-badged one (tap joins the room). The collapse-on-scroll shrink is
  // preserved by wrapping it in an animated view that mirrors ZoomableAvatar's
  // transform, so live and non-live headers behave identically while scrolling.
  const { isLive: isProfileLive } = useLiveUser(profileId);
  const { viewer, epoch } = useStoryAccess();
  const visible = useScreenVisible();
  const liveAvatarCollapseStyle = useAnimatedStyle(() => ({
    transform: [
      {
        scale: interpolate(
          avatarCollapseProgress.value,
          [0, 1],
          [1, PROFILE_AVATAR_COLLAPSE_MIN_SCALE],
          Extrapolation.CLAMP,
        ),
      },
      {
        translateY: interpolate(
          avatarCollapseProgress.value,
          [0, 1],
          [0, PROFILE_AVATAR_COLLAPSE_TRANSLATE_Y],
          Extrapolation.CLAMP,
        ),
      },
    ],
  }));

  const frame = {
    width: size,
    height: size,
    borderRadius: size / 2,
    borderWidth: ring,
    borderColor: surfaceFill,
  };
  const photo = (
    <ZoomableAvatar
      shareUrl={galleryShareUrl ?? null}
      account={account}
      source={avatarUri}
      size={size - ring * 2}
      className="bg-muted"
      style={frame}
      collapseProgress={publication ? undefined : avatarCollapseProgress}
      collapseMinScale={PROFILE_AVATAR_COLLAPSE_MIN_SCALE}
      collapseTranslateY={PROFILE_AVATAR_COLLAPSE_TRANSLATE_Y}
    />
  );
  return (
    <View
      testID={publication ? 'publication-header' : 'profile-header'}
      className={
        publication ? 'items-center mb-4 mt-3' : 'flex-row justify-between items-end mb-2.5'
      }
    >
      <View className="relative">
        {!publication && isProfileLive ? (
          <Animated.View
            className="bg-muted rounded-full"
            style={[
              { borderWidth: PROFILE_AVATAR_RING, borderColor: surfaceFill },
              liveAvatarCollapseStyle,
            ]}
          >
            <LiveAvatar
              t={t}
              account={account}
              userId={profileId}
              source={avatarUri ?? undefined}
              size={90}
              variant={MEDIA_VARIANT_AVATAR_LG}
            />
          </Animated.View>
        ) : visible && viewer && profileId && !isFederated ? (
          <Suspense fallback={photo}>
            <ProfileStoryRing
              key={JSON.stringify([viewer, epoch, profileId])}
              viewer={viewer}
              author={profileId}
              account={account}
              avatarUri={avatarUri}
              diameter={size - ring * 2}
              frameStyle={publication ? frame : [frame, liveAvatarCollapseStyle]}
            >
              {photo}
            </ProfileStoryRing>
          </Suspense>
        ) : (
          photo
        )}
        {!publication && !isChannel && !isOwnProfile && profileId && (
          <PresenceIndicator
            userId={profileId}
            size="medium"
            style={{ position: 'absolute', bottom: 4, right: 4 }}
          />
        )}
      </View>
      {publicationIdentity}
      <View className={publication ? 'w-full mt-3' : 'flex-1 min-w-0 ml-3'}>
        {ownsProfile ? (
          <View className={controls}>
            <Button appearance="subtle" tone="neutral" onPress={openEditProfile}>
              {t('profile.editProfile')}
            </Button>
            <Button.Group testID="profile-owner-actions">
              <Button
                iconOnly
                onPress={goInsights}
                accessibilityLabel="Analytics"
                leadingIcon={RiLineChartLine}
              />
              <Button
                iconOnly
                onPress={goSettings}
                accessibilityLabel="Settings"
                leadingIcon={RiSettings3Line}
              />
            </Button.Group>
          </View>
        ) : profileId ? (
          <View className={controls}>
            {interactionActions && (
              <Button.Group testID="profile-interaction-actions">{interactionActions}</Button.Group>
            )}
            {/* Seed from the profile DTO's authoritative viewer relationship so
                the button paints correctly on first render. When the DTO omits it,
                the app-root follow-store seed covers followed users. */}
            <FollowButtonComponent
              userId={profileId}
              initiallyFollowing={initialIsFollowing}
              onFollowChange={federatedFollowBridge(isFederated, actorUri)}
              username={username}
              verb={followVerb}
            />
          </View>
        ) : null}
      </View>
    </View>
  );
});
