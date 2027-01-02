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
  type KeyDownEvent,
  type ViewInstance,
} from 'react-native';
import { Image } from 'expo-image';
import { useVideoPlayer, type VideoPlayer as ExpoVideoPlayer } from 'expo-video';
import type { VideoViewHandle } from '@oxy.so/bloom/video-view';
import type { VideoPlayerKey } from '@/stores/videoPlayerRegistry';
import { PlaybackVideoView } from './PlaybackVideoView';
import { MediaFlightHost, type MediaFlightHostProps } from '@oxy.so/bloom/media-flight';
import { PlayButton } from '@oxy.so/bloom/media-controls';
import { useTranslation } from 'react-i18next';
import { useEvent, useEventListener } from 'expo';
import { RiExpandDiagonalSLine } from '@oxy.so/bloom/icons/RiExpandDiagonalSLine';
import { OxyVolumeMute } from '@oxy.so/bloom/icons/OxyVolumeMute';
import { RiVolumeUpLine } from '@oxy.so/bloom/icons/RiVolumeUpLine';
import { useVideoMuteStore, previewMuted } from '@/stores/videoMuteStore';
import { useVideoPlayback, useVideoPlaybackControl } from '@oxy.so/bloom/video-playback';
import { needsJsHlsDecoder } from '@/lib/hlsPlayback';
import { formatDuration } from '@/utils/formatDuration';
import { videoSourceFor } from '@/utils/videoSource';
import { findVideoElement } from './videoElementSize';
import { useImageTransition } from '@/hooks/useImageTransition';

export interface PlaybackControls {
  player: ExpoVideoPlayer;
  playing: boolean;
  muted: boolean;
  currentTime: number;
  buffered?: number;
  duration: number;
  failed: boolean;
  /** Ownership is confirmed by the browser, never inferred from a button press. */
  pictureInPicture?: { active: boolean; onChange: (active: boolean) => void };
  onPlayingChange: (playing: boolean) => void;
  onMutedChange: (muted: boolean) => void;
  onSeek: (time: number) => void;
  getContainer: () => Element | null;
  onSystemFullscreen: () => void;
}

