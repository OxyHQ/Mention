import { Button } from '@oxy.so/bloom/button';
import { tokens } from '@oxy.so/bloom/styles';
import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  View,
  Pressable,
  StyleSheet,
  Text,
  Platform,
  type StyleProp,
  type ViewStyle,
  type GestureResponderEvent,
  type ViewInstance,
} from 'react-native';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import { RiReplay10Line } from '@oxy.so/bloom/icons/RiReplay10Line';
import { RiForward10Line } from '@oxy.so/bloom/icons/RiForward10Line';
import { useVideoPlayer, type VideoPlayer as ExpoVideoPlayer } from 'expo-video';
import type { VideoViewHandle } from '@oxy.so/bloom/video-view';
import type { VideoPlayerKey } from '@/stores/videoPlayerRegistry';
import { PlaybackVideoView } from './PlaybackVideoView';
import { MediaFlightHost, type MediaFlightHostProps } from '@oxy.so/bloom/media-flight';
import { PlayButton } from '@oxy.so/bloom/media-controls';
import { useTranslation } from 'react-i18next';
import { useEvent, useEventListener } from 'expo';
import { RiExpandDiagonalSLine } from '@oxy.so/bloom/icons/RiExpandDiagonalSLine';
import { RiVolumeMuteLine } from '@oxy.so/bloom/icons/RiVolumeMuteLine';
import { RiVolumeUpLine } from '@oxy.so/bloom/icons/RiVolumeUpLine';
import { useVideoMuteStore } from '@/stores/videoMuteStore';
import { useVideoPlayback, useVideoPlaybackControl } from '@oxy.so/bloom/video-playback';
import { needsJsHlsDecoder } from '@/lib/hlsPlayback';
import { formatDuration } from '@/utils/formatDuration';
import { videoSourceFor } from '@/utils/videoSource';
import { findVideoElement } from './videoElementSize';
import { useImageTransition } from '@/hooks/useImageTransition';

interface VideoPlayerProps {
  src: string;
  controlsLayout?: 'default' | 'watch';
  /** Begins a persistent Watch session after the video actually plays. */
  onPlaybackStart?: () => void;
  playbackObserver?: {
    render: (player: ExpoVideoPlayer) => React.ReactNode;
    onSeek: () => void;
  };
  /**
   * Played once if `src` fails to load — the original upload behind an adaptive
   * stream, so a ladder that turns out to be broken degrades to the file
   * instead of a black box.
   */
  fallbackSrc?: string;
  /**
   * Covered by something the viewer has not dismissed (the sensitive-media
   * veil). The player stays mounted so revealing does not reload it, but it
   * neither plays nor competes for the audible slot until then.
   */
  concealed?: boolean;
  style?: StyleProp<ViewStyle>;
  contentFit?: 'contain' | 'cover' | 'fill';
  autoPlay?: boolean;
  loop?: boolean;
  /**
   * Poster (thumbnail) image shown over the video surface until the first frame
   * plays. Lets federated/remote videos render a frame instead of a black box
   * before playback starts. May 404/fail to load → silently hidden (no broken
   * image). Resolve via `videoPosterUrl` from the RAW media reference.
   */
  poster?: string;
  /**
   * When provided, the player renders in feed-preview mode (Instagram Reels style):
   * the whole surface taps through to `onPress` (e.g. open the immersive viewer),
   * the inline controls overlay is suppressed, and only a mute/unmute toggle remains.
   */
  onPress?: () => void;
  /**
   * GIF mode (looping muted autoplay, like X/Meta). When set: the player is ALWAYS
   * muted (ignores the global mute store), loops, autoplays, and renders NO controls,
   * NO mute toggle, NO overlays, and is NOT tappable (no reels/lightbox). Use for
   * GIFs stored as mp4. Leaves all other behavior untouched when unset.
   */
  gif?: boolean;
  /**
   * Key the nearest viewability source knows this player's row by — on native
   * feeds, the post key the list publishes from `onViewableItemsChanged`. Without
   * it a player inside a list falls back to "visible while its screen is
   * focused", which is the right answer for screens that own no list (post
   * detail, single-video screens) and too permissive inside one.
   */
  viewabilityKey?: string;
  /**
   * Reports the video's intrinsic aspect ratio (width / height) once the source's
   * metadata loads. A feed card uses this to give itself a DEFINITE, aspect-correct
   * height: the native `VideoView` has no auto-height, so a height-less container
   * lets the native view overflow downward past `overflow:hidden`. Emitted at most
   * once per distinct ratio per source. Not available on web — expo-video does not
   * expose video-track metadata there, and the HTML `<video>` auto-sizes instead.
   */
  onAspectRatio?: (ratio: number) => void;
  /**
   * A player somebody else owns, used INSTEAD of building one here.
   *
   * `useVideoPlayer` ties a player's life to this component, which is right for
   * a surface that owns its video and wrong for one whose video has to survive
   * the route change — the shared registry owns those. When this is set the
   * internal player is built with a `null` source so it opens no decoder, and
   * every presentation setting below is applied to the player passed in
   * instead: the registry deliberately configures nothing, because two surfaces
   * showing one video may legitimately disagree about `loop` or `muted`.
   */
  player?: ExpoVideoPlayer;
  /**
   * Paint through the shared media node under this id instead of mounting an
   * element of this component's own. One node moves between hosts, so the
   * picture survives this row unmounting mid-flight — and there is no element
   * here to be detached, which is what used to pause the flying video.
   */
  flightHostId?: VideoPlayerKey;
}

