import { ProfileHoverCard } from '@/components/ProfileHoverCard';
import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { FollowButton } from '@/components/FollowButton';
import { AccountAvatar } from '@/components/ui/AccountAvatar';
import { PressableScale } from '@oxy.so/bloom/pressable-scale';
import * as Skeleton from '@oxy.so/bloom/skeleton';
import { Text } from '@oxy.so/bloom/typography';
import { MEDIA_VARIANT_AVATAR } from '@mention/shared-types/post';
import { getUserPlaceholderColor } from '@/utils/userPlaceholderColor';
import { useResolvedProfileIdentity, type ProfileCardData } from './ProfileCard';
import UserName from './UserName';
import { createTokenStyles } from '@oxy.so/bloom/theme';

const useTextStyles = createTokenStyles((t) => ({
  handle: { fontSize: 13, color: t.mutedForeground, textAlign: 'center' },
}));

const AVATAR_SIZE = 64;

/**
 * Two lines of bio, reserved even when there is none, so every tile in a row
 * puts its Follow button at the same height.
 */
const BIO_LINES = 2;
const BIO_LINE_HEIGHT = 18;

const IDENTITY_STYLE = StyleSheet.create({
  name: { fontSize: 15, fontWeight: '700', lineHeight: 20 },
  handle: { fontSize: 13, lineHeight: 18 },
  container: { gap: 0, alignSelf: 'stretch' },
});

const styles = StyleSheet.create({
  bio: {
    alignSelf: 'stretch',
    minHeight: BIO_LINES * BIO_LINE_HEIGHT,
    lineHeight: BIO_LINE_HEIGHT,
  },
  followButton: { alignSelf: 'stretch' },
});

interface SuggestedProfileCardProps {
  profile: ProfileCardData;
  /** Overrides the default push to the profile. */
  onPress?: () => void;
  /** Called when the viewer follows or unfollows from this tile. */
  onFollowChange?: (isFollowing: boolean) => void;
  /** Overlaid in the top-right corner (the dismiss X). */
  accessory?: ReactNode;
}

/**
 * The person tile — one suggested account as a vertical card: avatar on top,
 * name and handle, two lines of bio, a full-width Follow button. It is the card
 * X and Instagram put in their "Who to follow" rows, and the feed's suggestion
 * carousels are its surface; lists of people keep the {@link ProfileCard} row.
 *
 * It resolves its identity exactly as the row does
 * ({@link useResolvedProfileIdentity}), so an edit made in this session and the
 * "Unknown user" fallback reach both the same way.
 *
 * The Follow button and the accessory are SIBLINGS of the pressable region, not
 * descendants: on web a real `<button>` would otherwise bubble its click into
 * the tile and navigate away.
 */
export function SuggestedProfileCard({
  profile,
  onPress,
  onFollowChange,
  accessory,
}: SuggestedProfileCardProps) {
  const textStyles = useTextStyles();
  const { resolved, handle, nameLabel, press } = useResolvedProfileIdentity(profile, onPress);
  const bio = resolved.description?.trim();

  return (
    <View className="bg-card border-border flex-1 gap-3 rounded-xl border p-3">
      <PressableScale
        onPress={press}
        disabled={!press}
        accessibilityRole={press ? 'link' : undefined}
        style={{ flex: 1, alignItems: 'center', gap: 8 }}
      >
        <ProfileHoverCard username={handle} style={{ alignSelf: 'center', maxWidth: '100%' }}>
          <AccountAvatar
            account={resolved}
            source={resolved.avatar || undefined}
            size={AVATAR_SIZE}
            variant={MEDIA_VARIANT_AVATAR}
            placeholderColor={getUserPlaceholderColor(resolved)}
          />
        </ProfileHoverCard>
        <ProfileHoverCard username={handle} style={{ alignSelf: 'center', maxWidth: '100%' }}>
          <UserName
            name={nameLabel}
            handle={handle || undefined}
            trustScore={resolved.trustScore}
            accountId={resolved.id}
            isFederated={resolved.isFederated}
            kind={resolved.kind}
            isAgent={resolved.isAgent}
            isAutomated={resolved.isAutomated}
            align="center"
            style={IDENTITY_STYLE}
          />
        </ProfileHoverCard>
        <Text style={[textStyles.handle, styles.bio]} numberOfLines={BIO_LINES}>
          {bio ?? ''}
        </Text>
      </PressableScale>
      <FollowButton
        userId={resolved.id}
        username={handle || undefined}
        size="sm"
        style={styles.followButton}
        onFollowChange={onFollowChange}
      />
      {accessory}
    </View>
  );
}

/**
 * The loading placeholder for {@link SuggestedProfileCard}, with the same
 * geometry, so the row never shifts when the real tiles land.
 */
export function SuggestedProfileCardSkeleton() {
  return (
    <View className="bg-card border-border gap-3 rounded-xl border p-3">
      <View className="items-center gap-2">
        <Skeleton.Circle size={AVATAR_SIZE} />
        <Skeleton.Text style={[IDENTITY_STYLE.name, { width: 110 }]} />
        <Skeleton.Text style={[IDENTITY_STYLE.handle, { width: 80 }]} />
        <Skeleton.Col
          style={{ gap: 0, alignItems: 'center', minHeight: BIO_LINES * BIO_LINE_HEIGHT }}
        >
          <Skeleton.Text style={{ width: 130, fontSize: 13, lineHeight: BIO_LINE_HEIGHT }} />
          <Skeleton.Text style={{ width: 90, fontSize: 13, lineHeight: BIO_LINE_HEIGHT }} />
        </Skeleton.Col>
      </View>
      <Skeleton.Pill size={32} style={{ alignSelf: 'stretch' }} />
    </View>
  );
}
