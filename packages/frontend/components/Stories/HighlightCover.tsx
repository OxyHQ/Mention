import type { ReactNode } from 'react';
import { View } from 'react-native';
import { Image } from 'expo-image';

export function HighlightCover({
  size = 68,
  image,
  background,
  children,
}: {
  size?: number;
  image?: string;
  background?: string;
  children?: ReactNode;
}) {
  const circle = { width: size, height: size, borderRadius: size / 2 };
  return (
    <View className="p-0.5 border border-border rounded-full">
      <View
        className="items-center justify-center bg-muted overflow-hidden"
        style={[circle, background ? { backgroundColor: background } : null]}
      >
        {image ? (
          <Image source={{ uri: image }} cachePolicy="memory" contentFit="cover" style={circle} />
        ) : null}
        {children}
      </View>
    </View>
  );
}