/**
 * The slot's own props. `MediaVideoSlotProps` is not exported from
 * `@oxy.so/bloom/media-flight`, so it is derived from the prop that takes it —
 * which is exported, and which stays right if the slot's shape ever changes.
 */
type FlightVideoSlotProps = Parameters<NonNullable<MediaFlightHostProps['renderVideo']>>[0];

/**
 * The DOM node behind a react-native-web `View` ref.
 *
 * RNW exposes it as `_nativeNode` or `getNode()`, neither of which is on the
 * typed ref, with the ref itself as a last resort — narrowed structurally so
 * this needs no `as any`. Used to read the `<video>` element's own size on web.
 */
function resolveDomElement(ref: ViewInstance | null): Element | null {
  const candidate = ref as
    | (ViewInstance & { _nativeNode?: Element; getNode?: () => Element })
    | null;
  const node: Element | ViewInstance | null =
    candidate?._nativeNode ?? candidate?.getNode?.() ?? candidate;
  return node && (node as Partial<Element>).nodeType !== undefined ? (node as Element) : null;
}

const CONTROLS_HIDE_DELAY = 3000;
const TIME_UPDATE_INTERVAL = 0.25;

/**
 * Writes settings onto a native player. A function rather than inline
 * assignments in the effects below: the React Compiler treats a hook's return
 * value as immutable, and assigning its properties in place made it skip this
 * whole component — mounted by every video row (#1103). The player IS a
 * mutable native object; this is where that is said once.
 */
function configurePlayer(
  target: ExpoVideoPlayer,
  settings: Partial<
    Pick<ExpoVideoPlayer, 'loop' | 'muted' | 'timeUpdateEventInterval' | 'currentTime'>
  >,
): void {
  Object.assign(target, settings);
}

/**
 * The overlay's centre play/pause control — Bloom's `PlayButton`, in its
 * `inverse` form (the one Bloom's own video poster frames use), at `large` (56,
 * the size the hand-drawn disc was).
 *
 * Its own component so the translation hook only mounts when the button does:
 * with the full controls overlay, or over a feed preview whose autoplay the
 * browser refused. A playing feed row never mounts it, so it gains no hook slot.
 */
const VideoPlayPauseButton = React.memo(function VideoPlayPauseButton({
  playing,
  onPress,
}: {
  playing: boolean;
  onPress: () => void;
}) {
  const { t } = useTranslation();
  return (
    <PlayButton
      playing={playing}
      onPress={onPress}
      size="lg"
      variant="inverse"
      playLabel={t('videos.play')}
      pauseLabel={t('videos.pause')}
      style={styles.playPauseButton}
    />
  );
});

