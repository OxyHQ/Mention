import { describe, expect, it } from 'vitest';
import {
  audioProblems,
  hdrToSdrArgs,
  type ProbedAudio,
  streamingEncodeArgs,
} from '../../scripts/lib/filmEncoding';
import type { FilmAudioTrackDefinition } from '../../services/watch/catalogFilms';

const tracks: FilmAudioTrackDefinition[] = [
  { kind: 'original', language: 'en', label: 'English' },
  {
    kind: 'dub',
    language: 'es-419',
    label: 'Español',
    url: 'https://cdn.example/es.m4a',
    credit: 'x',
    creditUrl: 'https://example.org',
    license: { name: 'CC BY 4.0', url: 'https://example.org/by' },
  },
  {
    kind: 'audio-description',
    language: 'en',
    label: 'English (audio description)',
    url: 'https://cdn.example/ad.mp4',
    stream: 1,
    offsetSec: -1.5,
    credit: 'x',
    creditUrl: 'https://example.org',
    license: { name: 'CC BY 4.0', url: 'https://example.org/by' },
  },
];

describe('the streaming encode of a film with one audio track', () => {
  it('is the command the seed has always run: the file’s sound copied', () => {
    expect(streamingEncodeArgs({ video: '/in.webm', out: '/out.mp4' })).toEqual([
      '-nostdin',
      '-loglevel',
      'error',
      '-xerror',
      '-i',
      '/in.webm',
      '-map',
      '0:v:0',
      '-map',
      '0:a:0?',
      '-c:v',
      'libx264',
      '-preset',
      'veryfast',
      '-crf',
      '22',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'copy',
      '-map_chapters',
      '-1',
      '-movflags',
      '+faststart',
      '-y',
      '/out.mp4',
    ]);
  });

  it('squares the pixels, and takes a master’s sound from its own file', () => {
    const args = streamingEncodeArgs({
      video: 'https://cdn.example/master.mov',
      out: '/out.mp4',
      size: { width: 1024, height: 576 },
      audio: 'https://cdn.example/master.wav',
    });
    expect(args).toContain('scale=1024:576,setsar=1');
    expect(args.slice(args.indexOf('-map'), args.indexOf('-map') + 4)).toEqual([
      '-map',
      '0:v:0',
      '-map',
      '1:a:0',
    ]);
    expect(args.join(' ')).toContain('-c:a aac -b:a 192k');
    expect(args.filter((arg) => arg === '-i')).toHaveLength(2);
  });
});

describe('the streaming encode of a film with audio tracks', () => {
  const encode = {
    video: '/in.mp4',
    out: '/out.mp4',
    durationSec: 5902,
    tracks: {
      definitions: tracks,
      extras: [
        { from: '/es.m4a', stream: 0, offsetSec: 0 },
        { from: '/ad.mp4', stream: 1, offsetSec: -1.5 },
      ],
    },
  };

  it('maps the picture and every audio stream in the film’s order', () => {
    const args = streamingEncodeArgs(encode);
    const maps = args.flatMap((arg, i) => (arg === '-map' ? [args[i + 1]] : []));
    expect(maps).toEqual(['0:v:0', '0:a:0', '1:a:0', '2:a:1']);
    expect(args.filter((arg) => arg === '-i')).toHaveLength(3);
  });

  it('tags each stream with its ISO 639-2 language and its name, the film’s own the default', () => {
    const joined = streamingEncodeArgs(encode).join('\u0000');
    for (const [i, language, title] of [
      [0, 'eng', 'English'],
      [1, 'spa', 'Español'],
      [2, 'eng', 'English (audio description)'],
    ] as const) {
      expect(joined).toContain(
        `-metadata:s:a:${i}\u0000language=${language}\u0000-metadata:s:a:${i}\u0000title=${title}\u0000-metadata:s:a:${i}\u0000handler_name=${title}`,
      );
    }
    expect(joined).toContain('-disposition:a:0\u0000default');
    expect(joined).toContain('-disposition:a:1\u00000');
    expect(joined).toContain('-disposition:a:2\u00000');
  });

  it('encodes AAC, downmixes the extra tracks to stereo, never past the feature’s length', () => {
    const args = streamingEncodeArgs(encode);
    expect(args.join(' ')).toContain('-c:a aac -b:a 192k -ac:a:1 2 -ac:a:2 2');
    expect(args.slice(args.indexOf('-t'), args.indexOf('-t') + 2)).toEqual(['-t', '5902']);
    expect(args.join(' ')).not.toContain('-c:a:0 copy');
  });

  it('copies the film’s own sound when it is AAC, and the picture when it need not change', () => {
    const args = streamingEncodeArgs({ ...encode, originalIsAac: true, copyVideo: true });
    expect(args.join(' ')).toContain('-c:a:0 copy');
    expect(args.join(' ')).toContain('-c:v copy');
    expect(args).not.toContain('libx264');
  });

  it('shifts an extra track against the feature: later by its input timestamps, earlier by trimming its head', () => {
    const later = streamingEncodeArgs({
      ...encode,
      tracks: {
        definitions: tracks,
        extras: [
          { from: '/es.m4a', stream: 0, offsetSec: 2.25 },
          { from: '/ad.mp4', stream: 1, offsetSec: -1.5 },
        ],
      },
    }).join(' ');
    expect(later).toContain('-itsoffset 2.25 -i /es.m4a');
    expect(later).toContain('-ss 1.5 -i /ad.mp4');
  });

  it('reads a master’s sound apart: the extras follow it', () => {
    const args = streamingEncodeArgs({ ...encode, audio: '/master.wav' });
    const maps = args.flatMap((arg, i) => (arg === '-map' ? [args[i + 1]] : []));
    expect(maps).toEqual(['0:v:0', '1:a:0', '2:a:0', '3:a:1']);
  });

  it('refuses a file count that is not the extra tracks', () => {
    expect(() =>
      streamingEncodeArgs({ ...encode, tracks: { definitions: tracks, extras: [] } }),
    ).toThrow(/one file/);
  });
});

