/**
 * A catalog film's subtitle tracks (docs/film-catalog.md "Subtitles"): converting a source's SRT to
 * the WebVTT Mention serves.
 */

/** An SRT as WebVTT: the header, and its times' decimal comma as a point. */
export function srtToVtt(srt: string): string {
  const body = srt
    .replace(/^\uFEFF/, '')
    .replace(/\r/g, '')
    .trim();
  return `WEBVTT\n\n${body.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2')}\n`;
}

/**
 * A publisher's subtitle file as the WebVTT Mention serves: an SRT converted ({@link srtToVtt}), a WebVTT
 * file kept as it is (its byte order mark and carriage returns dropped).
 */
export function subtitleToVtt(file: string): string {
  const text = file.replace(/^\uFEFF/, '').replace(/\r/g, '');
  return text.startsWith('WEBVTT') ? `${text.trim()}\n` : srtToVtt(text);
}

/** A subtitle file (SRT or WebVTT) without the cues that give a person's email address (a translator's contact line). */
export function withoutContactCues(srt: string): string {
  return srt
    .replace(/\r/g, '')
    .split(/\n{2,}/)
    .filter((cue) => !/\S+@\S+\.\S+/.test(cue))
    .join('\n\n');
}
