/**
 * EBU STL (EBU Tech 3264) subtitle files as the WebVTT Mention serves (docs/film-catalog.md
 * "Subtitles"). Netflix publishes its open content's subtitles as STL.
 *
 * A file is a 1024-byte GSI block (its frame rate, character code table, start-of-programme
 * time code) and 128-byte TTI blocks (one subtitle each, or several for a long one): a binary
 * in-time and out-time code in the GSI's frame rate (`STL25.01`: 25 frames a second), a
 * justification and a 112-byte text field. Text is 8-bit: ISO 6937 for the Latin table, in which
 * an accent is a byte of its own before its letter (0xCA 'a' is å) and 0x80-0x8F are control
 * codes (italics, underline, boxing, new line, unused). The file's code page number
 * (`CPN`: 437, 865…) is not the encoding of its text. Only the Latin table is read: another
 * (Cyrillic, Arabic, Greek, Hebrew) is refused rather than guessed.
 */

const GSI_LENGTH = 1024;
const TTI_LENGTH = 128;
const TEXT_OFFSET = 16;

/** ISO 6937 (EBU's Latin table) from 0xA0, sixteen bytes a row; `\0` is a byte the table does not define (0xC0–0xCF are the diacritic prefixes, in {@link ACCENTS}). */
const LATIN_ROWS = [
  '\u00a0¡¢£$¥\0§¤‘“«←↑→↓',
  '°±²³×µ¶·÷’”»¼½¾¿',
  '\0'.repeat(16),
  '―¹®©™♪¬¦\0\0\0\0⅛⅜⅝⅞',
  'ΩÆĐªĦ\0ĲĿŁØŒºÞŦŊŉ',
  'ĸæđðħıĳŀłøœßþŧŋ\u00ad',
];
const LATIN = LATIN_ROWS.join('');

/** The diacritic bytes of ISO 6937, as the combining marks they put on the letter that follows. */
const ACCENTS: Readonly<Record<number, string>> = {
  193: '\u0300',
  194: '\u0301',
  195: '\u0302',
  196: '\u0303',
  197: '\u0304',
  198: '\u0306',
  199: '\u0307',
  200: '\u0308',
  202: '\u030a',
  203: '\u0327',
  205: '\u030b',
  206: '\u0328',
  207: '\u030c',
};

/** A byte of 0xA0–0xFF in ISO 6937 ('' when the table defines none). */
const latin = (byte: number): string => {
  const char = LATIN[byte - 0xa0] ?? '\0';
  return char === '\0' ? '' : char;
};

/** One subtitle of the file, its times in milliseconds from the start of the programme. */
export interface StlCue {
  startMs: number;
  endMs: number;
  text: string;
}

const ascii = (bytes: Uint8Array, from: number, to: number): string =>
  String.fromCharCode(...bytes.subarray(from, to)).trim();

/** The text of a TTI block's field: ISO 6937 with its control codes, as WebVTT markup. */
function decodeText(field: Uint8Array): string {
  let out = '';
  let italic = false;
  let underline = false;
  let accent = '';
  for (const byte of field) {
    if (byte === 0x8f) continue; // unused filler
    if (byte === 0x8a) {
      out += '\n';
    } else if (byte === 0x80 || byte === 0x81) {
      if ((byte === 0x80) !== italic) out += byte === 0x80 ? '<i>' : '</i>';
      italic = byte === 0x80;
    } else if (byte === 0x82 || byte === 0x83) {
      if ((byte === 0x82) !== underline) out += byte === 0x82 ? '<u>' : '</u>';
      underline = byte === 0x82;
    } else if (byte < 0x20 || (byte >= 0x7f && byte < 0xa0)) {
    } else if (ACCENTS[byte]) {
      accent = ACCENTS[byte] ?? '';
    } else {
      const char = byte < 0x7f ? String.fromCharCode(byte) : latin(byte);
      out += char === '&' ? '&amp;' : char === '<' ? '&lt;' : char === '>' ? '&gt;' : char;
      if (accent && char) out += accent;
      accent = '';
    }
  }
  if (italic) out += '</i>';
  if (underline) out += '</u>';
  return out.normalize('NFC');
}

/** The framerate of a GSI's disk format code (`STL25.01`), in frames a second. */
function frameRate(dfc: string): number {
  const match = /^STL(\d{2})\.01$/.exec(dfc);
  const rate = match ? Number(match[1]) : Number.NaN;
  if (rate !== 25 && rate !== 30) throw new Error(`EBU STL: unsupported format ${dfc || 'none'}`);
  return rate;
}

/** A time code's four binary bytes (hours, minutes, seconds, frames) as milliseconds. */
function timeCode(bytes: Uint8Array, at: number, fps: number): number {
  const [h = 0, m = 0, s = 0, f = 0] = bytes.subarray(at, at + 4);
  if (f >= fps || s > 59 || m > 59) throw new Error('EBU STL: time code out of range');
  return ((h * 60 + m) * 60 + s) * 1000 + Math.round((f * 1000) / fps);
}

/** The cues of an EBU STL file, in order, times from the start of the programme. */
export function parseEbuStl(file: Uint8Array): StlCue[] {
  if (file.length < GSI_LENGTH) throw new Error('EBU STL: shorter than its GSI block');
  const fps = frameRate(ascii(file, 3, 11));
  const table = ascii(file, 12, 14);
  if (table !== '00') throw new Error(`EBU STL: character code table ${table} is not Latin`);
  const programme = ascii(file, 256, 264); // TCP: time of day of the programme's first frame
  const offset = /^\d{8}$/.test(programme)
    ? timeCode(
        Uint8Array.from([0, 1, 2, 3].map((i) => Number(programme.slice(i * 2, i * 2 + 2)))),
        0,
        fps,
      )
    : 0;
  const cues: StlCue[] = [];
  let pending: Uint8Array[] = [];
  for (let at = GSI_LENGTH; at + TTI_LENGTH <= file.length; at += TTI_LENGTH) {
    const block = file.subarray(at, at + TTI_LENGTH);
    const extension = block[3] ?? 0xff; // 0xFF: the subtitle's last block
    if (extension === 0xfe) continue; // user data
    pending.push(block.subarray(TEXT_OFFSET));
    if (extension !== 0xff) continue;
    const blocks = pending;
    pending = [];
    if (block[15] === 1) continue; // a comment, not a subtitle
    const text = blocks
      .map(decodeText)
      .join('')
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .join('\n');
    if (!text) continue;
    cues.push({
      startMs: timeCode(block, 5, fps) - offset,
      endMs: timeCode(block, 9, fps) - offset,
      text,
    });
  }
  return cues;
}

const pad = (n: number, width = 2) => String(n).padStart(width, '0');
const vttTime = (ms: number): string =>
  `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)}.${pad(ms % 1000, 3)}`;

/** An EBU STL file as the WebVTT Mention serves. `shiftMs` moves every cue (a track that starts off its picture). */
export function ebuStlToVtt(file: Uint8Array, shiftMs = 0): string {
  const cues = parseEbuStl(file).map((cue) => ({
    ...cue,
    startMs: cue.startMs + shiftMs,
    endMs: cue.endMs + shiftMs,
  }));
  for (const cue of cues) {
    if (cue.startMs < 0 || cue.endMs <= cue.startMs) {
      throw new Error(`EBU STL: a cue runs ${cue.startMs}–${cue.endMs} ms`);
    }
  }
  return `WEBVTT\n\n${cues.map((cue) => `${vttTime(cue.startMs)} --> ${vttTime(cue.endMs)}\n${cue.text}`).join('\n\n')}\n`;
}
