/**
 * The ffmpeg command that re-encodes a catalog film's file for streaming (`seedCatalogFilms`,
 * docs/film-catalog.md), and the check of what it wrote. PURE: the seed runs it.
 *
 * Without audio tracks it is the command the seed has always run (one audio stream: the file's own,
 * or the sound a master keeps apart). With them it muxes the feature's own sound and each extra
 * track as AAC streams of one MP4 — the order of the film's `audioTracks`, each tagged with its
 * language (ISO 639-2) and its name (`handler_name`, which is what an MP4 keeps of `title`), the film's own with the default disposition — which
 * Oxy turns into HLS audio renditions.
 */

import type { FilmAudioTrackDefinition, FilmHdrSource } from '../../services/watch/catalogFilms';
import { isExtraAudio, iso6392 } from '../../services/watch/filmAudio';

/** An input the encoder reads: a local path, or an https address it reconnects to; `layout` names its channels when its file's name is one the AAC encoder refuses. */
function inputArgs(from: string, layout?: 'stereo'): string[] {
  return [
    ...(from.startsWith('https:')
      ? ['-reconnect', '1', '-reconnect_on_network_error', '1', '-reconnect_delay_max', '30']
      : []),
    ...(layout ? ['-ch_layout', layout] : []),
    '-i',
    from,
  ];
}

/** An extra track's file, as the encoder reads it. */
export interface ExtraAudioInput {
  /** A local path or an https address. */
  from: string;
  /** Which audio stream of that file. */
  stream: number;
  offsetSec: number;
}

export interface StreamingEncode {
  video: string;
  out: string;
  /** Square pixels of this size, when the source's are not. */
  size?: { width: number; height: number };
  /** The sound of a master that keeps it in a file of its own (its first audio stream). */
  audio?: string;
  /**
   * The channels of `audio` are two and read as stereo: a DCP's Lt/Rt mix is tagged with the
   * "downmix" layout (DL, DR), which the AAC encoder refuses.
   */
  audioLayout?: 'stereo';
  /** Which audio stream of the feature is its own sound (default 0). */
  stream?: number;
  /** The file is HDR it does not tag: the picture is tone mapped to an SDR BT.709 master of `hdr.height` (never with `copyVideo`). */
  hdr?: FilmHdrSource;
  /** The H.264 video stream is kept as it is (the source is H.264, 8-bit, with square pixels). */
  copyVideo?: boolean;
  /** The feature's length: the muxed file never runs past it. */
  durationSec?: number;
  /**
   * Seconds cut from the start of the source (a distributor's logo a public-domain transfer opens
   * with). The cut is the output's, so every stream (an own sound file, the extra tracks) loses the
   * same head, and the picture is re-encoded: a frame-accurate cut, never with `copyVideo`.
   */
  trimStartSec?: number;
  /** The film's audio tracks (the definition's, its own sound first), and the file of each extra one, in order. */
  tracks?: { definitions: readonly FilmAudioTrackDefinition[]; extras: readonly ExtraAudioInput[] };
  /** Whether the feature's own sound is AAC already (it is then copied, never re-encoded). */
  originalIsAac?: boolean;
}

/** The video options of an encode that re-encodes the picture, as the seed has always written them. */
const REENCODE_VIDEO = [
  '-c:v',
  'libx264',
  '-preset',
  'veryfast',
  '-crf',
  '22',
  '-pix_fmt',
  'yuv420p',
];

/**
 * The video options that tone map an untagged HDR file to an SDR BT.709 master. The file's colour is
 * stated first (setparams: it carries none), then each frame is resized to `height` and taken to
 * linear light (zscale, with 100 nits as SDR's white), its primaries to BT.709, its highlights
 * compressed (tonemap), and the result coded as BT.709 limited range, 8-bit 4:2:0 and tagged as
 * such: a plain decode of PQ looks washed out, and a tagged one is what a player and Oxy's
 * transcoder both read right. The frame rate is untouched.
 */
export function hdrToSdrArgs(hdr: FilmHdrSource): string[] {
  const filters = [
    `setparams=color_primaries=${hdr.primaries}:color_trc=${hdr.transfer}:colorspace=${hdr.matrix}:range=tv`,
    `zscale=w=-2:h=${hdr.height}:t=linear:npl=100`,
    'format=gbrpf32le',
    'zscale=p=bt709',
    `tonemap=tonemap=${hdr.tonemap}:desat=0`,
    'zscale=t=bt709:m=bt709:r=tv',
    'format=yuv420p',
    'setsar=1',
  ];
  return [
    '-vf',
    filters.join(','),
    '-colorspace',
    'bt709',
    '-color_primaries',
    'bt709',
    '-color_trc',
    'bt709',
    '-color_range',
    'tv',
  ];
}

