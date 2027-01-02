import { useLayoutEffect, useRef, useState } from 'react';
import { createAudioPlayer } from 'expo-audio';
import type { HydratedStory } from '@mention/shared-types/story';
import { playbackSession } from '@/lib/playbackSession';

/** Only the server's hydrated preview is playable. A prompt with a song
 * (Add yours music) describes a challenge, not the story's soundtrack. */
export function storySong(item: HydratedStory) {
  const song =
    item.music ??
    item.overlays.find((entry) => entry.kind === 'music' && entry.music?.previewUrl)?.music;
  if (!song?.previewUrl) return;
  try {
    const url = new URL(song.previewUrl);
    if (url.protocol === 'https:' && !url.username && !url.password) return song;
  } catch {
    return;
  }
}

function soundtrack(source: string) {
  const player = createAudioPlayer(source);
  player.loop = true;
  return player;
}

interface StorySound {
  song?: string;
  video: boolean;
  active: boolean;
  muted: boolean;
  onMute: (muted: boolean) => void;
}

/** A single audible source per active page. Holding a story pauses its
 * existing player, switching pages retires it. Only an explicit unmute may
 * interrupt an existing profile or Watch playback session. */
export function useStorySound({ song, video, active, muted, onMute }: StorySound) {
  const [owner] = useState(() => ({}));
  const audio = useRef<ReturnType<typeof soundtrack> | null>(null);
  const explicit = useRef(false);
  const audible = !!(song || video) && active && !muted;
  useLayoutEffect(() => {
    if (!audible) return;
    const requested = explicit.current;
    explicit.current = false;
    if (!requested && playbackSession.hasOther(owner)) {
      onMute(true);
      return;
    }
    let current = true;
    const stop = () => {
      if (!current) return;
      audio.current?.pause();
      onMute(true);
    };
    const release = playbackSession.claim(owner, stop);
    let subscription: { remove(): void } | undefined;
    if (song && !playbackSession.hasOther(owner)) {
      try {
        audio.current ??= soundtrack(song);
        subscription = audio.current.addListener('playbackStatusUpdate', (status) => {
          if (status.error || status.playbackState === 'failed') stop();
        });
        audio.current.play();
      } catch {
        stop();
      }
    }
    return () => {
      current = false;
      subscription?.remove();
      audio.current?.pause();
      release();
    };
  }, [audible, song, owner, onMute]);

  useLayoutEffect(() => {
    if (!song || muted) return;
    return () => {
      audio.current?.remove();
      audio.current = null;
    };
  }, [song, muted]);

  return {
    videoMuted: !audible || !!song,
    toggle:
      video || song
        ? (value: boolean) => {
            explicit.current = !value && active;
            onMute(value);
          }
        : undefined,
  };
}