describe('the start of a streaming encode cut by trimStartSec', () => {
  const after = (args: string[], flag: string) =>
    args.slice(args.indexOf(flag), args.indexOf(flag) + 2);

  it('is the seed’s command with the output cut at the start, after the input and before the file it writes', () => {
    const args = streamingEncodeArgs({ video: '/in.mp4', out: '/out.mp4', trimStartSec: 33 });
    expect(after(args, '-ss')).toEqual(['-ss', '33']);
    expect(args.indexOf('-ss')).toBeGreaterThan(args.indexOf('-i'));
    expect(args.indexOf('-ss')).toBeLessThan(args.indexOf('/out.mp4'));
    expect(args.filter((arg) => arg === '-ss')).toHaveLength(1);
    expect(args).toContain('libx264');
    expect(after(args, '-c:v')).toEqual(['-c:v', 'libx264']);
  });

  it('leaves the command as it was when there is nothing to cut', () => {
    const plain = streamingEncodeArgs({ video: '/in.mp4', out: '/out.mp4' });
    expect(streamingEncodeArgs({ video: '/in.mp4', out: '/out.mp4', trimStartSec: 0 })).toEqual(
      plain,
    );
    expect(
      streamingEncodeArgs({ video: '/in.mp4', out: '/out.mp4', trimStartSec: undefined }),
    ).toEqual(plain);
    expect(plain).not.toContain('-ss');
  });

  it('cuts every stream alike: a master’s own sound and the extra tracks are cut with the picture', () => {
    const args = streamingEncodeArgs({
      video: '/in.mp4',
      out: '/out.mp4',
      audio: '/master.wav',
      trimStartSec: 12.5,
      durationSec: 100,
      tracks: {
        definitions: tracks,
        extras: [
          { from: '/es.m4a', stream: 0, offsetSec: 0 },
          { from: '/ad.mp4', stream: 1, offsetSec: -1.5 },
        ],
      },
    });
    // One cut on the output (each input's own `-ss` is the extra track's head, -1.5 s here).
    expect(args.filter((arg, i) => arg === '-ss' && args[i + 1] === '12.5')).toHaveLength(1);
    expect(args.indexOf('12.5')).toBeGreaterThan(args.lastIndexOf('-i') + 1);
    expect(after(args, '-t')).toEqual(['-t', '100']);
  });

  it('refuses a negative cut and a cut of a copied picture', () => {
    expect(() =>
      streamingEncodeArgs({ video: '/in.mp4', out: '/out.mp4', trimStartSec: -1 }),
    ).toThrow(/never negative/);
    expect(() =>
      streamingEncodeArgs({ video: '/in.mp4', out: '/out.mp4', trimStartSec: Number.NaN }),
    ).toThrow(/never negative/);
    expect(() =>
      streamingEncodeArgs({ video: '/in.mp4', out: '/out.mp4', trimStartSec: 5, copyVideo: true }),
    ).toThrow(/never with a copied picture/);
    // Nothing to cut: a copied picture is fine.
    expect(
      streamingEncodeArgs({ video: '/in.mp4', out: '/out.mp4', trimStartSec: 0, copyVideo: true }),
    ).toContain('copy');
  });
});

