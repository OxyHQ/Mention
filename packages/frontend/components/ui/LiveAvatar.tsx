import { useCallback } from 'react';
import type { TFunction } from 'i18next';
import type { AvatarProps } from '@oxy.so/bloom/avatar';
import { AccountAvatar } from './AccountAvatar';
import { useLiveUser } from '@/stores/livePresenceStore';
import { useRouter } from '@/lib/navigation/router';

export interface LiveAvatarProps extends AvatarProps {
  /**
   * Oxy user id of the person this avatar represents. When set AND that user is
   * currently live in a Syra room, the avatar shows Bloom's live badge and a tap
   * joins the room instead of running the default `onPress`. Omit it (or pass a
   * user who is not live) and the avatar behaves exactly like Bloom's `Avatar`.
   */
  userId?: string;
  /** Reuse the header's translator. Standalone avatars use Bloom's localized badge. */
  t?: TFunction;
}

/**
 * Bloom `Avatar` + Syra live presence. Reads this user's key of the shared
 * live-presence store ({@link useLiveUser}; one poll for the whole app, and a
 * change for another user does not re-render this avatar) and, for a live
 * `userId`, overlays Bloom's
 * live badge and routes taps to `joinLiveRoom(roomId)`; otherwise it forwards
 * `onPress` untouched so non-live avatars keep their default behavior. An
 * explicit `live` prop still wins over the derived state.
 */
export function LiveAvatar({ userId, onPress, live, liveLabel, t, ...rest }: LiveAvatarProps) {
  const router = useRouter();
  const { isLive, roomId } = useLiveUser(userId);

  const userIsLive = live ?? isLive;

  const handlePress = useCallback(() => {
    if (userIsLive && roomId) {
      router.push({
        pathname: '/live-rooms/live/[id]',
        params: { id: roomId },
      });
      return;
    }
    onPress?.();
  }, [userIsLive, roomId, onPress, router]);

  const pressable = (userIsLive && Boolean(roomId)) || Boolean(onPress);

  return (
    <AccountAvatar
      {...rest}
      live={userIsLive}
      liveLabel={
        liveLabel ??
        (userIsLive && !rest.hideLiveBadge
          ? t?.('liveRooms.liveBadge', { defaultValue: 'LIVE' })
          : undefined)
      }
      onPress={pressable ? handlePress : undefined}
    />
  );
}
