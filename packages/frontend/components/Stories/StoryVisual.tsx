import { lazy, Suspense } from 'react';
import { Image } from 'expo-image';
import type { StoryLayer } from '@mention/shared-types/story';
import { OXY_CLOUD_URL } from '@oxy.so/core';
import { usePrefersReducedMotion } from '@oxy.so/bloom/hooks';
import { Sticker } from '@oxy.so/bloom/sticker';

const VideoPlayer = lazy(() => import('@/components/common/VideoPlayer'));
const gif = { width: 140, height: 140, backgroundColor: 'transparent' };

type Props = { layer: StoryLayer; paused: boolean };

function Gif({ layer, paused }: Props) {
  const reduced = usePrefersReducedMotion();
  const poster = layer.image && (
    <Image source={{ uri: layer.image }} contentFit="contain" cachePolicy="memory" style={gif} />
  );
  return !reduced && layer.videoUrl ? (
    <Suspense fallback={poster}>
      <VideoPlayer
        key={layer.videoUrl}
        gif
        src={layer.videoUrl}
        concealed={paused}
        style={gif}
        contentFit="contain"
      />
    </Suspense>
  ) : (
    poster
  );
}

// The app owns playback and trusts catalogue animations only. Third-party
// artwork keeps its still rather than loading a remote animation.
export function StoryAsset({ layer, paused }: Props) {
  if (layer.kind === 'gif') return <Gif layer={layer} paused={paused} />;
  if (!layer.image) return null;
  return (
    <Sticker
      fallback={layer.image}
      size={96}
      paused={paused}
      accessibilityLabel={layer.text}
      animation={layer.url?.startsWith(`${OXY_CLOUD_URL}/`) ? layer.url : undefined}
    />
  );
}