describe('the audio of an encoded feature', () => {
  const stream = (over: Partial<ProbedAudio>, index: number): ProbedAudio => ({
    codec: 'aac',
    language: ['eng', 'spa', 'eng'][index],
    title: ['English', 'Español', 'English (audio description)'][index],
    default: index === 0,
    ...over,
  });
  const good = [0, 1, 2].map((i) => stream({}, i));

  it('is as defined', () => {
    expect(audioProblems(tracks, good)).toEqual([]);
  });

  it('is refused when a stream is missing, mislabeled, not AAC or the wrong default', () => {
    expect(audioProblems(tracks, good.slice(0, 2))[0]).toMatch(/2 audio streams for 3 tracks/);
    expect(
      audioProblems(tracks, [
        good[0] as ProbedAudio,
        stream({ language: 'fra' }, 1),
        good[2] as ProbedAudio,
      ])[0],
    ).toMatch(/language fra, wanted spa/);
    expect(
      audioProblems(tracks, [
        good[0] as ProbedAudio,
        stream({ title: 'x' }, 1),
        good[2] as ProbedAudio,
      ])[0],
    ).toMatch(/title "x"/);
    expect(
      audioProblems(tracks, [
        stream({ codec: 'opus' }, 0),
        good[1] as ProbedAudio,
        good[2] as ProbedAudio,
      ])[0],
    ).toMatch(/not aac/);
    expect(
      audioProblems(tracks, [
        stream({ default: false }, 0),
        good[1] as ProbedAudio,
        good[2] as ProbedAudio,
      ])[0],
    ).toMatch(/is not the default/);
  });
});

describe('the SDR master of an untagged HDR file', () => {
  const hdr = {
    transfer: 'smpte2084',
    primaries: 'smpte432',
    matrix: 'bt2020nc',
    height: 1080,
    tonemap: 'hable',
  } as const;

  it('states the file’s colour, tone maps it through linear light and tags the result BT.709', () => {
    const args = hdrToSdrArgs(hdr);
    const filters = (args[args.indexOf('-vf') + 1] ?? '').split(',');
    expect(filters[0]).toBe(
      'setparams=color_primaries=smpte432:color_trc=smpte2084:colorspace=bt2020nc:range=tv',
    );
    expect(filters).toContain('zscale=w=-2:h=1080:t=linear:npl=100');
    expect(filters).toContain('tonemap=tonemap=hable:desat=0');
    expect(filters.slice(-3)).toEqual([
      'zscale=t=bt709:m=bt709:r=tv',
      'format=yuv420p',
      'setsar=1',
    ]);
    expect(args.slice(args.indexOf('-colorspace'))).toEqual([
      '-colorspace',
      'bt709',
      '-color_primaries',
      'bt709',
      '-color_trc',
      'bt709',
      '-color_range',
      'tv',
    ]);
  });

  it('takes the picture from the file and the sound from its own file, never changing the frame rate', () => {
    const args = streamingEncodeArgs({
      video: 'https://cdn.example/hdr.mp4',
      out: '/out.mp4',
      audio: 'https://cdn.example/stereo.mxf',
      hdr,
    });
    expect(args.join(' ')).toContain('-map 0:v:0 -map 1:a:0');
    expect(args).toContain('libx264');
    expect(args.some((arg) => arg.includes('fps') || arg === '-r')).toBe(false);
  });

  it('reads a DCP’s “downmix” channels as stereo, as an input option of the sound file only', () => {
    const args = streamingEncodeArgs({
      video: '/hdr.mp4',
      out: '/out.mp4',
      audio: '/stereo.mxf',
      audioLayout: 'stereo',
      hdr,
    });
    const at = args.indexOf('-ch_layout');
    expect(args.slice(at, at + 4)).toEqual(['-ch_layout', 'stereo', '-i', '/stereo.mxf']);
    expect(args.filter((arg) => arg === '-ch_layout')).toHaveLength(1);
  });

  it('never copies an HDR picture', () => {
    expect(() =>
      streamingEncodeArgs({ video: '/in.mp4', out: '/out.mp4', hdr, copyVideo: true }),
    ).toThrow('tone mapped');
  });
});
