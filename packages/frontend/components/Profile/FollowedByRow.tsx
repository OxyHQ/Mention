import { AccountAvatarGroup } from '@/components/ui/AccountAvatarGroup';
import { memo, useMemo } from 'react';
import { Pressable, Text } from 'react-native';
import { useRouter } from '@/lib/navigation/router';
import { useTranslation } from 'react-i18next';
import type { AvatarGroupItem } from '@oxy.so/bloom/avatar-group';
import { MEDIA_VARIANT_AVATAR } from '@mention/shared-types/post';
import { useMutualFollowers } from '@/hooks/useMutualFollowers';
import { displayNameOrHandle } from '@/utils/displayName';

interface FollowedByRowProps {
  /** Id of the profile being viewed. */
  profileId: string;
  /** Normalized handle of the profile (drives navigation to the connections screen). */
  username: string;
}

/**
 * Twitter/Instagram-style social-proof row — "Followed by Ana, Luis and N
 * others" with overlapping avatars — for the viewer's mutual followers (people
 * the viewer follows who also follow this profile).
 *
 * Renders nothing for the viewer's own profile, signed-out viewers, zero
 * mutuals, or while the first fetch is still in flight (all surfaced through
 * {@link useMutualFollowers}). Tapping the row opens the connections screen on
 * the "In common" tab.
 */
export const FollowedByRow = memo(function FollowedByRow(props: FollowedByRowProps) {
  return useFollowedByRow(props);
});

/** An empty hover footer must be null at the slot, so the card reserves no gap. */
export function useFollowedByRow({
  profileId,
  username,
  onNavigate,
  compact = false,
}: {
  profileId?: string;
  username: string;
  onNavigate?: () => void;
  compact?: boolean;
}) {
  const router = useRouter();
  const { t } = useTranslation();
  const { mutuals, total, isPending } = useMutualFollowers(profileId);

  const avatarItems = useMemo<AvatarGroupItem[]>(
    () =>
      mutuals.map((mutual) => ({
        id: mutual.id,
        uri: mutual.avatar,
        kind: mutual.kind,
        character: mutual.character,
        color: mutual.color,
        // Fall back to the handle when a mutual has no display name.
        displayName: displayNameOrHandle(mutual.name.displayName, mutual.username),
        username: mutual.username,
      })),
    [mutuals],
  );

  // No mutuals, not signed in, or own profile -> the hook returns total 0.
  // No sample yet (including the in-flight first fetch) -> nothing to show.
  if (!profileId || total <= 0 || mutuals.length === 0 || isPending) {
    return null;
  }

  const name1 = displayNameOrHandle(mutuals[0].name.displayName, mutuals[0].username);
  const name2 = mutuals[1]
    ? displayNameOrHandle(mutuals[1].name.displayName, mutuals[1].username)
    : undefined;

  let label: string;
  if (total === 1 || !name2) {
    label = t('profile.followedBy.one', {
      name1,
      defaultValue: 'Followed by {{name1}}',
    });
  } else if (total === 2) {
    label = t('profile.followedBy.two', {
      name1,
      name2,
      defaultValue: 'Followed by {{name1}} and {{name2}}',
    });
  } else {
    label = t('profile.followedBy.many', {
      name1,
      name2,
      count: total - 2,
      defaultValue: 'Followed by {{name1}}, {{name2}} and {{count}} others',
    });
  }

  return (
    <Pressable
      className={compact ? 'flex-row items-center gap-2' : 'flex-row items-center gap-2 mb-3'}
      onPress={() => {
        onNavigate?.();
        router.push(`/@${username}/in-common`);
      }}
      accessibilityRole="button"
      accessibilityLabel={label}
    >
      <AccountAvatarGroup
        items={avatarItems}
        size={20}
        max={3}
        total={total}
        variant={MEDIA_VARIANT_AVATAR}
      />
      <Text
        className={
          compact
            ? 'text-muted-foreground text-sm shrink'
            : 'text-muted-foreground text-[15px] shrink'
        }
        numberOfLines={compact ? 2 : 1}
      >
        {label}
      </Text>
    </Pressable>
  );
}
