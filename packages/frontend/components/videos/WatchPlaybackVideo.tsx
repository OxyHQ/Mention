import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import VideoPlayer from '@/components/common/VideoPlayer';
import { playbackSession } from '@/lib/playbackSession';
import { Storage } from '@/utils/storage';
import { WatchControls } from './WatchControls';
import type { WatchMedia } from './watchMedia';
import { useWatchStage } from './watchStage';
import { useWatchQueue } from './watchQueue';
import { watchTarget } from '@/components/watch/watchRoutes';
import { useRouter } from '@/lib/navigation/router';
import type { VideoPreview } from './watchVideo';
import { useWatchProgress } from './useWatchProgress';

export type WatchPlaybackSource = Pick<VideoPreview, 'source'> &
  Partial<Pick<VideoPreview, 'fallbackSource' | 'poster'>> & {
    startAt?: number;
    media?: WatchMedia;
  };

const AUTOPLAY = 'pref:watch:autoplay';
const CAPTIONS = 'pref:watch:captions';

function usePreference<T>(key: string, initial: T) {
  const [value, setValue] = useState(initial);
  const changed = useRef(false);
  useEffect(() => {
    let alive = true;
    void Storage.get<T>(key).then((saved) => {
      if (alive && !changed.current && saved !== null) setValue(saved);
    });
    return () => {
      alive = false;
    };
  }, [key]);
  const update = useCallback(
    (next: T) => {
      changed.current = true;
      setValue(next);
      void Storage.set(key, next);
    },
    [key],
  );
  return [value, update] as const;
}

export function WatchPlaybackVideo({
  video,
  onPlaybackStart,
  allowAdvance = true,
  allowPictureInPicture = false,
}: {
  video: WatchPlaybackSource;
  onPlaybackStart?: () => void;
  allowAdvance?: boolean;
  /** Only the web surface opts in, under the same policy as its persistent dock. */
  allowPictureInPicture?: boolean;
}) {
  const [attempt, setAttempt] = useState(0);
  const [outside, setOutside] = useState(false);
  const stage = useWatchStage(allowAdvance);
  const progress = useWatchProgress(video.media?.history);
  const router = useRouter();
  // An offscreen detail can stay mounted on native, or dock on the web.
  // Only an active detail is allowed to navigate when the countdown ends.
  const suggestions = useWatchQueue(allowAdvance ? video.media?.queueKey : undefined);
  const [autoplay, setAutoplay] = usePreference(AUTOPLAY, true);
  const [captionLanguage, setCaptionLanguage] = usePreference<string | null>(CAPTIONS, null);
  const [owner] = useState(() => ({}));
  const lease = useRef<(() => void) | null>(null);
  const claim = useCallback(
    (pause: () => void) => {
      lease.current = playbackSession.claim(owner, pause);
    },
    [owner],
  );
  const release = useCallback(() => {
    lease.current?.();
    lease.current = null;
  }, []);
  useEffect(() => release, [release]);
  const occupied = useSyncExternalStore(
    playbackSession.subscribe,
    () => playbackSession.hasOther(owner),
    () => false,
  );

  return (
    <VideoPlayer
      key={attempt}
      src={video.source}
      startAt={video.startAt ?? progress.resume}
      fallbackSrc={video.fallbackSource}
      poster={video.poster}
      contentFit="contain"
      onPlaybackStart={onPlaybackStart}
      pictureInPicture={
        allowPictureInPicture ? { active: outside, onChange: setOutside } : undefined
      }
      autoPlay={!occupied}
      present={stage.present}
      onAspectRatio={stage.onAspectRatio}
      renderControls={(state, renderSurface) => (
        <WatchControls
          state={state}
          renderSurface={renderSurface}
          stage={stage}
          media={video.media}
          report={progress.report}
          suggestions={suggestions}
          onSuggestionPress={
            suggestions?.length
              ? (item) => {
                  const target = suggestions.find((next) => next.id === item.id);
                  if (target)
                    router.push(target.destination ?? watchTarget(target.id, target.mediaIndex));
                }
              : undefined
          }
          autoplay={autoplay}
          onAutoplayChange={setAutoplay}
          captionLanguage={captionLanguage}
          onCaptionLanguageChange={setCaptionLanguage}
          claim={claim}
          release={release}
          retry={() => setAttempt((n) => n + 1)}
        />
      )}
      style={{ width: '100%', height: '100%' }}
    />
  );
}
