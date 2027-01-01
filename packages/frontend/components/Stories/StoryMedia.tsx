import { type ComponentRef, useEffect, useId, useRef, useState } from 'react';
import { Pressable, StyleSheet, View, Text } from 'react-native';
import type { StoryLayer } from '@mention/shared-types/story';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { useEventListener } from 'expo';
import { useVideoPlayer } from 'expo-video';
import { useTranslation } from 'react-i18next';
import { setVideoPlayerSetting } from '@/lib/videoPlayerSettings';
import { useVideoPlayback, useVideoPlaybackControl } from '@oxy.so/bloom/video-playback';
import { PlaybackVideoView } from '@/components/common/PlaybackVideoView';
import { needsJsHlsDecoder } from '@/lib/hlsPlayback';
import { videoSourceFor } from '@/utils/videoSource';
import { storyContent, type StoryFrame } from './tray';
import { storyLink, type StoryLink } from './storyLink';

interface MediaProps {
  separateLayers?: boolean;
  item: StoryFrame;
  paused: boolean;
  muted: boolean;
  failed: boolean;
  onReady: () => void;
  onError: () => void;
  onProgress: (value: number) => void;
  onEnd: () => void;
}

function StoryMovie({
  url,
  poster,
  item,
  paused,
  muted,
  onReady,
  onError,
  onProgress,
  onEnd,
}: MediaProps & { url: string; poster?: string }) {
  const id = useId();
  const target = useRef<ComponentRef<typeof View>>(null);
  const { shouldPlay, claimActive } = useVideoPlayback({ id, target });
  const [source] = useState(() => (needsJsHlsDecoder(url) ? null : videoSourceFor(url)));
  const player = useVideoPlayer(source, (instance) => {
    instance.loop = false;
    instance.muted = muted;
    instance.timeUpdateEventInterval = 0.1;
  });
  useEffect(() => {
    setVideoPlayerSetting(player, 'muted', muted);
  }, [player, muted]);
  useEffect(() => {
    if (!paused) claimActive();
  }, [paused, claimActive]);
  useEventListener(player, 'statusChange', ({ status }) => {
    if (status === 'error') onError();
  });
  useEventListener(player, 'playToEnd', onEnd);
  useEventListener(player, 'timeUpdate', ({ currentTime }) => {
    const duration = item.duration || player.duration;
    if (duration > 0) onProgress(Math.min(1, currentTime / duration));
    if (item.duration && currentTime >= item.duration) onEnd();
  });
  const frame = useVideoPlaybackControl(player, shouldPlay && !paused);
  useEffect(() => {
    if (frame) onReady();
  }, [frame, onReady]);
  return (
    <View ref={target} style={StyleSheet.absoluteFill} collapsable={false}>
      <PlaybackVideoView
        player={player}
        source={url}
        contentFit={item.fit}
        style={StyleSheet.absoluteFill}
        nativeControls={false}
        surfaceType="textureView"
        onSourceError={onError}
        onFirstFrameRender={onReady}
      />
      {!frame && poster && (
        <Image
          source={{ uri: poster }}
          cachePolicy="memory"
          contentFit={item.fit}
          style={StyleSheet.absoluteFill}
        />
      )}
    </View>
  );
}

export function StoryMedia(props: MediaProps) {
  const { t } = useTranslation();
  const { item, onReady, onError, failed } = props;
  const content = storyContent(item);
  const background = item.background ?? '#1a1a1a';
  const caption = item.kind === 'post' ? item.sharedPost?.text : item.text;
  if (failed || content.kind === 'unavailable' || content.kind === 'hidden') {
    return (
      <View style={[styles.center, { backgroundColor: background }]}>
        {content.kind === 'hidden' && item.blurUrl && (
          <Image
            source={{ uri: item.blurUrl }}
            cachePolicy="memory"
            contentFit={item.fit}
            blurRadius={30}
            style={StyleSheet.absoluteFill}
          />
        )}
        <Text style={styles.words}>
          {content.kind === 'hidden'
            ? t('stories.reveal')
            : item.kind === 'post'
              ? t('stories.sharedUnavailable')
              : t('stories.notFound')}
        </Text>
      </View>
    );
  }
  return (
    <LinearGradient colors={[background, item.backgroundEnd ?? background]} style={styles.center}>
      {content.kind === 'text' ? (
        <Text adjustsFontSizeToFit style={styles.words}>
          {content.text}
        </Text>
      ) : content.kind === 'image' ? (
        <Image
          source={{ uri: content.url }}
          cachePolicy="memory"
          contentFit={item.fit}
          accessibilityLabel={content.alt}
          style={StyleSheet.absoluteFill}
          onLoad={onReady}
          onError={onError}
        />
      ) : (
        <StoryMovie key={content.url} {...props} url={content.url} poster={content.poster} />
      )}
      {!props.separateLayers && <StoryLayers layers={item.overlays} />}
      {content.kind !== 'text' && caption && (
        <View style={styles.footer}>
          <Text numberOfLines={4} style={styles.caption}>
            {caption}
          </Text>
        </View>
      )}
    </LinearGradient>
  );
}

/** Bloom puts tap-to-advance zones above the media. Place actionable layers
 * over those zones, leaving the rest of the frame transparent to presses. */
export function StoryLayers({
  layers,
  open,
}: {
  layers: StoryLayer[];
  open?: (target: StoryLink) => void;
}) {
  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      {layers.map((layer) => {
        const target = open && storyLink(layer);
        const content = (
          <>
            {layer.image && (
              <Image
                source={{ uri: layer.image }}
                contentFit="contain"
                style={styles.sticker}
                cachePolicy="memory"
              />
            )}
            {layer.text && <Text style={styles.caption}>{layer.text}</Text>}
          </>
        );
        return (
          <View
            key={layer.id}
            pointerEvents={target ? 'box-none' : 'none'}
            style={[
              styles.layer,
              {
                left: `${layer.x * 100}%`,
                top: `${layer.y * 100}%`,
                transform: [
                  { translateX: '-50%' },
                  { translateY: '-50%' },
                  { rotate: `${layer.rotation}deg` },
                  { scale: layer.scale ?? 1 },
                ],
              },
            ]}
          >
            {open && target ? (
              <Pressable
                accessibilityRole="link"
                accessibilityLabel={layer.text || layer.url}
                onPress={() => open(target)}
              >
                {content}
              </Pressable>
            ) : (
              content
            )}
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  center: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 },
  words: {
    textAlign: 'center',
    fontSize: 24,
    fontWeight: '600',
    color: 'white',
    textShadowColor: 'black',
    textShadowRadius: 4,
  },
  layer: { position: 'absolute', maxWidth: '84%', alignItems: 'center' },
  sticker: { width: 96, height: 96 },
  footer: { position: 'absolute', bottom: 84, left: 16, right: 16, alignItems: 'center' },
  caption: {
    color: 'white',
    fontSize: 16,
    fontWeight: '500',
    textAlign: 'center',
    padding: 8,
    borderRadius: 8,
    backgroundColor: 'rgba(0,0,0,0.66)',
  },
});
