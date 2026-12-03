import { AccountAvatarGroup } from '@/components/ui/AccountAvatarGroup';
import type { AvatarIdentitySummary } from '@mention/shared-types';
import { useCallback, useMemo, type ReactNode } from 'react';
import { View, StyleSheet, TouchableOpacity } from 'react-native';
import { PressableScale } from '@oxy.so/bloom/pressable-scale';
import { Avatar } from '@oxy.so/bloom/avatar';
import { createTokenStyles } from '@oxy.so/bloom/theme';
import type { AccountAvatarGroupItem } from '@/components/ui/AccountAvatarGroup';
import { MEDIA_VARIANT_AVATAR } from '@mention/shared-types/post';
import { useAuth } from '@oxy.so/services/ui/client';
import { useRouter } from '@/lib/navigation/router';
import { Text } from '@oxy.so/bloom/typography';
import * as Skeleton from '@oxy.so/bloom/skeleton';
import { formatCompactNumber } from '@/utils/formatNumber';
import { getNormalizedUserHandle } from '@oxy.so/core';
import { profileHrefForUser } from '@/components/Profile/profileRoute';
import { ProfileHoverCard } from '@/components/ProfileHoverCard';
import type { StarterPackSummary } from '@/services/starterPacksService';

export interface StarterPackCardData {
  id: string;
  name: string;
  description?: string;
  avatar?: string | null;
  creator?: {
    id?: string;
    username: string;
    displayName?: string;
    avatar?: string;
  };
  memberCount: number;
  useCount: number;
  /** Avatar URIs for the responsive avatar stack */
  memberAvatars?: string[];
  memberProfiles?: AvatarIdentitySummary[];
}

/** The stable id of a pack as the API returns it (`id`, or a legacy `_id`). */
export function starterPackId(pack: StarterPackSummary): string {
  return String(pack.id || pack._id || '');
}

/** What every list of packs hands {@link StarterPackCard}. */
export function starterPackCardData(pack: StarterPackSummary): StarterPackCardData {
  const memberCount = pack.memberCount ?? (pack.memberOxyUserIds ?? []).length;
  return {
    id: starterPackId(pack),
    name: pack.name || 'Untitled Pack',
    description: pack.description,
    avatar: pack.avatar,
    creator: pack.creator,
    memberCount,
    useCount: pack.useCount ?? 0,
    memberAvatars: pack.memberAvatars ?? [],
    memberProfiles: pack.memberProfiles,
  };
}

interface StarterPackCardProps {
  pack: StarterPackCardData;
  onPress?: () => void;
  /** Hide description (compact variant for notifications) */
  noDescription?: boolean;
  /** An action below the pack details (e.g. a Follow-all button). */
  footer?: ReactNode;
}

const MAX_ROW_AVATARS = 4;
const PACK_AVATAR_SIZE = 40;

const useRowStyles = createTokenStyles((t) => ({
  separator: { borderBottomWidth: 1, borderColor: t.border },
  quiet: { color: t.mutedForeground },
}));

