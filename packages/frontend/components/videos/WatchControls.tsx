import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useEventListener } from 'expo';
import { useTranslation } from 'react-i18next';
import {
  VideoControls,
  type VideoControlsProps,
  type VideoTrackSelection,
  type VideoSuggestion,
} from '@oxy.so/bloom/video-controls';
import type { PlaybackControls } from '@/components/common/VideoPlayer';
import { setVideoPlayerSetting } from '@/lib/videoPlayerSettings';
import type { WatchStage } from './watchStage';
import type { WatchMedia } from './watchMedia';
import { WatchCaptions } from './WatchCaptions';
import { useWatchTracks } from './useWatchTracks';
import { useWatchPictureInPicture } from './useWatchPictureInPicture';
import type { WatchProgressCallback } from './useWatchProgress';

interface Props {
  state: PlaybackControls;
  renderSurface: VideoControlsProps['renderSurface'];
  stage: WatchStage;
  media?: WatchMedia;
  claim: (pause: () => void) => void;
  release: () => void;
  retry: () => void;
  report?: WatchProgressCallback;
  captionLanguage: string | null;
  onCaptionLanguageChange: (language: string | null) => void;
  autoplay: boolean;
  onAutoplayChange: (enabled: boolean) => void;
  suggestions?: readonly VideoSuggestion[];
  onSuggestionPress?: (item: VideoSuggestion) => void;
}

export function WatchControls({
  state,
  renderSurface,
  stage,
  media,
  claim,
  release,
  retry,
  report,
  captionLanguage,
  onCaptionLanguageChange,
  autoplay,
  onAutoplayChange,
  suggestions,
  onSuggestionPress,
}: Props) {
  const { player, playing, muted, currentTime, duration, failed, onSeek: seek } = state;
  const { t } = useTranslation();
  const labels = useMemo(() => ({ seek: t('videos.playbackPosition') }), [t]);
  const tracks = useWatchTracks(state, media?.filmAudio);
  const [rate, setRate] = useState(() => player.playbackRate || 1);
  const [volume, setVolume] = useState(() => player.volume ?? 1);
  const [loop, setLoop] = useState(() => player.loop);
  const [ended, setEnded] = useState(false);
  const clock = media?.clock;
  useEffect(() => {
    if (failed) return;
    clock?.update(currentTime);
    report?.(currentTime, duration, playing, ended);
  }, [clock, report, failed, currentTime, duration, playing, ended]);
  const [waiting, setWaiting] = useState(() => player.status === 'loading');
  // The settings menu should not rebuild on every timeUpdate. Keep decoder
  // access current without replacing the controls passed to that menu.
  const current = useRef(state);
  useLayoutEffect(() => {
    current.current = state;
  }, [state]);
  const changePictureInPicture = useWatchPictureInPicture(
    current,
    state.pictureInPicture?.onChange,
  );
  const changeFullscreen = useCallback(
    (enabled: boolean) => stage.change(enabled, current.current),
    [stage],
  );
  const changeRate = useCallback(
    (next: number) => {
      setVideoPlayerSetting(player, 'playbackRate', next);
      setRate(next);
    },
    [player],
  );
  const changeLoop = useCallback(
    (next: boolean) => {
      setVideoPlayerSetting(player, 'loop', next);
      setLoop(next);
    },
    [player],
  );
  const changePosition = useCallback(
    (time: number) => {
      if (!Number.isFinite(time) || duration <= 0) return;
      setEnded(false);
      seek(time);
    },
    [duration, seek],
  );
  useLayoutEffect(() => {
    if (!clock || failed || !Number.isFinite(duration) || duration <= 0) return;
    return clock.bindSeek(duration, changePosition);
  }, [clock, changePosition, duration, failed]);
  const changeVolume = useCallback(
    (next: number) => {
      setVideoPlayerSetting(player, 'volume', next);
      setVolume(next);
    },
    [player],
  );

  useEventListener(player, 'playToEnd', () => {
    if (player.loop) return;
    setEnded(true);
    release();
  });
  useEventListener(player, 'playingChange', ({ isPlaying }) => {
    if (isPlaying) setEnded(false);
    else release();
  });
  useEventListener(player, 'playbackRateChange', ({ playbackRate }) => setRate(playbackRate));
  useEventListener(player, 'volumeChange', (event) => setVolume(event.volume));
  useEventListener(player, 'statusChange', ({ status }) => setWaiting(status === 'loading'));
  useEffect(() => {
    if (!playing || muted || failed) release();
    // Entering the system window and pressing Play in it bypass the in-page controls.
    else if (state.pictureInPicture?.active) claim(() => current.current.onPlayingChange(false));
  }, [playing, muted, failed, release, claim, state.pictureInPicture?.active]);
  const onPlayingChange = (next: boolean) => {
    if (next) {
      setEnded(false);
      if (!muted) claim(() => state.onPlayingChange(false));
    } else release();
    state.onPlayingChange(next);
  };
  const sidecars = media?.captions;
  const selected = sidecars?.find((track) => track.language === captionLanguage);
  const selectedLanguage = selected?.language ?? null;
  const streamCaptions = tracks.captions;
  const captionOptions = useMemo(
    () =>
      sidecars?.map((track) => ({
        id: track.language,
        label: track.label || track.language,
      })),
    [sidecars],
  );
  const captions = useMemo<VideoTrackSelection | undefined>(
    () =>
      captionOptions?.length
        ? {
            selected: selectedLanguage,
            options: captionOptions,
            onChange: onCaptionLanguageChange,
          }
        : streamCaptions,
    [captionOptions, selectedLanguage, onCaptionLanguageChange, streamCaptions],
  );

  return (
    <VideoControls
      {...tracks}
      testID="watch-player-controls"
      labels={labels}
      playing={playing}
      muted={muted}
      currentTime={currentTime}
      duration={duration}
      buffered={state.buffered}
      waiting={waiting}
      ended={ended}
      failed={failed}
      onRetry={retry}
      onPlayingChange={onPlayingChange}
      onMutedChange={(value) => {
        if (!value && playing) claim(() => state.onPlayingChange(false));
        else if (value) release();
        state.onMutedChange(value);
      }}
      onSeek={changePosition}
      volume={volume}
      onVolumeChange={changeVolume}
      playbackRate={rate}
      onPlaybackRateChange={changeRate}
      loop={loop}
      onLoopChange={changeLoop}
      chapters={media?.chapters}
      skipRanges={media?.skipRanges}
      captions={captions}
      caption={
        selected && <WatchCaptions key={selected.url} time={currentTime} url={selected.url} />
      }
      renderSurface={renderSurface}
      fullscreen={stage.fullscreen}
      onFullscreenChange={changeFullscreen}
      pictureInPicture={state.pictureInPicture?.active}
      onPictureInPictureChange={changePictureInPicture}
      autoplay={autoplay}
      onAutoplayChange={onSuggestionPress ? onAutoplayChange : undefined}
      suggestions={suggestions}
      onSuggestionPress={onSuggestionPress}
    />
  );
}
