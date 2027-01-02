import { Image } from 'expo-image';
import { lazy, Suspense } from 'react';
import { StyleSheet, View } from 'react-native';
import type { VideoPlayerProps } from './VideoPlayer';

// Sharing a static player import between the feed, editor and Watch makes
// Metro send the player even when the current page contains no videos.
const VideoPlayer = lazy(() => import('./VideoPlayer'));

export default function VideoPlayerSlot(props: VideoPlayerProps) {
  const { style, poster, contentFit = 'contain', concealed } = props;
  return (
    <Suspense
      fallback={
        <View style={style}>
          {poster && !concealed ? (
            <Image source={poster} contentFit={contentFit} style={StyleSheet.absoluteFill} />
          ) : null}
        </View>
      }
    >
      <VideoPlayer {...props} />
    </Suspense>
  );
}
