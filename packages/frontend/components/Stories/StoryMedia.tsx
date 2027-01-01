import { type ComponentRef, useEffect, useId, useRef, useState } from 'react';
import { Pressable, StyleSheet, View, Text } from 'react-native';
import type { HydratedStory, StoryLayer, StoryLayerState } from '@mention/shared-types/story';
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
import { storyLink } from './storyLink';
import { useCanPost } from '@/hooks/useCanPost';
import { StorySticker, useStoryStickers } from './StoryStickers';
import { SharedBackdrop, StorySharedCard } from './StorySharedCard';
import { useStoryAudience, type StoryAudienceProps } from './storyAudience';

interface MediaProps extends StoryAudienceProps {
  separateLayers?: boolean;
  item: StoryFrame & Pick<HydratedStory, 'card'>;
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
        contentFit={item.kind === 'post' ? 'contain' : item.fit}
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
          contentFit={item.kind === 'post' ? 'contain' : item.fit}
          style={StyleSheet.absoluteFill}
        />
      )}
    </View>
  );
}

export function StoryMedia(props: MediaProps) {
  const { t } = useTranslation();
  const { item, onReady, onError, failed } = props;
  const { reader, open } = useStoryAudience(props);
  if (props.viewer && !reader) return null;
  const content = storyContent(item);
  const background = item.background ?? '#1a1a1a';
  const caption = item.text;
  if (failed || content.kind === 'unavailable' || content.kind === 'hidden') {
    return (
      <View pointerEvents="none" style={[styles.center, { backgroundColor: background }]}>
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
  const post = item.kind === 'post' ? item.sharedPost : undefined;
  const still =
    content.kind === 'image'
      ? content.url
      : content.kind === 'video'
        ? (content.poster ?? post?.media?.thumbUrl)
        : undefined;
  const picture =
    content.kind === 'text' ? (
      <View style={[styles.center, post && styles.postWords]}>
        <Text
          adjustsFontSizeToFit
          numberOfLines={post ? 8 : undefined}
          style={[styles.words, post && styles.postText]}
        >
          {content.text}
        </Text>
      </View>
    ) : content.kind === 'image' ? (
      <Image
        source={{ uri: content.url }}
        cachePolicy="memory"
        contentFit={post ? 'contain' : item.fit}
        accessibilityLabel={content.alt}
        style={StyleSheet.absoluteFill}
        onLoad={onReady}
        onError={onError}
      />
    ) : (
      <StoryMovie key={content.url} {...props} url={content.url} poster={still} />
    );

  return (
    <View style={styles.frame} pointerEvents={post ? 'box-none' : 'auto'}>
      <View style={StyleSheet.absoluteFill} pointerEvents="none">
        <LinearGradient
          colors={[background, item.backgroundEnd ?? background]}
          style={StyleSheet.absoluteFill}
        />
        {post && !item.background && <SharedBackdrop uri={post.media?.thumbUrl ?? still} />}
      </View>
      {post ? (
        <StorySharedCard post={post} card={item.card} open={open}>
          {picture}
        </StorySharedCard>
      ) : (
        picture
      )}
      {!props.separateLayers && <StoryLayers layers={item.overlays} />}
      {!post && content.kind !== 'text' && caption && (
        <View style={styles.footer}>
          <Text numberOfLines={4} style={styles.caption}>
            {caption}
          </Text>
        </View>
      )}
    </View>
  );
}

/** Bloom puts tap-to-advance zones above the media. Place actionable layers
 * over those zones, leaving the rest of the frame transparent to presses. */
export type StoryStickerDraft =
  | { kind: 'add_yours'; overlayId: string; prompt: string }
  | { kind: 'answer'; question: string; answer: string };

export interface StoryLayerProps extends StoryAudienceProps {
  layers: StoryLayer[];
  item?: HydratedStory;
  owner?: string;
  onHold?: (held: boolean) => void;
  onStickerState?: (overlayId: string, state: StoryLayerState) => void;
  compose?: (draft: StoryStickerDraft) => Promise<void>;
}

export function StoryLayers(props: StoryLayerProps) {
  const canPost = useCanPost();
  const { reader, open } = useStoryAudience(props);
  if (props.viewer && !reader) return null;
  if (props.item) {
    const { kind } = storyContent(props.item);
    if (kind === 'hidden' || kind === 'unavailable') return null;
  }
  if (!props.layers.length) return null;
  return (
    <LayerStack
      key={`${reader}:${props.owner}:${props.item?.id}:${canPost}:${!!props.disabled}`}
      {...props}
      viewer={reader}
      open={open}
      canPost={canPost}
    />
  );
}

function LayerStack(props: StoryLayerProps & { canPost: boolean }) {
  const { open, layers } = props;
  const controls = useStoryStickers(props);
  return (
    <View pointerEvents="box-none" style={StyleSheet.absoluteFill}>
      {layers.map((layer) => {
        const interactive = ['slider', 'poll', 'countdown', 'question', 'add_yours'].includes(
          layer.kind,
        );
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
            pointerEvents={target || (interactive && controls.enabled) ? 'box-none' : 'none'}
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
            {interactive ? (
              <StorySticker layer={layer} controls={controls} />
            ) : open && target ? (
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
      {controls.dialog}
    </View>
  );
}

const styles = StyleSheet.create({
  frame: { flex: 1, overflow: 'hidden' },
  postText: { fontSize: 16, textAlign: 'left' },
  postWords: { padding: 16, paddingTop: 44 },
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
