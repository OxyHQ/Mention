import type { AvatarIdentitySummary } from '@mention/shared-types';
import { getNormalizedUserHandle } from '@oxy.so/core';
import type { AccountAvatarGroupItem } from './AccountAvatarGroup';

/** An identity can have a character and no URL. Only older responses need photo fallbacks. */
export function memberAvatarItems(
  id: string,
  profiles?: readonly AvatarIdentitySummary[],
  avatars?: readonly string[],
): AccountAvatarGroupItem[] {
  if (profiles) {
    return profiles.map((profile) => ({
      id: profile.id,
      kind: profile.kind,
      character: profile.character,
      color: profile.color,
      uri: profile.avatar,
      displayName: profile.name?.displayName,
      username: getNormalizedUserHandle(profile) ?? undefined,
    }));
  }
  return (avatars ?? []).map((uri, index) => ({ id: `${id}-avatar-${index}`, uri }));
}
