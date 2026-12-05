import type React from 'react';
import type { StyleProp, ViewStyle } from 'react-native';
import { RoomCard } from '@/components/RoomCard.bloom';
import { toElement } from '@oxy.so/bloom-language/core';

interface PostAttachmentRoomProps {
  roomId: string;
  title: string;
  status?: 'scheduled' | 'live' | 'ended';
  topic?: string;
  host?: string;
  onPress?: () => void;
  /** Layout from the row. */
  style?: StyleProp<ViewStyle>;
}

const PostAttachmentRoom: React.FC<PostAttachmentRoomProps> = ({
  roomId,
  title,
  status,
  topic,
  host,
  onPress,
  style,
}) => {
  return toElement(
    RoomCard({
      room: {
        _id: roomId,
        title,
        status: status || 'scheduled',
        topic,
        participants: [],
        host: host || '',
      },
      variant: 'compact',
      onPress,
      style,
    }),
  );
};

export default PostAttachmentRoom;
