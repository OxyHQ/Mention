import { useEffect } from 'react';
import { View } from 'react-native';
import { useRouter, useLocalSearchParams } from '@/lib/navigation/router';

import { useLiveRoom } from '@/context/LiveRoomContext';
import { roomsService } from '@/lib/syraApi';

/**
 * Deep link redirect (and where a tap on a live avatar lands): when navigating to
 * /live-rooms/live/[id], open the live room bottom sheet and go back to the
 * live-rooms list. A station that plays straight from its own stream has no
 * LiveKit room to join: its screen, with the player, is the destination.
 */
export default function LiveRoomRedirect() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { joinLiveRoom } = useLiveRoom();

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    void roomsService.getRoom(id).then((room) => {
      if (cancelled) return;
      if (room?.radio?.playback === 'direct') {
        router.replace(`/live-rooms/${id}`);
        return;
      }
      joinLiveRoom(id);
      router.replace('/live-rooms');
    });
    return () => {
      cancelled = true;
    };
  }, [id, joinLiveRoom, router]);

  return <View />;
}