const VideoPlayer: React.FC<VideoPlayerProps> = ({
  src,
  controlsLayout = 'default',
  onPlaybackStart,
  playbackObserver,
  fallbackSrc,
  concealed = false,
  style,
  contentFit = 'contain',
  autoPlay = true,
  loop = false,
  poster,
  onPress,
  gif = false,
  viewabilityKey,
  onAspectRatio,
  player: externalPlayer,
  flightHostId,
}) => {
  const imageFade = useImageTransition(150);
  const watch = controlsLayout === 'watch';
  const isPreviewMode = onPress !== undefined && !gif;
  // Only the full controls overlay draws the playhead. A feed preview or a GIF
  // has no bar, and tracking time there re-rendered the whole player (flight
  // host included) four times a second for every video on screen.
  const tracksTime = !isPreviewMode && !gif;
  const isMuted = useVideoMuteStore((s) => s.isMuted);
  const toggleMuted = useVideoMuteStore((s) => s.toggleMuted);

  // The app-wide playback authority decides whether this player may play at all
  // (visible + screen focused + app foregrounded) and whether it owns the single
  // audible slot. GIF mode is `silent`: still visibility-gated, but it never
  // competes for that slot, so several visible GIFs may loop at once.
  const playerInstanceId = useId();
  // Root container: on web the authority observes it (is it on screen) and
  // measures it (how close to the audible line) itself.
  const containerRef = useRef<ViewInstance>(null);

  const { shouldPlay, claimActive } = useVideoPlayback({
    id: playerInstanceId,
    target: containerRef,
    viewabilityKey,
    silent: gif || concealed,
  });
  const mayPlay = shouldPlay && !concealed;

  const [showControls, setShowControls] = useState(true);
  const [currentTime, setCurrentTime] = useState(0);
  const [bufferedTime, setBufferedTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [isSeeking, setIsSeeking] = useState(false);
  // First-frame latch: once the video has rendered a frame we drop the poster
  // and never bring it back (a mid-playback re-buffer must not re-flash it).
  // Poster 404/load failure → hide it (no broken image), revealing the surface.
  const [posterFailed, setPosterFailed] = useState(false);
  // Dedupes the aspect-ratio callback: emit at most once per distinct ratio per
  // source, so repeated metadata events don't churn the parent's state.
  const [reportedRatio, setReportedRatio] = useState<number | null>(null);

  // Reset the per-source state when the source changes. Adjusted during render
  // via a previous-value tracker rather than in an effect, so a new source never
  // paints a frame carrying the previous video's poster/duration state. See
  // React "You Might Not Need an Effect".
  // `fallbackFor` doubles as the one-shot latch for `fallbackSrc`: it names the
  // source the fallback was swapped in for, so a new `src` re-arms it. One state
  // slot for both, because this component is mounted by every video row.
  const [srcState, setSrcState] = useState<{
    src: string;
    fallbackFor?: string;
    failedFor?: string;
    retryAttempt?: number;
    retryPending?: boolean;
  }>({ src });
  const usedFallback = srcState.fallbackFor === src;
  const hasError = srcState.failedFor === src;
  if (srcState.src !== src) {
    setSrcState({ src });
    setPosterFailed(false);
    setReportedRatio(null);
    setDuration(0);
    setCurrentTime(0);
    setBufferedTime(0);
  }

  const handlePosterError = useCallback(() => setPosterFailed(true), []);

  // Emits the intrinsic aspect ratio to the parent once the source metadata loads.
  const reportAspectRatio = useCallback(
    (width?: number, height?: number) => {
      if (!onAspectRatio || !width || !height || width <= 0 || height <= 0) return;
      const ratio = width / height;
      if (!Number.isFinite(ratio) || ratio <= 0 || reportedRatio === ratio) return;
      setReportedRatio(ratio);
      onAspectRatio(ratio);
    },
    [onAspectRatio, reportedRatio],
  );

  const videoViewRef = useRef<VideoViewHandle>(null);
  const hideControlsTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const seekSettleTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [ownSource] = useState(() =>
    externalPlayer || needsJsHlsDecoder(src) ? null : videoSourceFor(src),
  );

  // Built unconditionally so the hook order never depends on a prop, but with a
  // `null` source when a player was handed in — a null-sourced player opens no
  // decoder, so the unused one costs nothing.
  const ownPlayer = useVideoPlayer(ownSource, (p) => {
    p.loop = gif ? true : loop;
    p.muted = gif ? true : isMuted;
    p.timeUpdateEventInterval = tracksTime ? TIME_UPDATE_INTERVAL : 0;
  });
  const player = externalPlayer ?? ownPlayer;
  const desiredSource = usedFallback && fallbackSrc ? fallbackSrc : src;

  const scheduleHideControls = useCallback(() => {
    // Feed previews and GIFs do not render the full controls at all.
    if (!tracksTime) return;
    if (hideControlsTimer.current !== null) {
      clearTimeout(hideControlsTimer.current);
      hideControlsTimer.current = null;
    }
    hideControlsTimer.current = setTimeout(() => {
      hideControlsTimer.current = null;
      setShowControls(false);
    }, CONTROLS_HIDE_DELAY);
  }, [tracksTime]);

  // The setup callback above only ever runs for the player built here, so a
  // borrowed one is configured from this effect instead. Idempotent property
  // writes, so running it for both is simpler than branching and cannot drift.
  // A borrowed player's `timeUpdate` cadence is only ever raised here, never
  // lowered: the surface it is shared with (the reel) may be drawing a bar.
  useEffect(() => {
    configurePlayer(
      player,
      tracksTime
        ? { loop: gif ? true : loop, timeUpdateEventInterval: TIME_UPDATE_INTERVAL }
        : { loop: gif ? true : loop },
    );
  }, [player, gif, loop, tracksTime]);

  // An existing hide timer belongs to full controls, never to a feed preview
  // or GIF. Entering full mode may not emit playingChange if this player was
  // already playing, so start its timer from the current player state.
  useEffect(() => {
    if (!tracksTime) {
      if (hideControlsTimer.current !== null) clearTimeout(hideControlsTimer.current);
      hideControlsTimer.current = null;
    } else if (showControls && player.playing && hideControlsTimer.current === null) {
      scheduleHideControls();
    }
  }, [tracksTime, showControls, player, scheduleHideControls]);

  // Sync mute state from global store (GIFs stay force-muted regardless).
  useEffect(() => {
    configurePlayer(player, { muted: gif ? true : isMuted });
  }, [isMuted, player, gif]);

  // Player events. `useEvent` / `useEventListener` (from expo) own the
  // subscription AND its removal, so playback state is derived from the player's
  // own event stream instead of hand-rolled listener effects.
  const { isPlaying } = useEvent(player, 'playingChange', { isPlaying: player.playing });

  useEventListener(player, 'playingChange', ({ isPlaying: playing }) => {
    if (playing) {
      if (onPlaybackStart) {
        claimActive();
        onPlaybackStart();
      }
      scheduleHideControls();
    }
  });

  useEventListener(player, 'timeUpdate', ({ currentTime: time, bufferedPosition }) => {
    if (!tracksTime) return;
    setBufferedTime(Number.isFinite(bufferedPosition) ? Math.max(0, bufferedPosition) : 0);
    if (!isSeeking && Number.isFinite(time)) {
      setCurrentTime(time);
    }
  });

  const handleSourceError = useCallback(() => {
    setBufferedTime(0);
    if (fallbackSrc && !usedFallback) {
      setSrcState((previous) => ({
        src,
        fallbackFor: src,
        retryAttempt: previous.retryAttempt,
        retryPending: previous.retryPending,
      }));
    } else
      setSrcState((previous) =>
        previous.failedFor === src
          ? previous
          : { ...previous, failedFor: src, retryPending: false },
      );
  }, [fallbackSrc, usedFallback, src]);

  const retryWatchPlayback = () => {
    if (!mayPlay || !hasError) return;
    playbackObserver?.onSeek();
    setDuration(0);
    setCurrentTime(0);
    setBufferedTime(0);
    setSrcState((previous) =>
      previous.failedFor === src
        ? { src, retryAttempt: (previous.retryAttempt ?? 0) + 1, retryPending: true }
        : previous,
    );
  };

  useEventListener(player, 'statusChange', ({ status }) => {
    if (status === 'error') {
      handleSourceError();
      return;
    }
    if (status !== 'readyToPlay') return;
    if (srcState.retryPending) {
      setSrcState((previous) => ({ ...previous, retryPending: false }));
    }
    if (Number.isFinite(player.duration) && player.duration > 0) {
      setDuration(player.duration);
    }
    reportAspectRatio(player.videoTrack?.size?.width, player.videoTrack?.size?.height);
    if (Platform.OS === 'web') {
      // expo-video's web player reports no track sizes, so the read above never
      // learns a ratio there. By `readyToPlay` the <video> element has loaded
      // its metadata: read the size off it, or a video whose record carries no
      // dimensions keeps the card's fallback box. Read inside this existing
      // listener rather than a new effect: this component mounts in every video
      // row, and the row-cost budget counts its hooks.
      const video = findVideoElement(videoViewRef.current, resolveDomElement(containerRef.current));
      if (video) reportAspectRatio(video.videoWidth, video.videoHeight);
    }
  });

  useEventListener(player, 'sourceLoad', ({ duration: loadedDuration, availableVideoTracks }) => {
    if (Number.isFinite(loadedDuration) && loadedDuration > 0) {
      setDuration(loadedDuration);
    }
    const track = availableVideoTracks?.find((t) => t.size?.width > 0 && t.size?.height > 0);
    if (track) {
      reportAspectRatio(track.size.width, track.size.height);
    }
  });

  const [manualPlayback, setManualPlayback] = useState<boolean | null>(null);
  const [previousMayPlay, setPreviousMayPlay] = useState(mayPlay);
  if (previousMayPlay !== mayPlay) {
    setPreviousMayPlay(mayPlay);
    if (!mayPlay && !watch) setManualPlayback(null);
  }
  const shouldPlayVideo = mayPlay && !hasError && (manualPlayback ?? autoPlay);
  // A visible manual retry can reload a paused player without starting playback.
  const shouldLoadRetry = watch && mayPlay && !hasError && srcState.retryPending === true;
  const hasRenderedFrame = useVideoPlaybackControl(
    player,
    shouldPlayVideo,
    shouldPlayVideo || shouldLoadRetry,
  );

  useEffect(() => {
    return () => {
      if (hideControlsTimer.current !== null) {
        clearTimeout(hideControlsTimer.current);
        hideControlsTimer.current = null;
      }
      if (seekSettleTimer.current) {
        clearTimeout(seekSettleTimer.current);
      }
    };
  }, []);

  const handleTap = useCallback(() => {
    setShowControls((prev) => {
      const next = !prev;
      if (next && isPlaying) {
        scheduleHideControls();
      }
      return next;
    });
  }, [isPlaying, scheduleHideControls]);

  const handlePlayPause = useCallback(() => {
    if (isPlaying) {
      setManualPlayback(false);
      player.pause();
      // Keep controls visible when paused
      if (hideControlsTimer.current !== null) {
        clearTimeout(hideControlsTimer.current);
        hideControlsTimer.current = null;
      }
      return;
    }
    // Manual play wins: claim the audible slot so this becomes THE playing video
    // and every other on-screen video pauses.
    claimActive();
    setManualPlayback(true);
    player.play();
    scheduleHideControls();
  }, [player, isPlaying, scheduleHideControls, claimActive]);

  const handleMuteToggle = useCallback(() => {
    toggleMuted();
    scheduleHideControls();
  }, [toggleMuted, scheduleHideControls]);

  // Preview-mode mute toggle: flips mute without revealing the full controls overlay.
  const handlePreviewMuteToggle = useCallback(() => {
    toggleMuted();
  }, [toggleMuted]);

  const handleFullscreen = useCallback(() => {
    if (videoViewRef.current) {
      try {
        videoViewRef.current.enterFullscreen();
      } catch {
        // Fullscreen not supported
      }
    }
    scheduleHideControls();
  }, [scheduleHideControls]);

  const handleScrub = useCallback(
    (ratio: number) => {
      const seekTime = ratio * duration;
      if (duration <= 0 || !Number.isFinite(seekTime)) return;

      playbackObserver?.onSeek();
      configurePlayer(player, { currentTime: seekTime });
      setCurrentTime(seekTime);
      setIsSeeking(true);

      if (seekSettleTimer.current) clearTimeout(seekSettleTimer.current);
      seekSettleTimer.current = setTimeout(() => {
        seekSettleTimer.current = null;
        setIsSeeking(false);
      }, 300);
      scheduleHideControls();
    },
    [player, duration, playbackObserver, scheduleHideControls],
  );

  const skip = (seconds: number) => {
    if (duration <= 0) return;
    const next = Math.max(0, Math.min(duration, player.currentTime + seconds));
    if (!Number.isFinite(next)) return;
    playbackObserver?.onSeek();
    configurePlayer(player, { currentTime: next });
    setCurrentTime(next);
    scheduleHideControls();
  };

  // The slot Bloom paints the shared node through. `style` is SPREAD because a
  // `<video>` is a replaced element: without a size it paints at 300x150 inside
  // whatever box it was given. `player` goes through untouched INCLUDING `null`,
  // which is how expo-video empties a source without an event — the silence that
  // stops an outgoing surface pausing the one that just landed.
  const renderFlightVideo = useCallback(
    ({ player: slotPlayer, style: slotStyle, contentFit: slotFit }: FlightVideoSlotProps) => (
      <PlaybackVideoView
        ref={videoViewRef}
        registryKey={flightHostId}
        source={desiredSource}
        retryAttempt={srcState.retryAttempt}
        shouldPlay={watch ? shouldPlayVideo : undefined}
        fallbackSource={fallbackSrc}
        onSourceError={handleSourceError}
        detached={slotPlayer === null}
        // `null` is forwarded verbatim — it is the instruction to unbind
        // this element, and expo-video answers it by emptying the source
        // without an event, which is what stops an outgoing surface
        // pausing the one that just landed. Anything else is OUR player:
        // Bloom never makes one, it hands back what it was given, and
        // that is the object this component already holds, fully typed.
        // Narrowed rather than cast, because `VideoPlayerLike` is
        // deliberately smaller than expo-video's `VideoPlayer`.
        player={player}
        style={slotStyle}
        contentFit={slotFit}
        nativeControls={false}
        fullscreenOptions={{ enable: !isPreviewMode && !gif }}
        allowsPictureInPicture={false}
      />
    ),
    [
      player,
      flightHostId,
      isPreviewMode,
      gif,
      desiredSource,
      srcState.retryAttempt,
      watch,
      shouldPlayVideo,
      fallbackSrc,
      handleSourceError,
    ],
  );

  const MuteIcon = isMuted ? RiVolumeMuteLine : RiVolumeUpLine;

  return (
    <View ref={containerRef} style={[styles.container, style]}>
      {playbackObserver?.render(player)}
      {flightHostId === undefined ? (
        <PlaybackVideoView
          ref={videoViewRef}
          source={desiredSource}
          retryAttempt={srcState.retryAttempt}
          shouldPlay={watch ? shouldPlayVideo : undefined}
          fallbackSource={fallbackSrc}
          onSourceError={handleSourceError}
          player={player}
          style={styles.video}
          contentFit={contentFit}
          nativeControls={false}
          fullscreenOptions={{ enable: !isPreviewMode && !gif }}
          allowsPictureInPicture={false}
        />
      ) : (
        // The host registers itself as the flight's anchor, so it measures the
        // box the MEDIA paints in rather than the card around it. The element
        // inside is still THIS component's: `useHlsPlayback` attaches to it
        // through `hlsRef` when the slot mounts it, and a host that built its
        // own would leave that ref unattached — HLS and fullscreen broken on the
        // flight path only.
        <MediaFlightHost
          id={flightHostId}
          content={{ kind: 'video', player }}
          style={styles.video}
          // The shared node fills its box or letterboxes inside it; `fill`, which
          // stretches, has no equivalent there and is not what any flight uses.
          contentFit={contentFit === 'fill' ? 'cover' : contentFit}
          renderVideo={renderFlightVideo}
          pointerEvents="none"
        />
      )}

      {poster && !hasRenderedFrame && !posterFailed && (
        <Image
          source={{ uri: poster }}
          style={styles.posterLayer}
          contentFit={contentFit}
          cachePolicy="memory-disk"
          transition={imageFade}
          pointerEvents="none"
          onError={handlePosterError}
        />
      )}

      {hasError && <VideoUnavailable onRetry={watch && mayPlay ? retryWatchPlayback : undefined} />}

      {!gif &&
        (isPreviewMode ? (
          <>
            {/* Whole-surface tap opens the immersive viewer (Instagram Reels style) */}
            <Pressable style={styles.tapArea} onPress={onPress} />

            {/* The browser refused to start this video — Safari does without a
                tap, always in Low Power Mode — so offer the tap that starts it
                here, rather than a still frame that looks like the video. */}
            {mayPlay && !isPlaying && !hasError && (
              <VideoPlayPauseButton playing={false} onPress={handlePlayPause} />
            )}

            {/* Mute/unmute stays available without leaving the feed; sits above the tap surface */}
            <Pressable
              onPress={handlePreviewMuteToggle}
              hitSlop={tokens.hitSlop.md}
              style={styles.previewMuteButton}
            >
              <View style={styles.previewMuteButtonInner}>
                <MuteIcon width={18} height={18} fill="white" />
              </View>
            </Pressable>
          </>
        ) : (
          <Pressable
            style={styles.tapArea}
            onPress={handleTap}
            onHoverIn={
              watch
                ? () => {
                    setShowControls(true);
                    if (isPlaying) scheduleHideControls();
                  }
                : undefined
            }
          >
            {showControls && (
              <VideoControls
                watch={watch}
                player={player}
                isPlaying={isPlaying}
                isMuted={isMuted}
                currentTime={currentTime}
                bufferedTime={bufferedTime}
                duration={duration}
                onPlayPause={handlePlayPause}
                onMuteToggle={handleMuteToggle}
                onFullscreen={handleFullscreen}
                onScrub={handleScrub}
                onSkip={skip}
                onInteraction={scheduleHideControls}
              />
            )}
          </Pressable>
        ))}
    </View>
  );
};

function VideoUnavailable({ onRetry }: { onRetry?: () => void }) {
  const { t } = useTranslation();
  return (
    <View
      className="absolute inset-0 items-center justify-center bg-black/60"
      style={onRetry ? styles.retryOverlay : undefined}
      pointerEvents={onRetry ? 'box-none' : 'none'}
      testID={onRetry ? 'watch-media-error' : undefined}
    >
      <Text accessibilityRole="alert" className="text-sm text-white">
        {t('videos.unavailable')}
      </Text>
      {onRetry && (
        <Button material="flat" tone="neutral" size="sm" onPress={onRetry}>
          {t('common.retry')}
        </Button>
      )}
    </View>
  );
}

const PLAYBACK_RATES = [1, 1.25, 1.5, 2, 0.75];

function WatchPlaybackSpeed({
  player,
  onInteraction,
}: {
  player: ExpoVideoPlayer;
  onInteraction: () => void;
}) {
  const { t } = useTranslation();
  const [rate, setRate] = useState(() => player.playbackRate || 1);
  const changeRate = () => {
    const next = PLAYBACK_RATES[(PLAYBACK_RATES.indexOf(rate) + 1) % PLAYBACK_RATES.length];
    player.playbackRate = next;
    setRate(next);
    onInteraction();
  };
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={t('videos.playbackSpeed', {
        defaultValue: 'Playback speed: {{rate}}×',
        rate,
      })}
      onPress={changeRate}
      style={styles.watchSpeed}
    >
      <Text style={styles.timeText}>{rate}×</Text>
    </Pressable>
  );
}

