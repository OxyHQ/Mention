/**
 * A catalog film's subtitle tracks (docs/film-catalog.md "Subtitles"): converting a source's SRT to
 * the WebVTT Mention serves.
 */

/**
 * An SRT as WebVTT: the header, its times' decimal comma as a point, and a blank line before every cue
 * (a cue number followed by its timing line) that a publisher's file ran into the previous cue without
 * one, as the Hungarian and Bulgarian tracks of La Educación Prohibida do.
 */
export function srtToVtt(srt: string): string {
  const body = srt
    .replace(/^\uFEFF/, '')
    .replace(/\r/g, '')
    .trim()
    .replace(/([^\n])\n(?=\d+\n\d{2}:\d{2}:\d{2}[,.]\d{3} -->)/g, '$1\n\n');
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

/**
 * A publisher's subtitle file as text: UTF-8 unless its definition names the encoding it was saved in (a WHATWG
 * label: `windows-1252`, `windows-1251`). Strict: a file that is not what its label says stops the run, since
 * a wrongly decoded track would ship wrong characters.
 */
export function decodeSubtitleFile(bytes: Uint8Array, encoding = 'utf-8'): string {
  return new TextDecoder(encoding, { fatal: true }).decode(bytes);
}
