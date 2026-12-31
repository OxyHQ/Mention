import { beforeEach, describe, expect, it } from 'vitest';
import {
  type FetchLike,
  PENDING_RECHECK_MS,
  forgetHlsLadderVerdicts,
  hlsLadderFinished,
  inspectLadder,
  masterHeights,
  masterRenditions,
} from '../../../services/watch/filmLadder';

const DIR = 'https://cloud.oxy.so/variants/2026/12/e1/abc/video-v2/p1';
const HLS_URL =
  'https://cloud.oxy.so/file?variant=hls_master&revision=2026-12-31T10%3A48%3A35.117Z';
const MASTER = (rungs: string[]) =>
  `#EXTM3U\n#EXT-X-VERSION:3\n${rungs
    .map((rung) => `#EXT-X-STREAM-INF:BANDWIDTH=1000,RESOLUTION=640x360\n${rung}.m3u8`)
    .join('\n')}\n`;

/** A CDN with `files` (path to body); the address's redirect lands on `landing`. */
function cdn(landing: string, files: Record<string, string>) {
  const calls: string[] = [];
  const fetchImpl: FetchLike = async (url, init) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`);
    const target = url === HLS_URL ? `${DIR}/${landing}` : url;
    const body = files[target.slice(DIR.length + 1)];
    return {
      ok: body !== undefined,
      status: body === undefined ? 404 : 200,
      url: target,
      text: async () => body ?? '',
    };
  };
  return { fetchImpl, calls };
}

beforeEach(() => forgetHlsLadderVerdicts());

describe('masterRenditions', () => {
  it('resolves each listed rendition against the master', () => {
    expect(masterRenditions(MASTER(['hls_360p', 'hls_720p']), `${DIR}/hls_master.m3u8`)).toEqual([
      `${DIR}/hls_360p.m3u8`,
      `${DIR}/hls_720p.m3u8`,
    ]);
  });

  it("lists a dub's audio playlist with the video renditions", () => {
    const master = `${MASTER(['hls_360p'])}#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Русский",LANGUAGE="ru",URI="hls_audio_1.m3u8"\n#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="s",NAME="none"\n`;
    expect(masterRenditions(master, `${DIR}/hls_master.m3u8`)).toEqual([
      `${DIR}/hls_360p.m3u8`,
      `${DIR}/hls_audio_1.m3u8`,
    ]);
  });

  it('is null for a playlist that is not a master or lists nothing', () => {
    expect(masterRenditions('<html>', `${DIR}/m.m3u8`)).toBeNull();
    expect(masterRenditions('#EXTM3U\n', `${DIR}/m.m3u8`)).toBeNull();
  });
});

