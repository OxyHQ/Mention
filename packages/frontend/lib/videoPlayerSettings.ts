import type { VideoPlayer } from 'expo-video';

type PlayerSetting =
  'muted' | 'volume' | 'playbackRate' | 'loop' | 'maxResolution' | 'audioTrack' | 'subtitleTrack';

/** Expo exposes these commands as setters on its native player handle.
 * Invoke them from playback events or effects, never while rendering. */
export function setVideoPlayerSetting<Key extends PlayerSetting>(
  player: VideoPlayer,
  setting: Key,
  value: VideoPlayer[Key],
) {
  player[setting] = value;
}
