import { memo, useCallback } from 'react';
import { View, Text, type LayoutChangeEvent } from 'react-native';
import { useTranslation } from 'react-i18next';
import { LinkifiedText } from '@/components/common/LinkifiedText';
import { ProfileActivityStats, ProfileStats } from './ProfileStats';
import { useRouter } from '@/lib/navigation/router';
import { ProfileMeta } from '@/Sources/MentionProfile/ProfileMeta.bloom';
import { ProfileLinkChips } from './ProfileLinkChips';
import { ProfileMedia } from './ProfileMedia';
import { FollowedByRow } from './FollowedByRow.bloom';
import { ProfileCommunities } from './ProfileCommunities';
import { LAYOUT } from './types';
import type { ProfileContentProps } from './types';
import { mergeBioAndProfileLinks } from '@/utils/mergeBioAndProfileLinks';
import { useAppearanceStore } from '@/stores/appearanceStore';
import { useExpandableText } from '@/hooks/useExpandableText';
import { toElement } from '@oxy.so/bloom-language/core';

/** Profile bio collapse threshold (chars) — fixed, not user-configurable; only the on/off toggle is (`collapseLongBio`). */
const BIO_COLLAPSE_CHARS = 200;

/**
 * Everything on a profile page between the identity block and the tab strip.
 *
 * Shared by both profile screens, and the sharing is the point: bio, joined
 * date, follow-graph stats, pinned media, mutual followers, links and
 * communities are the same reading of an account whoever it belongs to. What
 * differs — which header, which URL family the rows link into, whether a
 * replies stat is honest — arrives as props, so there is one implementation of
 * each row rather than one per screen.
 */
export const ProfileContent = memo(function ProfileContent({
  profileData,
  isOwnProfile,
  isPrivate,
  followingCount,
  followerCount,
  reputationTotal,
  profileHandle,
  identity,
  showReplies,
  aboutHref,
  followingHref,
  followersHref,
  onPostsPress,
  onRepostsPress,
  onRepliesPress,
  onLayout,
}: ProfileContentProps) {
  const { t } = useTranslation();
  const router = useRouter();
  // The about screen, pushed in the panel (ProfileMeta's chevron); none draws no chevron.
  const openAbout = useCallback(() => {
    if (aboutHref) router.push(aboutHref);
  }, [aboutHref, router]);
  // The block is opaque so the banner does not show through it as it scrolls
  // past — in the colour of the column, whichever that is.
  const design = profileData.design;
  const showStats = !isPrivate || isOwnProfile;
  const collapseLongBio =
    useAppearanceStore((s) => s.mySettings?.appearance?.collapseLongBio) ?? true;
  // `collapseLongBio` is passed as the reset key so toggling it in Settings
  // collapses the bio back to false instead of leaving it stuck expanded.
  const bioExpand = useExpandableText(
    profileData.bio ?? '',
    collapseLongBio ? BIO_COLLAPSE_CHARS : Infinity,
    collapseLongBio,
  );

  const handleLayout = (event: LayoutChangeEvent) => {
    onLayout?.(event.nativeEvent.layout.height);
  };

  return (
    <View
      style={{
        paddingHorizontal: LAYOUT.DEFAULT_PADDING,
        paddingBottom: LAYOUT.DEFAULT_PADDING,
      }}
      onLayout={handleLayout}
    >
      {identity}

      {showStats && (
        <ProfileStats
          followingCount={followingCount}
          followerCount={followerCount}
          accountKind={profileData.kind}
          postsCount={profileData.postsCount ?? 0}
          createdAt={profileData.createdAt}
          aboutHref={aboutHref}
          followingHref={followingHref}
          followersHref={followersHref}
          onPostsPress={onPostsPress}
        />
      )}

      {/* Bio. Not a view-layer nicety: the same text ships on the user DTO and
          federates as the actor's ActivityPub `summary`, so hiding it here would
          make the page disagree with what the rest of the network already reads
          — and with the owner's own edit form, which offers the field. For a
          channel it is also the only place the page says what it publishes. */}
      {profileData.bio && (
        <LinkifiedText
          text={bioExpand.displayText}
          className="text-foreground"
          style={{ fontSize: 15, lineHeight: 20, marginBottom: 12 }}
          suffix={
            bioExpand.isTruncated ? (
              <Text className="text-primary" onPress={bioExpand.toggle}>
                {bioExpand.isExpanded
                  ? ` ${t('common.showLess', 'Show less')}`
                  : ` ${t('profile.bio.readMore', 'Read more')}`}
              </Text>
            ) : null
          }
        />
      )}

      {/* Links as pills, under the bio (Bluesky's layout) */}
      <ProfileLinkChips
        links={mergeBioAndProfileLinks(
          profileData.linksMetadata,
          profileData.links,
          profileData.bio,
        )}
      />

      {/* Private profiles keep their public join date in the metadata row. */}
      {toElement(
        ProfileMeta({
          location: profileData.primaryLocation,
          createdAt: showStats ? undefined : profileData.createdAt,
          onAboutPress: aboutHref ? openAbout : undefined,
        }),
      )}

      {showStats && (
        <ProfileActivityStats
          boostsCount={profileData.boostsCount ?? 0}
          repliesCount={profileData.repliesCount ?? 0}
          reputationTotal={reputationTotal}
          showReplies={showReplies}
          onRepostsPress={onRepostsPress}
          onRepliesPress={onRepliesPress}
        />
      )}

      {/* Profile media — SONG branch renders here, right after the profile meta, when
          pinned (nothing renders when empty; management now lives on the Edit
          Profile screen). The PODCAST branch renders as a card at the bottom
          of the header instead (Threads-style), so it is skipped here. */}
      {(!isPrivate || isOwnProfile) && design.profileMedia?.type !== 'podcast' && (
        <ProfileMedia media={design.profileMedia ?? null} isOwnProfile={isOwnProfile} />
      )}

      {/* Social proof — mutual followers ("Followed by Ana, Luis and N others") */}
      {toElement(FollowedByRow({ profileId: profileData.id, username: profileHandle }))}

      {/* Communities */}
      {profileData.communities &&
        profileData.communities.length > 0 &&
        (!isPrivate || isOwnProfile) && (
          <ProfileCommunities communities={profileData.communities} />
        )}

      {/* Profile media — PODCAST branch renders last (the bottom of the header,
          before the posts feed), matching the Threads card placement. */}
      {(!isPrivate || isOwnProfile) && design.profileMedia?.type === 'podcast' && (
        <ProfileMedia media={design.profileMedia} isOwnProfile={isOwnProfile} />
      )}
    </View>
  );
});
