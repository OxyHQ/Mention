import type { AudioPreviewOptions } from '@oxy.so/bloom/audio-player';
import type HlsJs from 'hls.js';
import { startAudioUrl } from '@/lib/audioUrlPlayback';
import { loadHls } from '@/lib/hlsPlayback.web';
import { isHlsSource } from '@/utils/hlsSource';

/**
 * A radio station's stream in a browser. A plain stream (mp3, aac) plays in an
 * `<audio>` element like any audio. An HLS playlist does not play in Chrome or
 * Firefox, so it is decoded in JS by hls.js, loaded through the app's one
 * `import('hls.js')` site (`hlsPlayback.web`) so the demuxer stays out of first
 * paint; Safari decodes it natively. The stream comes from the station itself.
 */
export const startRadioStream: AudioPreviewOptions['start'] = (source, update) => {
  if (!isHlsSource(source)) return startAudioUrl(source, update);

  const audio = new Audio();
  audio.preload = 'none';
  let decoder: HlsJs | undefined;
  let disposed = false;

  audio.addEventListener('playing', () => update('playing'));
  audio.addEventListener('waiting', () => update('loading'));
  audio.addEventListener('ended', () => update('ended'));
  audio.addEventListener('error', () => update({ error: audio.error ?? new Error('audio error') }));

  const play = () => audio.play().catch((error: unknown) => update({ error }));

  if (audio.canPlayType('application/vnd.apple.mpegurl')) {
    audio.src = source;
    void play();
  } else {
    loadHls()
      .then((Hls) => {
        if (disposed) return;
        if (!Hls.isSupported()) {
          update({ error: new Error('HLS is not supported in this browser') });
          return;
        }
        decoder = new Hls();
        decoder.on(Hls.Events.ERROR, (_event, data) => {
          if (data.fatal) update({ error: data.error ?? new Error(data.details) });
        });
        decoder.loadSource(source);
        decoder.attachMedia(audio);
        void play();
      })
      .catch((error: unknown) => update({ error }));
  }

  return () => {
    disposed = true;
    decoder?.destroy();
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
  };
};
