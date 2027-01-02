import { memo, type ComponentRef, type ReactNode, useEffect, useId, useRef, useState } from 'react';
import { Platform, StyleSheet, View, Text } from 'react-native';
import {
  STORY_LAYER_MIN_SCALE,
  STORY_LAYER_MAX_SCALE,
  type HydratedStory,
  type StoryLayer,
  type StoryLayerState,
} from '@mention/shared-types/story';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { useEventListener } from 'expo';
import { useVideoPlayer } from 'expo-video';
import { useTranslation } from 'react-i18next';
import { setVideoPlayerSetting } from '@/lib/videoPlayerSettings';
import { STORY_STICKER_WIDTH, useStoryViewerInsets } from '@oxy.so/bloom/chat-people';
import { useIsRtl } from '@oxy.so/bloom/hooks';
import { useVideoPlayback, useVideoPlaybackControl } from '@oxy.so/bloom/video-playback';
import { PlaybackVideoView } from '@/components/common/PlaybackVideoView';
import { needsJsHlsDecoder } from '@/lib/hlsPlayback';
import { videoSourceFor } from '@/utils/videoSource';
import { storyContent, type StoryFrame } from './tray';
import { StoryDrawing, STORY_CANVAS_WIDTH } from './StoryDrawing';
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

function StoryWords({ text, post }: { text?: string; post: boolean }) {
  return (
    <View style={[styles.center, post && styles.postWords]}>
      <Text
        adjustsFontSizeToFit
        numberOfLines={post ? 8 : undefined}
        style={[styles.words, post && styles.postText]}
      >
        {text}
      </Text>
    </View>
  );
}

/** Render the next face without a player, stickers, links or a receipt.
 * Resolve visibility before consulting any media or shared post poster. */
export const StoryStill = memo(function StoryStill({ item }: { item?: HydratedStory }) {
  if (!item) return null;
  const content = storyContent(item);
  if (content.kind === 'hidden' || content.kind === 'unavailable') return null;
  const background = item.background ?? '#1a1a1a';
  const post = item.kind === 'post';
  if (content.kind === 'text') {
    return (
      <LinearGradient colors={[background, item.backgroundEnd ?? background]} style={styles.frame}>
        <StoryWords text={content.text} post={post} />
      </LinearGradient>
    );
  }
  const uri =
    content.kind === 'video' ? (content.poster ?? item.sharedPost?.media?.thumbUrl) : content.url;
  return (
    <View style={[styles.frame, { backgroundColor: background }]}>
      {uri && (
        <Image
          source={{ uri }}
          cachePolicy="memory"
          contentFit={post ? 'contain' : item.fit}
          style={StyleSheet.absoluteFill}
        />
      )}
    </View>
  );
});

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
        {!(
          content.kind === 'hidden' &&
          props.separateLayers &&
          item.overlays.some((layer) => layer.kind === 'reveal')
        ) && (
          <Text style={styles.words}>
            {content.kind === 'hidden'
              ? t('stories.reveal')
              : item.kind === 'post'
                ? t('stories.sharedUnavailable')
                : t('stories.notFound')}
          </Text>
        )}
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
      <StoryWords text={content.text} post={!!post} />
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
      {!props.separateLayers && <StoryLayers layers={item.overlays} paused={props.paused} />}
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
  paused?: boolean;
  onReact?: (emoji: string) => void | Promise<void>;
  onHold?: (held: boolean) => void;
  onReveal?: () => void;
  onStickerState?: (overlayId: string, state: StoryLayerState) => void;
  compose?: (draft: StoryStickerDraft) => Promise<void>;
}

export function StoryLayers(props: StoryLayerProps) {
  const canPost = useCanPost();
  const { reader, open } = useStoryAudience(props);
  if (props.viewer && !reader) return null;
  let layers = props.layers;
  if (props.item) {
    const { kind } = storyContent(props.item);
    if (kind === 'unavailable') return null;
    if (kind === 'hidden') {
      // Never pass the withheld story's other layers, even if an old snapshot
      // still contains them. Only the server's own prompt may be drawn.
      const prompt = props.item.overlays.find((layer) => layer.kind === 'reveal');
      if (!prompt) return null;
      const { id, text, x, y, rotation, scale } = prompt;
      layers = [{ kind: 'reveal', id, text, x, y, rotation, scale }];
    } else {
      layers = layers.filter((layer) => layer.kind !== 'reveal');
    }
  }
  if (!layers.length) return null;
  return (
    <LayerStack
      key={`${reader}:${props.owner}:${props.item?.id}:${canPost}:${!!props.disabled}:${props.item?.revealed === false}`}
      {...props}
      layers={layers}
      viewer={reader}
      open={open}
      canPost={canPost}
    />
  );
}

const MAX_LAYER_WIDTH = STORY_CANVAS_WIDTH * 0.84;