/** The ffmpeg arguments of the encode. */
export function streamingEncodeArgs(encode: StreamingEncode): string[] {
  const { video, out, size, audio, audioLayout, tracks, copyVideo, hdr, trimStartSec } = encode;
  if (hdr && copyVideo) throw new Error('an HDR picture is tone mapped, never copied');
  if (trimStartSec !== undefined && (!Number.isFinite(trimStartSec) || trimStartSec < 0)) {
    throw new Error('trimStartSec is a number of seconds, never negative');
  }
  if (trimStartSec && copyVideo) {
    throw new Error('a trimmed start is cut on re-encoded frames, never with a copied picture');
  }
  const trim = trimStartSec ? ['-ss', String(trimStartSec)] : [];
  const base = ['-nostdin', '-loglevel', 'error', '-xerror', ...inputArgs(video)];
  const picture = copyVideo ? ['-c:v', 'copy'] : REENCODE_VIDEO;
  const scale = copyVideo
    ? []
    : hdr
      ? hdrToSdrArgs(hdr)
      : size
        ? ['-vf', `scale=${size.width}:${size.height},setsar=1`]
        : [];
  if (!tracks) {
    return [
      ...base,
      ...(audio ? inputArgs(audio, audioLayout) : []),
      '-map',
      '0:v:0',
      '-map',
      audio ? '1:a:0' : '0:a:0?',
      ...scale,
      ...picture,
      ...(audio ? ['-c:a', 'aac', '-b:a', '192k'] : ['-c:a', 'copy']),
      '-map_chapters',
      '-1',
      ...trim,
      '-movflags',
      '+faststart',
      '-y',
      out,
    ];
  }
  const { definitions, extras } = tracks;
  if (extras.length !== definitions.filter(isExtraAudio).length) {
    throw new Error('one file for each extra audio track');
  }
  // Inputs: 0 the feature, then the master's own sound (if apart), then each extra track's file.
  const ownInput = audio ? 1 : 0;
  const firstExtra = audio ? 2 : 1;
  const inputs = [
    ...(audio ? inputArgs(audio, audioLayout) : []),
    // A track that starts later is delayed by its input timestamps; one that starts earlier loses its head.
    ...extras.flatMap(({ from, offsetSec }) => [
      ...(offsetSec > 0 ? ['-itsoffset', String(offsetSec)] : []),
      ...(offsetSec < 0 ? ['-ss', String(-offsetSec)] : []),
      ...inputArgs(from),
    ]),
  ];
  let extra = 0;
  const maps = definitions.flatMap((track) => {
    if (!isExtraAudio(track)) return ['-map', `${ownInput}:a:${encode.stream ?? 0}`];
    const source = extras[extra];
    const index = firstExtra + extra;
    extra += 1;
    return ['-map', `${index}:a:${source?.stream ?? 0}`];
  });
  const streams = definitions.flatMap((track, index) => [
    `-metadata:s:a:${index}`,
    `language=${iso6392(track.language)}`,
    `-metadata:s:a:${index}`,
    `title=${track.label}`,
    // An MP4 keeps a stream's name only as its handler name (its `title` tag is dropped by the muxer).
    `-metadata:s:a:${index}`,
    `handler_name=${track.label}`,
    `-disposition:a:${index}`,
    index === 0 ? 'default' : '0',
  ]);
  return [
    ...base,
    ...inputs,
    '-map',
    '0:v:0',
    ...maps,
    ...scale,
    ...picture,
    // Every track is AAC; a dub is a stereo mix, the film's own sound keeps its channels.
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    ...definitions.flatMap((track, index) => (isExtraAudio(track) ? [`-ac:a:${index}`, '2'] : [])),
    ...(encode.originalIsAac ? ['-c:a:0', 'copy'] : []),
    ...streams,
    '-map_chapters',
    '-1',
    ...(encode.durationSec ? ['-t', String(encode.durationSec)] : []),
    ...trim,
    '-movflags',
    '+faststart',
    '-y',
    out,
  ];
}

/** An audio stream as ffprobe reports it. */
export interface ProbedAudio {
  codec: string;
  language?: string;
  title?: string;
  default: boolean;
  channels?: number;
}

/**
 * What is wrong with the audio streams of an encoded feature against its film's tracks (none: it is
 * as defined): as many streams as tracks, in order, each tagged with its language and its name, the
 * first the default and no other.
 */
export function audioProblems(
  definitions: readonly FilmAudioTrackDefinition[],
  streams: readonly ProbedAudio[],
): string[] {
  const problems: string[] = [];
  if (streams.length !== definitions.length) {
    problems.push(`${streams.length} audio streams for ${definitions.length} tracks`);
    return problems;
  }
  definitions.forEach((track, index) => {
    const stream = streams[index];
    if (!stream) return;
    if (stream.codec !== 'aac') problems.push(`stream ${index} is ${stream.codec}, not aac`);
    if (stream.language !== iso6392(track.language)) {
      problems.push(
        `stream ${index} language ${stream.language ?? 'none'}, wanted ${iso6392(track.language)}`,
      );
    }
    if (stream.title !== track.label) {
      problems.push(`stream ${index} title "${stream.title ?? ''}", wanted "${track.label}"`);
    }
    if (stream.default !== (index === 0)) {
      problems.push(`stream ${index} ${stream.default ? 'is' : 'is not'} the default`);
    }
  });
  return problems;
}
