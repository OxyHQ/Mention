import { describe, expect, it } from 'vitest';
import { ebuStlToVtt, parseEbuStl } from '../../../services/watch/ebuStl';

const ascii = (text: string, length: number): number[] =>
  Array.from(text.padEnd(length, ' ')).map((char) => char.charCodeAt(0));

/** A GSI block: its disk format, character code table and start-of-programme time code. */
function gsi({ format = 'STL25.01', table = '00', programme = '00000000' } = {}): Uint8Array {
  const block = new Uint8Array(1024).fill(0x20);
  block.set(ascii('850', 3), 0);
  block.set(ascii(format, 8), 3);
  block.set(ascii(table, 2), 12);
  block.set(ascii(programme, 8), 256);
  return block;
}

/** A TTI block: its extension number, comment flag, time codes (h, m, s, frames) and text bytes. */
function tti(
  text: number[],
  {
    extension = 0xff,
    comment = 0,
    from = [0, 0, 1, 0],
    to = [0, 0, 2, 0],
  }: { extension?: number; comment?: number; from?: number[]; to?: number[] } = {},
): Uint8Array {
  const block = new Uint8Array(128).fill(0x8f);
  block.set([0, 1, 0, extension, 0, ...from, ...to, 11, 2, comment], 0);
  block.set(text, 16);
  return block;
}

const file = (header: Uint8Array, ...blocks: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(header.length + blocks.length * 128);
  out.set(header, 0);
  for (const [index, block] of blocks.entries()) out.set(block, header.length + index * 128);
  return out;
};

const text = (value: string): number[] => Array.from(value).map((char) => char.charCodeAt(0));

describe('EBU STL to WebVTT', () => {
  it('reads time codes in the file’s frame rate, and the control codes as markup', () => {
    const stl = file(
      gsi(),
      tti([0x80, ...text('So these guys?'), 0x81, 0x8a, ...text('A & B <c>')], {
        from: [0, 1, 25, 12],
        to: [1, 0, 28, 10],
      }),
    );
    expect(ebuStlToVtt(stl)).toBe(
      'WEBVTT\n\n00:01:25.480 --> 01:00:28.400\n<i>So these guys?</i>\nA &amp; B &lt;c&gt;\n',
    );
  });

  it('reads ISO 6937, not the code page the file names: accents are prefix bytes', () => {
    const [cue] = parseEbuStl(
      file(
        gsi(),
        tti([
          ...text('S'),
          0xca,
          0x61,
          ...text(' pr'),
          0xf1,
          ...text('cis, '),
          0xf9,
          ...text('l '),
          0xc2,
          0x65,
          0xb9,
        ]),
      ),
    );
    expect(cue?.text).toBe('Så præcis, øl é’');
  });

  it('joins a subtitle’s extension blocks, and drops comments, user data and empty cues', () => {
    const cues = parseEbuStl(
      file(
        gsi(),
        tti(text('one '), { extension: 0x00 }),
        tti(text('two')),
        tti(text('a note'), { comment: 1 }),
        tti(text('data'), { extension: 0xfe }),
        tti([]),
      ),
    );
    expect(cues.map((cue) => cue.text)).toEqual(['one two']);
  });

  it('counts from the programme’s start time code', () => {
    const cues = parseEbuStl(
      file(
        gsi({ programme: '10000000' }),
        tti(text('x'), { from: [10, 0, 1, 0], to: [10, 0, 2, 0] }),
      ),
    );
    expect(cues[0]).toMatchObject({ startMs: 1000, endMs: 2000 });
  });

  it('shifts every cue, and refuses a cue that would start before the picture', () => {
    const stl = file(gsi(), tti(text('x')));
    expect(ebuStlToVtt(stl, 500)).toContain('00:00:01.500 --> 00:00:02.500');
    expect(() => ebuStlToVtt(stl, -1500)).toThrow('a cue runs');
  });

  it('refuses a table or format it does not read, rather than guess', () => {
    expect(() => parseEbuStl(file(gsi({ table: '01' }), tti(text('x'))))).toThrow('not Latin');
    expect(() => parseEbuStl(file(gsi({ format: 'STL24.01' }), tti(text('x'))))).toThrow(
      'unsupported format',
    );
    expect(() => parseEbuStl(new Uint8Array(10))).toThrow('shorter');
  });
});