export function StarterPackCard({ pack, onPress, noDescription, footer }: StarterPackCardProps) {
  const router = useRouter();
  const rowStyles = useRowStyles();
  const { user } = useAuth();

  const isOwner = pack.creator?.id ? pack.creator.id === user?.id : false;

  // One handle for the byline's link and its hover preview.
  const creatorHandle = useMemo(
    () => getNormalizedUserHandle({ username: pack.creator?.username }) ?? undefined,
    [pack.creator?.username],
  );

  const handleCreatorPress = useCallback(() => {
    const href = profileHrefForUser({ username: pack.creator?.username });
    if (href && !isOwner) {
      router.push(href);
    }
  }, [pack.creator?.username, isOwner, router]);

  const accessibilityLabel = useMemo(() => {
    const parts = [pack.name];
    if (pack.creator) {
      parts.push(isOwner ? 'starter pack by you' : `starter pack by @${pack.creator.username}`);
    }
    parts.push(`${pack.memberCount} ${pack.memberCount === 1 ? 'account' : 'accounts'}`);
    if (pack.useCount > 0) {
      parts.push(`used by ${pack.useCount} ${pack.useCount === 1 ? 'person' : 'people'}`);
    }
    return parts.join(', ');
  }, [pack.name, pack.creator, pack.memberCount, pack.useCount, isOwner]);

  const avatarItems = useMemo<AccountAvatarGroupItem[]>(() => {
    if (pack.memberProfiles?.length) {
      return pack.memberProfiles.slice(0, MAX_ROW_AVATARS).map((profile) => ({
        id: profile.id,
        kind: profile.kind,
        character: profile.character,
        color: profile.color,
        uri: profile.avatar,
        displayName: profile.name?.displayName,
        username: getNormalizedUserHandle(profile) ?? undefined,
      }));
    }
    if (pack.memberAvatars?.length) {
      return pack.memberAvatars.slice(0, MAX_ROW_AVATARS).map((uri, index) => ({
        id: `${pack.id}-avatar-${index}`,
        uri,
      }));
    }
    return [];
  }, [pack.memberAvatars, pack.memberProfiles, pack.id]);

  const byline = pack.creator
    ? isOwner
      ? 'Starter pack by you'
      : `Starter pack by @${pack.creator.username}`
    : undefined;
  const memberLabel = `${formatCompactNumber(pack.memberCount)} ${pack.memberCount === 1 ? 'account' : 'accounts'}`;

  return (
    <View style={rowStyles.separator}>
      <PressableScale
        onPress={onPress}
        style={styles.row}
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel}
        testID={`starterpack-${pack.id}`}
      >
        {pack.avatar ? (
          <Avatar
            testID="starter-pack-avatar"
            source={pack.avatar}
            size={PACK_AVATAR_SIZE}
            variant={MEDIA_VARIANT_AVATAR}
          />
        ) : avatarItems.length > 0 ? (
          <AccountAvatarGroup
            testID="starter-pack-avatars"
            items={avatarItems}
            layout="conversation"
            overflow="count"
            size={PACK_AVATAR_SIZE}
            max={MAX_ROW_AVATARS}
            total={pack.memberCount}
            variant={MEDIA_VARIANT_AVATAR}
            showInitials
          />
        ) : null}
        <View style={styles.details}>
          <Text variant="body-semibold" style={styles.title} numberOfLines={2}>
            {pack.name}
          </Text>
          {byline && (
            <ProfileHoverCard username={isOwner ? undefined : creatorHandle}>
              <TouchableOpacity
                onPress={handleCreatorPress}
                disabled={isOwner}
                activeOpacity={0.6}
                hitSlop={{ top: 4, bottom: 4, left: 0, right: 0 }}
              >
                <Text variant="body-regular" style={rowStyles.quiet} numberOfLines={1}>
                  {byline}
                </Text>
              </TouchableOpacity>
            </ProfileHoverCard>
          )}
          {!noDescription && pack.description ? (
            <Text variant="body-regular" style={rowStyles.quiet} numberOfLines={2}>
              {pack.description}
            </Text>
          ) : null}
          <Text variant="body-2-medium" style={rowStyles.quiet}>
            {memberLabel}
            {pack.useCount > 0
              ? ` · Used by ${formatCompactNumber(pack.useCount)} ${pack.useCount === 1 ? 'person' : 'people'}`
              : ''}
          </Text>
        </View>
      </PressableScale>
      {footer && <View style={styles.footer}>{footer}</View>}
    </View>
  );
}

export function StarterPackCardSkeleton() {
  const rowStyles = useRowStyles();
  return (
    <Skeleton.Region testID="starter-pack-skeleton" style={[styles.row, rowStyles.separator]}>
      <Skeleton.Circle size={PACK_AVATAR_SIZE} />
      <View style={styles.skeletonDetails}>
        <Skeleton.Box width="65%" height={16} borderRadius={4} />
        <Skeleton.Box width="45%" height={12} borderRadius={4} />
        <Skeleton.Box width="80%" height={14} borderRadius={4} />
        <Skeleton.Box width={90} height={12} borderRadius={4} />
      </View>
    </Skeleton.Region>
  );
}

const styles = StyleSheet.create({
  row: { width: '100%', padding: 12, flexDirection: 'row', alignItems: 'flex-start', gap: 12 },
  title: { fontSize: 16, lineHeight: 20 },
  details: { flex: 1, minWidth: 0, gap: 4 },
  skeletonDetails: { flex: 1, minWidth: 0, gap: 7 },
  footer: { paddingStart: 64, paddingEnd: 12, paddingBottom: 12 },
});
