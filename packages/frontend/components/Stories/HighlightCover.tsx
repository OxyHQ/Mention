import type { ReactNode } from 'react';
import { View } from 'react-native';
import { Image } from 'expo-image';
import { StoryRing } from '@oxy.so/bloom/chat-indicators';

export function HighlightCover({
  storyId,
  size = 68,
  image,
  background,
  children,
}: {
  storyId?: string;
  size?: number;
  image?: string;
  background?: string;
  children?: ReactNode;
}) {
  const circle = { width: size, height: size, borderRadius: size / 2 };
  return (
    <StoryRing storyId={storyId} state="seen" size={size} thickness={1} gap={2}>
      <View
        className="items-center justify-center bg-muted overflow-hidden"
        style={[circle, background ? { backgroundColor: background } : null]}
      >
        {image ? (
          <Image source={{ uri: image }} cachePolicy="memory" contentFit="cover" style={circle} />
        ) : null}
        {children}
      </View>
    </StoryRing>
  );
}
