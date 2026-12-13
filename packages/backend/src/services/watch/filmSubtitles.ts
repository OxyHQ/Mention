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