describe('hlsLadderFinished', () => {
  it('is false for a partial master (the first rung stamped, the rest still encoding)', async () => {
    const { fetchImpl } = cdn('hls_master_360p.m3u8', {
      'hls_master_360p.m3u8': MASTER(['hls_360p']),
      'hls_360p.m3u8': '#EXTM3U',
    });
    expect(await hlsLadderFinished(HLS_URL, fetchImpl)).toBe(false);
  });

  it('is true for the whole master whose renditions all answer, and is asked once', async () => {
    const { fetchImpl, calls } = cdn('hls_master.m3u8', {
      'hls_master.m3u8': MASTER(['hls_360p', 'hls_720p']),
      'hls_360p.m3u8': '#EXTM3U',
      'hls_720p.m3u8': '#EXTM3U',
    });
    expect(await hlsLadderFinished(HLS_URL, fetchImpl)).toBe(true);
    expect(await hlsLadderFinished(HLS_URL, fetchImpl)).toBe(true);
    expect(calls).toHaveLength(3);
  });

  it('is false when the master names a rendition the CDN does not have', async () => {
    const { fetchImpl } = cdn('hls_master.m3u8', {
      'hls_master.m3u8': MASTER(['hls_360p', 'hls_720p']),
      'hls_360p.m3u8': '#EXTM3U',
    });
    expect(await hlsLadderFinished(HLS_URL, fetchImpl)).toBe(false);
  });

  it("is false when a dub's audio playlist is missing though the video renditions answer", async () => {
    const master = `${MASTER(['hls_360p'])}#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Dub",LANGUAGE="ru",URI="hls_audio_1.m3u8"\n`;
    const { fetchImpl } = cdn('hls_master.m3u8', {
      'hls_master.m3u8': master,
      'hls_360p.m3u8': '#EXTM3U',
    });
    expect(await hlsLadderFinished(HLS_URL, fetchImpl)).toBe(false);
  });

  it("judges a country-limited film by its master's name when the CDN answers 451 to the backend", async () => {
    const limited =
      (landing: string): FetchLike =>
      async (url) => ({
        ok: false,
        status: 451,
        url: url === HLS_URL ? `${DIR}/${landing}` : url,
        text: async () => '',
      });
    expect(await hlsLadderFinished(HLS_URL, limited('hls_master_360p.m3u8'))).toBe(false);
    forgetHlsLadderVerdicts();
    expect(await hlsLadderFinished(HLS_URL, limited('hls_master.m3u8'))).toBe(true);
  });

  it('is false when the master is missing or is not a master playlist', async () => {
    expect(await hlsLadderFinished(HLS_URL, cdn('hls_master.m3u8', {}).fetchImpl)).toBe(false);
    forgetHlsLadderVerdicts();
    const html = cdn('hls_master.m3u8', { 'hls_master.m3u8': '<html></html>' });
    expect(await hlsLadderFinished(HLS_URL, html.fetchImpl)).toBe(false);
  });

  it('tries once more when a request fails to run, so a blip does not hide a finished film', async () => {
    const { fetchImpl: ok } = cdn('hls_master.m3u8', {
      'hls_master.m3u8': MASTER(['hls_360p']),
      'hls_360p.m3u8': '#EXTM3U',
    });
    let failures = 1;
    const flaky: FetchLike = async (url, init) => {
      if (failures-- > 0) throw new Error('socket hang up');
      return ok(url, init);
    };
    expect(await hlsLadderFinished(HLS_URL, flaky)).toBe(true);
  });

  it('is false, never thrown, when the CDN cannot be reached, and is asked again next time', async () => {
    const down: FetchLike = async () => {
      throw new Error('connect ETIMEDOUT');
    };
    expect(await hlsLadderFinished(HLS_URL, down, 0)).toBe(false);
    const whole = cdn('hls_master.m3u8', {
      'hls_master.m3u8': MASTER(['hls_360p']),
      'hls_360p.m3u8': '#EXTM3U',
    });
    // The failed check is remembered as "not finished" for the recheck interval only.
    expect(await hlsLadderFinished(HLS_URL, whole.fetchImpl, 1)).toBe(false);
    expect(whole.calls).toHaveLength(0);
    expect(await hlsLadderFinished(HLS_URL, whole.fetchImpl, PENDING_RECHECK_MS + 1)).toBe(true);
  });

  it('asks again after the recheck interval, so the film appears when its last rung is stored', async () => {
    const files: Record<string, string> = {
      'hls_master_360p.m3u8': MASTER(['hls_360p']),
      'hls_master.m3u8': MASTER(['hls_360p', 'hls_720p']),
      'hls_360p.m3u8': '#EXTM3U',
    };
    let landing = 'hls_master_360p.m3u8';
    const fetchImpl: FetchLike = (url, init) => cdn(landing, files).fetchImpl(url, init);
    expect(await hlsLadderFinished(HLS_URL, fetchImpl, 0)).toBe(false);
    landing = 'hls_master.m3u8';
    files['hls_720p.m3u8'] = '#EXTM3U';
    expect(await hlsLadderFinished(HLS_URL, fetchImpl, PENDING_RECHECK_MS - 1)).toBe(false);
    expect(await hlsLadderFinished(HLS_URL, fetchImpl, PENDING_RECHECK_MS + 1)).toBe(true);
  });
});

describe('masterHeights', () => {
  it("reads each video rendition's pixel height and nothing else", () => {
    const master = `#EXTM3U
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="audio",NAME="Português",LANGUAGE="por",URI="hls_audio_1.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080
hls_1080p.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360
hls_360p.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=900000
hls_unsized.m3u8
`;
    expect(masterHeights(master)).toEqual([1080, 360]);
  });
});

describe('inspectLadder', () => {
  const master = (heights: number[]) =>
    `#EXTM3U\n${heights
      .map(
        (height) =>
          `#EXT-X-STREAM-INF:BANDWIDTH=1000,RESOLUTION=${Math.round((height * 16) / 9)}x${height}\nhls_${height}p.m3u8`,
      )
      .join('\n')}\n`;

  it('says which heights a whole ladder offers', async () => {
    const { fetchImpl } = cdn('hls_master.m3u8', {
      'hls_master.m3u8': master([360, 1080]),
      'hls_360p.m3u8': '#EXTM3U',
      'hls_1080p.m3u8': '#EXTM3U',
    });
    expect(await inspectLadder(HLS_URL, fetchImpl)).toEqual({
      finished: true,
      heights: [360, 1080],
    });
  });

  it('is not finished while a rung it lists is still missing, and still reports the heights', async () => {
    const { fetchImpl } = cdn('hls_master.m3u8', {
      'hls_master.m3u8': master([360, 1080]),
      'hls_360p.m3u8': '#EXTM3U',
    });
    expect(await inspectLadder(HLS_URL, fetchImpl)).toEqual({
      finished: false,
      heights: [360, 1080],
    });
  });

  it('is not finished under a partial master', async () => {
    const { fetchImpl } = cdn('hls_master_360p.m3u8', {
      'hls_master_360p.m3u8': master([360]),
      'hls_360p.m3u8': '#EXTM3U',
    });
    expect(await inspectLadder(HLS_URL, fetchImpl)).toEqual({ finished: false, heights: [] });
  });
});