function LayerStack(props: StoryLayerProps & { canPost: boolean }) {
  const { open, layers } = props;
  const controls = useStoryStickers(props);
  const { top, bottom } = useStoryViewerInsets();
  const rtl = useIsRtl();
  const sign = rtl ? -1 : 1;
  // RN Web resolves logical insets against the nearest View's dir.
  const direction = Platform.OS === 'web' && rtl ? { dir: 'rtl' } : undefined;
  const [frame, setFrame] = useState({ width: STORY_CANVAS_WIDTH, height: 0 });
  const { width } = frame;
  const fit = width / STORY_CANVAS_WIDTH;
  // Keep a 32-point control at least 24 points tall in landscape when the
  // frame permits. The author's own scale still applies to the whole card.
  const interactiveFit = Math.max(fit, Math.min(24 / 32, width / STORY_STICKER_WIDTH));
  const linkFrame = { ...frame, top, bottom, sign, fit: interactiveFit };
  const paused = !!(props.paused || props.disabled || controls.hold);
  return (
    <View
      pointerEvents="box-none"
      style={StyleSheet.absoluteFill}
      testID="story-layers"
      {...direction}
      onLayout={({ nativeEvent }) => {
        const { width, height } = nativeEvent.layout;
        if (width > 0) setFrame({ width, height });
      }}
    >
      {layers.map((layer) => {
        if (layer.kind === 'drawing')
          return layer.drawing && <StoryDrawing key={layer.id} strokes={layer.drawing.strokes} />;
        const interactive = [
          'slider',
          'poll',
          'countdown',
          'question',
          'add_yours',
          'emoji',
          'reveal',
        ].includes(layer.kind);
        const scale = Math.max(
          STORY_LAYER_MIN_SCALE,
          Math.min(STORY_LAYER_MAX_SCALE, layer.scale ?? 1),
        );
        if (
          (open || props.item) &&
          ['link', 'hashtag', 'mention', 'location'].includes(layer.kind)
        ) {
          return (
            <LinkLayer key={layer.id} layer={layer} frame={linkFrame} scale={scale}>
              <StorySticker layer={layer} open={open} paused={paused} />
            </LinkLayer>
          );
        }
        const catchesPress = controls.enabled && (interactive || layer.photo?.frame === 'polaroid');
        // Align the same fractional point on the sticker and the canvas.
        // Only interactive stickers reserve the space used by the viewer.
        const inset = catchesPress ? (1 - layer.y) * top - layer.y * bottom : 0;
        const projection = catchesPress && interactive ? interactiveFit : fit;
        return (
          <View
            key={layer.id}
            pointerEvents={catchesPress ? 'box-none' : 'none'}
            style={[
              styles.layer,
              {
                top: `${layer.y * 100}%`,
                width: interactive && layer.kind !== 'emoji' ? STORY_STICKER_WIDTH : undefined,
                maxWidth: MAX_LAYER_WIDTH,
                transformOrigin: [
                  `${(rtl ? 1 - layer.x : layer.x) * 100}%`,
                  `${layer.y * 100}%`,
                  0,
                ],
                transform: [
                  { translateX: sign * layer.x * width },
                  { translateX: `${-sign * layer.x * 100}%` },
                  { translateY: inset },
                  { translateY: `${-layer.y * 100}%` },
                  { rotate: `${layer.rotation}deg` },
                  { scale: scale * projection },
                ],
              },
            ]}
          >
            <StorySticker
              layer={layer}
              controls={controls}
              createdAt={props.item?.createdAt}
              paused={paused}
              onReveal={controls.canRespond ? props.onReveal : undefined}
            />
          </View>
        );
      })}
      {controls.dialog}
    </View>
  );
}

/** Keep a destination clear of the header and reply bar, even when its
 * label wraps or the author rotated it. Measure only the link, not the art. */
function LinkLayer({
  layer,
  frame,
  scale,
  children,
}: {
  layer: StoryLayer;
  frame: { width: number; height: number; top: number; bottom: number; sign: number; fit: number };
  scale: number;
  children: ReactNode;
}) {
  const { top, bottom, sign, fit } = frame;
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 });
  const room = frame.height - top - bottom;
  if (frame.height > 0 && room <= 0) return null;
  const radians = (layer.rotation * Math.PI) / 180;
  const sin = Math.abs(Math.sin(radians));
  const cos = Math.abs(Math.cos(radians));
  const rotatedWidth = width * cos + height * sin;
  const rotatedHeight = width * sin + height * cos;
  const factor = Math.min(
    scale * fit,
    frame.width / Math.max(1, rotatedWidth),
    Math.max(0, room) / Math.max(1, rotatedHeight),
  );
  const boxWidth = rotatedWidth * factor;
  const boxHeight = rotatedHeight * factor;
  // Clamp the transformed box, then place the untransformed label at the
  // same centre so that scaling and rotation keep it within those bounds.
  const x = layer.x * (frame.width - boxWidth);
  const y = Math.max(
    top,
    Math.min(layer.y * (frame.height - boxHeight), frame.height - bottom - boxHeight),
  );
  return (
    <View
      pointerEvents="box-none"
      onLayout={({ nativeEvent }) => {
        const { width, height } = nativeEvent.layout;
        setSize({ width, height });
      }}
      style={[
        styles.layer,
        {
          maxWidth: Math.min(MAX_LAYER_WIDTH, frame.width / fit),
          transform: [
            { translateX: sign * (x + (boxWidth - width) / 2) },
            { translateY: y + (boxHeight - height) / 2 },
            { rotate: `${layer.rotation}deg` },
            { scale: factor },
          ],
        },
      ]}
    >
      {children}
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
  layer: { position: 'absolute', insetInlineStart: 0, top: 0, alignItems: 'center' },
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