interface VideoControlsProps {
  watch: boolean;
  player: ExpoVideoPlayer;
  isPlaying: boolean;
  isMuted: boolean;
  currentTime: number;
  bufferedTime: number;
  duration: number;
  onPlayPause: () => void;
  onMuteToggle: () => void;
  onFullscreen: () => void;
  onScrub: (ratio: number) => void;
  onSkip: (seconds: number) => void;
  onInteraction: () => void;
}

function VideoControls({
  watch,
  player,
  isPlaying,
  isMuted,
  currentTime,
  bufferedTime,
  duration,
  onPlayPause,
  onMuteToggle,
  onFullscreen,
  onScrub,
  onSkip,
  onInteraction,
}: VideoControlsProps) {
  const { t } = useTranslation();
  const MuteIcon = isMuted ? RiVolumeMuteLine : RiVolumeUpLine;
  const progress = duration > 0 ? Math.min(1, currentTime / duration) : 0;
  const bufferedProgress = duration > 0 ? Math.min(1, bufferedTime / duration) : 0;
  const trackWidth = useRef(0);

  const scrub = (event: GestureResponderEvent) => {
    // On web, locationX is relative to the responder only during dispatch.
    const { locationX } = event.nativeEvent;
    if (
      !Number.isFinite(locationX) ||
      !Number.isFinite(trackWidth.current) ||
      trackWidth.current <= 0
    ) {
      return;
    }
    onScrub(Math.max(0, Math.min(1, locationX / trackWidth.current)));
  };

  const timeline = (
    <View
      accessibilityRole="adjustable"
      accessibilityLabel={t('videos.playbackPosition', { defaultValue: 'Playback position' })}
      accessibilityValue={{ min: 0, max: Math.round(duration), now: Math.round(currentTime) }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === 'increment') onSkip(10);
        if (event.nativeEvent.actionName === 'decrement') onSkip(-10);
      }}
      style={[watch ? styles.watchTimeline : styles.progressBarContainer, styles.timelineGesture]}
      onLayout={(event) => {
        trackWidth.current = event.nativeEvent.layout.width;
      }}
      onStartShouldSetResponder={() => true}
      onResponderGrant={scrub}
      onResponderMove={scrub}
      onResponderRelease={scrub}
    >
      <View pointerEvents="none" style={styles.progressBarTrack}>
        <View
          testID="video-buffered-progress"
          style={[styles.progressBarBuffer, { width: `${bufferedProgress * 100}%` }]}
        />
        <View style={[styles.progressBarFill, { width: `${progress * 100}%` }]} />
        <View style={[styles.progressBarThumb, { left: `${progress * 100}%` }]} />
      </View>
    </View>
  );

  return (
    <View
      style={[styles.controlsOverlay, watch && styles.watchOverlay]}
      testID={watch ? 'watch-player-controls' : undefined}
    >
      {watch ? (
        <>
          <LinearGradient
            pointerEvents="none"
            colors={['transparent', 'rgba(0, 0, 0, 0.82)']}
            style={styles.watchScrim}
          />
          <WatchPlaybackSpeed player={player} onInteraction={onInteraction} />
          <View style={styles.watchTransport}>
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('videos.backTenSeconds', {
                defaultValue: 'Back 10 seconds',
              })}
              onPress={() => onSkip(-10)}
              style={styles.watchSkip}
            >
              <RiReplay10Line size="lg" fill="white" />
            </Pressable>
            <VideoPlayPauseButton playing={isPlaying} onPress={onPlayPause} />
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t('videos.forwardTenSeconds', {
                defaultValue: 'Forward 10 seconds',
              })}
              onPress={() => onSkip(10)}
              style={styles.watchSkip}
            >
              <RiForward10Line size="lg" fill="white" />
            </Pressable>
          </View>
        </>
      ) : (
        <VideoPlayPauseButton playing={isPlaying} onPress={onPlayPause} />
      )}
      <View style={watch ? styles.watchBottom : styles.bottomBar}>
        {watch ? timeline : null}
        <View style={watch ? styles.watchUtilities : styles.inlineUtilities}>
          <Text style={styles.timeText}>{formatDuration(currentTime)}</Text>
          {watch ? <Text style={styles.timeText}>/ {formatDuration(duration)}</Text> : timeline}
          {!watch ? <Text style={styles.timeText}>{formatDuration(duration)}</Text> : null}
          {watch ? <View style={styles.watchSpacer} /> : null}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={
              isMuted
                ? t('videos.unmute', { defaultValue: 'Unmute' })
                : t('videos.mute', { defaultValue: 'Mute' })
            }
            onPress={onMuteToggle}
            hitSlop={tokens.hitSlop.md}
            style={styles.controlButton}
          >
            <MuteIcon size="md" fill="white" />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t('videos.fullscreen', { defaultValue: 'Full screen' })}
            onPress={onFullscreen}
            hitSlop={tokens.hitSlop.md}
            style={styles.controlButton}
          >
            <RiExpandDiagonalSLine size="md" fill="white" />
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: 'relative',
    overflow: 'hidden',
  },
  video: {
    width: '100%',
    height: '100%',
  },
  posterLayer: {
    ...StyleSheet.absoluteFill,
    zIndex: 1,
  },
  retryOverlay: { zIndex: 2, gap: 12 },
  tapArea: {
    ...StyleSheet.absoluteFill,
    zIndex: 1,
  },
  previewMuteButton: {
    position: 'absolute',
    bottom: 10,
    right: 10,
    zIndex: 2,
  },
  previewMuteButtonInner: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: 'rgba(0, 0, 0, 0.55)',
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.2)',
  },
  controlsOverlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0, 0, 0, 0.3)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  playPauseButton: {
    zIndex: 2,
  },
  bottomBar: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    paddingVertical: 8,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    gap: 8,
  },
  inlineUtilities: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  watchOverlay: {
    backgroundColor: 'rgba(0, 0, 0, 0.12)',
  },
  watchScrim: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    height: '48%',
  },
  watchTransport: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 17,
  },
  watchSkip: {
    backgroundColor: 'rgba(15, 18, 24, 0.68)',
    borderRadius: 24,
    padding: 10,
  },
  watchSpeed: {
    position: 'absolute',
    top: 12,
    right: 12,
    backgroundColor: 'rgba(15, 18, 24, 0.8)',
    borderRadius: 16,
    paddingHorizontal: 7,
    paddingVertical: 6,
  },
  watchBottom: {
    position: 'absolute',
    left: 12,
    right: 12,
    bottom: 8,
  },
  watchTimeline: {
    height: 23,
    justifyContent: 'center',
    marginHorizontal: 7,
  },
  timelineGesture: Platform.select({ web: { touchAction: 'none' } as ViewStyle, default: {} }),
  watchUtilities: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  watchSpacer: {
    flex: 1,
  },
  timeText: {
    color: 'white',
    fontSize: 12,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
    minWidth: 36,
    textAlign: 'center',
  },
  progressBarContainer: {
    flex: 1,
    height: 24,
    justifyContent: 'center',
  },
  progressBarTrack: {
    height: 3,
    backgroundColor: 'rgba(255, 255, 255, 0.3)',
    borderRadius: 1.5,
    position: 'relative',
  },
  progressBarFill: {
    height: '100%',
    backgroundColor: 'white',
    borderRadius: 1.5,
  },
  progressBarBuffer: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    backgroundColor: 'rgba(255, 255, 255, 0.36)',
    borderRadius: 1.5,
  },
  progressBarThumb: {
    position: 'absolute',
    top: -5,
    marginLeft: -6,
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: 'white',
    ...(Platform.OS === 'web' ? { boxShadow: '0px 1px 3px rgba(0, 0, 0, 0.4)' } : { elevation: 2 }),
  },
  controlButton: {
    padding: 4,
  },
});

// Owns an expensive expo-video player instance, mounted per video cell in feeds
// and the reels viewer. Memoized so a parent re-render with unchanged props does
// not tear down / recreate the player or re-run its effects.
export default React.memo(VideoPlayer);