export interface VideoPlayerProps {
  src: string;
  /** The Watch screen supplies its controls. Previews never mount that tree. */
  renderControls?: (
    state: PlaybackControls,
    renderSurface: (overlay: React.ReactElement) => React.ReactElement,
  ) => React.ReactElement;
  /** A different presentation of the same decoder, e.g. a native full-screen dialog. */
  present?: (surface: React.ReactElement) => React.ReactElement;
  /** Deep links and Continue watching seek once, after the stream has a duration. */
  startAt?: number;
  /** Begins a persistent Watch session after the video actually plays. */
  onPlaybackStart?: () => void;
  pictureInPicture?: PlaybackControls['pictureInPicture'];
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
  /** A Bloom card preview has its own sound control alongside the card link. */
  hoverPreview?: boolean;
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
const START_POSITION: Pick<PlaybackControls, 'currentTime' | 'buffered'> = { currentTime: 0 };

// RN sends a local touch coordinate. RN Web can send a mouse click instead,
// with only viewport coordinates. Read both the event and its target now,
// before React releases the event or a scrolling row recycles the player.
function timelineFraction(event: GestureResponderEvent, layoutWidth: number) {
  const { locationX, clientX, offsetX } =
    event.nativeEvent as GestureResponderEvent['nativeEvent'] & {
      clientX?: number;
      offsetX?: number;
    };
  const target = event.currentTarget as
    | { getBoundingClientRect?: () => { width: number; left: number } }
    | undefined;
  const rect = clientX === undefined ? undefined : target?.getBoundingClientRect?.();
  const width = rect?.width ?? layoutWidth;
  const x = rect && clientX !== undefined ? clientX - rect.left : (locationX ?? offsetX);
  if (x === undefined || !Number.isFinite(x) || !Number.isFinite(width) || width <= 0) return;
  return Math.max(0, Math.min(1, x / width));
}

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
  renderControls,
  present,
  startAt,
  onPlaybackStart,
  pictureInPicture,
  fallbackSrc,
  concealed = false,
  style,
  contentFit = 'contain',
  autoPlay = true,
  loop = false,
  poster,
  onPress,
  gif = false,
  hoverPreview = false,
  viewabilityKey,
  onAspectRatio,
  player: externalPlayer,
  flightHostId,
}) => {
  const imageFade = useImageTransition(150);
  const watch = !!renderControls;
  const passive = gif || hoverPreview;
  const isPreviewMode = onPress !== undefined && !passive;
  const pip =
    Platform.OS === 'web' &&
    watch &&
    !isPreviewMode &&
    !passive &&
    !concealed &&
    flightHostId === undefined
      ? pictureInPicture
      : undefined;
  // Only the full controls overlay draws the playhead. A feed preview or a GIF
  // has no bar, and tracking time there re-rendered the whole player (flight
  // host included) four times a second for every video on screen.
  const tracksTime = !isPreviewMode && !passive;
  const isMuted = useVideoMuteStore(hoverPreview ? previewMuted : (s) => s.isMuted);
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
    ownsSession: pip?.active,
  });
  const mayPlay = shouldPlay && !concealed;

  const [showControls, setShowControls] = useState(true);
  const [{ currentTime, buffered }, setPosition] = useState(START_POSITION);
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
    startedAt?: number;
  }>({ src });
  const usedFallback = srcState.fallbackFor === src;
  const hasError = srcState.failedFor === src;
  if (srcState.src !== src) {
    setSrcState({ src });
    setPosterFailed(false);
    setReportedRatio(null);
    setDuration(0);
    setPosition(START_POSITION);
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
    if (!tracksTime || watch) return;
    if (hideControlsTimer.current !== null) {
      clearTimeout(hideControlsTimer.current);
      hideControlsTimer.current = null;
    }
    hideControlsTimer.current = setTimeout(() => {
      hideControlsTimer.current = null;
      setShowControls(false);
    }, CONTROLS_HIDE_DELAY);
  }, [tracksTime, watch]);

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
    if (!tracksTime || watch) {
      if (hideControlsTimer.current !== null) clearTimeout(hideControlsTimer.current);
      hideControlsTimer.current = null;
    } else if (showControls && player.playing && hideControlsTimer.current === null) {
      scheduleHideControls();
    }
  }, [tracksTime, watch, showControls, player, scheduleHideControls]);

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

  // Expo supplies both values in the same sample. Reading the buffer from the
  // player during render would synchronously wait for Android's main thread.
  useEventListener(player, 'timeUpdate', ({ currentTime: time, bufferedPosition }) => {
    if (!tracksTime || isSeeking || !Number.isFinite(time)) return;
    const next = Math.max(0, time);
    const end =
      watch && Number.isFinite(bufferedPosition) && bufferedPosition >= 0
        ? bufferedPosition
        : undefined;
    setPosition((previous) =>
      previous.currentTime === next && previous.buffered === end
        ? previous
        : { currentTime: next, buffered: end },
    );
  });

  const handleSourceError = useCallback(() => {
    if (watch)
      setPosition((previous) =>
        previous.buffered === undefined ? previous : { currentTime: previous.currentTime },
      );
    if (fallbackSrc && !usedFallback) setSrcState({ src, fallbackFor: src });
    else
      setSrcState((previous) =>
        previous.failedFor === src ? previous : { ...previous, failedFor: src },
      );
  }, [fallbackSrc, usedFallback, src, watch]);

  useEventListener(player, 'statusChange', ({ status }) => {
    if (status === 'error') {
      handleSourceError();
      return;
    }
    if (status !== 'readyToPlay') return;
    const length = player.duration;
    if (Number.isFinite(length) && length > 0) {
      setDuration(length);
      if (startAt && Number.isFinite(startAt) && startAt > 0 && srcState.startedAt !== startAt) {
        const target = Math.min(startAt, Math.max(0, length - 1));
        configurePlayer(player, { currentTime: target });
        setPosition({ currentTime: target });
        setSrcState((previous) => ({ ...previous, startedAt: startAt }));
      }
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
    setDuration(Number.isFinite(loadedDuration) && loadedDuration > 0 ? loadedDuration : 0);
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
  const hasRenderedFrame = useVideoPlaybackControl(
    player,
    mayPlay && !hasError && (manualPlayback ?? autoPlay),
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

  const requestPlayback = useCallback(
    (playing: boolean) => {
      if (!playing) {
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
    },
    [player, scheduleHideControls, claimActive],
  );
  const handlePlayPause = useCallback(
    () => requestPlayback(!isPlaying),
    [requestPlayback, isPlaying],
  );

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

  const seek = useCallback(
    (time: number) => {
      const seekTime = Math.min(duration, Math.max(0, time));
      if (duration <= 0 || !Number.isFinite(time) || !Number.isFinite(seekTime)) return;
      configurePlayer(player, { currentTime: seekTime });
      setIsSeeking(true);
      setPosition((previous) => ({
        currentTime: seekTime,
        buffered:
          previous.buffered !== undefined && seekTime <= previous.buffered
            ? previous.buffered
            : undefined,
      }));

      // Ignore the old stream position while the seek settles.
      if (seekSettleTimer.current) clearTimeout(seekSettleTimer.current);
      seekSettleTimer.current = setTimeout(() => {
        seekSettleTimer.current = null;
        setIsSeeking(false);
      }, 300);

      scheduleHideControls();
    },
    [player, duration, scheduleHideControls],
  );

  const handleProgressBarPress = (fraction: number) => seek(fraction * duration);

  const skip = (seconds: number) => {
    const position = player.currentTime;
    if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(position + seconds)) return;
    const next = Math.max(0, Math.min(duration, position + seconds));
    configurePlayer(player, { currentTime: next });
    setPosition({ currentTime: next });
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
        fullscreenOptions={{ enable: !isPreviewMode && !passive }}
        allowsPictureInPicture={false}
      />
    ),
    [player, flightHostId, isPreviewMode, passive, desiredSource, fallbackSrc, handleSourceError],
  );

  const MuteIcon = isMuted ? OxyVolumeMute : RiVolumeUpLine;

  const picture = (
    <>
      {flightHostId === undefined ? (
        <PlaybackVideoView
          ref={videoViewRef}
          source={desiredSource}
          fallbackSource={fallbackSrc}
          onSourceError={handleSourceError}
          player={player}
          style={styles.video}
          contentFit={contentFit}
          nativeControls={false}
          fullscreenOptions={{ enable: !isPreviewMode && !passive }}
          allowsPictureInPicture={!!pip && !hasError}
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

      {hasError && !renderControls && <VideoUnavailable />}
    </>
  );
  // Render the frame from the controls. Moving the picture between its
  // inline parent and the native portal never replaces the playback session.
  function renderSurface(overlay: React.ReactElement | null) {
    const surface = (
      <View
        ref={containerRef}
        style={[styles.container, style]}
        {...(Platform.OS === 'web' && (passive || isPreviewMode)
          ? { dataSet: { videoPreview: 'true' } }
          : undefined)}
      >
        {picture}
        {overlay}
      </View>
    );
    return present ? present(surface) : surface;
  }
  if (passive) return renderSurface(null);
  if (renderControls && !isPreviewMode) {
    return renderControls(
      {
        player,
        playing: isPlaying,
        muted: isMuted,
        currentTime,
        buffered,
        duration,
        failed: hasError,
        pictureInPicture: hasError ? undefined : pip,
        onPlayingChange: requestPlayback,
        onMutedChange: (next) => {
          if (isMuted !== next) handleMuteToggle();
        },
        onSeek: seek,
        getContainer: () => resolveDomElement(containerRef.current),
        onSystemFullscreen: handleFullscreen,
      },
      renderSurface,
    );
  }
  return renderSurface(
    isPreviewMode ? (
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
      <Pressable style={styles.tapArea} onPress={handleTap}>
        {showControls && (
          <VideoControls
            isPlaying={isPlaying}
            isMuted={isMuted}
            currentTime={currentTime}
            duration={duration}
            onPlayPause={handlePlayPause}
            onMuteToggle={handleMuteToggle}
            onFullscreen={handleFullscreen}
            onScrub={handleProgressBarPress}
            onSkip={skip}
          />
        )}
      </Pressable>
    ),
  );
};

function VideoUnavailable() {
  const { t } = useTranslation();
  return (
    <View
      className="absolute inset-0 items-center justify-center bg-black/60"
      pointerEvents="none"
      accessibilityRole="alert"
    >
      <Text className="text-sm text-white">{t('videos.unavailable')}</Text>
    </View>
  );
}

interface VideoControlsProps {
  isPlaying: boolean;
  isMuted: boolean;
  currentTime: number;
  duration: number;
  onPlayPause: () => void;
  onMuteToggle: () => void;
  onFullscreen: () => void;
  onScrub: (fraction: number) => void;
  onSkip: (seconds: number) => void;
}

function VideoControls({
  isPlaying,
  isMuted,
  currentTime,
  duration,
  onPlayPause,
  onMuteToggle,
  onFullscreen,
  onScrub,
  onSkip,
}: VideoControlsProps) {
  const { t } = useTranslation();
  const MuteIcon = isMuted ? OxyVolumeMute : RiVolumeUpLine;
  const timelineWidth = useRef(0);
  const progress = duration > 0 ? Math.min(1, currentTime / duration) : 0;
  const position = {
    min: 0,
    max: Math.round(duration),
    now: Math.round(Math.min(currentTime, duration)),
  };
  // RN Web forwards the individual ARIA fields. Its Pressable doesn't map
  // the native adjustable actions to keyboard events.
  const webSlider =
    Platform.OS === 'web'
      ? {
          'aria-valuemin': position.min,
          'aria-valuemax': position.max,
          'aria-valuenow': position.now,
          'aria-valuetext': formatDuration(position.now),
          onKeyDown: (event: KeyDownEvent) => {
            switch (event.nativeEvent.key) {
              case 'ArrowRight':
              case 'ArrowUp':
                onSkip(10);
                break;
              case 'ArrowLeft':
              case 'ArrowDown':
                onSkip(-10);
                break;
              case 'Home':
                onScrub(0);
                break;
              case 'End':
                onScrub(1);
                break;
              default:
                return;
            }
            event.preventDefault();
            event.stopPropagation();
          },
        }
      : undefined;

  const timeline = (
    <Pressable
      onLayout={({ nativeEvent }) => {
        timelineWidth.current = nativeEvent.layout.width;
      }}
      accessibilityRole="adjustable"
      accessibilityLabel={t('videos.playbackPosition', { defaultValue: 'Playback position' })}
      accessibilityValue={position}
      {...webSlider}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === 'increment') onSkip(10);
        if (event.nativeEvent.actionName === 'decrement') onSkip(-10);
      }}
      style={styles.progressBarContainer}
      onPress={(event) => {
        const fraction = timelineFraction(event, timelineWidth.current);
        if (fraction !== undefined) onScrub(fraction);
      }}
    >
      <View pointerEvents="none" style={styles.progressBarTrack}>
        <View style={[styles.progressBarFill, { width: `${progress * 100}%` }]} />
        <View style={[styles.progressBarThumb, { left: `${progress * 100}%` }]} />
      </View>
    </Pressable>
  );

  return (
    <View style={styles.controlsOverlay}>
      <VideoPlayPauseButton playing={isPlaying} onPress={onPlayPause} />
      <View style={styles.bottomBar}>
        <View style={styles.inlineUtilities}>
          <Text style={styles.timeText}>{formatDuration(currentTime)}</Text>
          {timeline}
          <Text style={styles.timeText}>{formatDuration(duration)}</Text>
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
