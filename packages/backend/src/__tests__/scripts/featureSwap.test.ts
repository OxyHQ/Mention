import { describe, expect, it } from 'vitest';
import {
  awaitLadder,
  ladderReady,
  type LadderWait,
  replacedFeatureMedia,
  stagedFeatureId,
  stagedFeatureName,
} from '../../scripts/lib/featureSwap';
import type { CatalogFilmDefinition } from '../../services/watch/catalogFilms';

const film = (offsetSec: number, source = 'https://cloud.oxy.so/video'): CatalogFilmDefinition =>
  ({
    slug: 'some-film',
    download: { url: source, mime: 'video/mp4' },
    audioTracks: [
      { kind: 'original', language: 'es', label: 'Español' },
      {
        kind: 'dub',
        language: 'pt-BR',
        label: 'Português (Brasil)',
        url: 'https://cloud.oxy.so/dub',
        offsetSec,
        credit: 'x',
        creditUrl: 'https://example.org',
        license: { name: 'CC BY 4.0', url: 'https://example.org/by' },
      },
    ],
  }) as unknown as CatalogFilmDefinition;

describe('the name a rebuilt feature is stored under', () => {
  it('is the same for the same definition and changes with anything the file is made of', () => {
    expect(stagedFeatureName(film(-19.52))).toBe(stagedFeatureName(film(-19.52)));
    expect(stagedFeatureName(film(-19.52))).toMatch(/^some-film-feature-[0-9a-f]{12}\.mp4$/);
    expect(stagedFeatureName(film(-19.52))).not.toBe(stagedFeatureName(film(-19.5)));
    expect(stagedFeatureName(film(-19.52))).not.toBe(
      stagedFeatureName(film(-19.52, 'https://cloud.oxy.so/other')),
    );
  });
});

describe('the feature an earlier run stored', () => {
  const name = 'some-film-feature-abc.mp4';
  it('is the newest active file of that name, and none when there is none', () => {
    const library = [
      { id: 'old', status: 'active', originalName: name, createdAt: '2026-12-31T10:00:00Z' },
      { id: 'new', status: 'active', originalName: name, createdAt: '2026-12-31T12:00:00Z' },
      { id: 'trashed', status: 'trash', originalName: name, createdAt: '2026-12-31T13:00:00Z' },
      {
        id: 'other',
        status: 'active',
        originalName: 'poster.jpg',
        createdAt: '2026-12-31T14:00:00Z',
      },
    ];
    expect(stagedFeatureId(library, name)).toBe('new');
    expect(stagedFeatureId(library, 'missing.mp4')).toBeUndefined();
  });
});

describe('a ladder a feature may be named for', () => {
  it('is whole and carries a rendition as tall as the file', () => {
    expect(ladderReady({ finished: true, heights: [360, 480, 720, 1080] }, 1080)).toBe(true);
    expect(ladderReady({ finished: true, heights: [360, 480, 720] }, 1080)).toBe(false);
    expect(ladderReady({ finished: false, heights: [360, 480, 720, 1080] }, 1080)).toBe(false);
  });

  it('is judged by being whole when the master lists no height or the file has none', () => {
    expect(ladderReady({ finished: true, heights: [] }, 1080)).toBe(true);
    expect(ladderReady({ finished: true, heights: [360] }, undefined)).toBe(true);
  });
});

describe('waiting for a ladder', () => {
  /** Oxy and the CDN as a clock: each look takes `interval`, and `states` is what the looks find. */
  function clock(states: ('none' | 'partial' | 'whole')[]) {
    let now = 0;
    let looks = 0;
    const wait: LadderWait = {
      read: async () => ({
        hlsUrl: states[Math.min(looks, states.length - 1)] === 'none' ? null : 'hls',
      }),
      inspect: async () => {
        const state = states[Math.min(looks++, states.length - 1)];
        return state === 'whole'
          ? { finished: true, heights: [360, 1080] }
          : { finished: false, heights: [360] };
      },
      sleep: async (ms) => {
        now += ms;
        if (states[Math.min(looks, states.length - 1)] === 'none') looks += 1;
      },
      now: () => now,
    };
    return { wait, looks: () => looks };
  }

  it('returns as soon as the ladder is whole, with the heights it offers', async () => {
    const { wait } = clock(['none', 'partial', 'whole']);
    const lines: string[] = [];
    const result = await awaitLadder(
      wait,
      { height: 1080, deadline: 10_000, intervalMs: 1000 },
      (line) => lines.push(line),
    );
    expect(result).toEqual({ ready: true, heights: [360, 1080] });
    expect(lines[0]).toContain('no rung stored yet');
    expect(lines.at(-1)).toContain('whole');
  });

  it('gives up at its deadline and says what it saw, so the run can end before its bound', async () => {
    const { wait } = clock(['partial']);
    const result = await awaitLadder(wait, { height: 1080, deadline: 3500, intervalMs: 1000 });
    expect(result).toEqual({ ready: false, heights: [360] });
  });

  it('judges the ladder by the height Oxy reports once it has probed the file, not the one the caller knew', async () => {
    const wait: LadderWait = {
      read: async () => ({ hlsUrl: 'hls', height: 1080 }),
      inspect: async () => ({ finished: true, heights: [360, 720] }),
      sleep: async () => undefined,
      now: () => 0,
    };
    expect(await awaitLadder(wait, { height: undefined, deadline: 100, intervalMs: 1000 })).toEqual(
      { ready: false, heights: [360, 720] },
    );
  });

  it('counts a look that fails to run as not ready and looks again', async () => {
    let calls = 0;
    const wait: LadderWait = {
      read: async () => ({ hlsUrl: 'hls' }),
      inspect: async () => {
        if (calls++ === 0) throw new Error('socket hang up');
        return { finished: true, heights: [1080] };
      },
      sleep: async () => undefined,
      now: () => 0,
    };
    expect(
      (await awaitLadder(wait, { height: 1080, deadline: 10_000, intervalMs: 1000 })).ready,
    ).toBe(true);
  });
});

describe("the feature's item once the post names the new file", () => {
  it("takes the new file's geometry and stamp and never the old file's stamp", () => {
    const old = {
      id: 'old',
      type: 'video' as const,
      width: 854,
      height: 480,
      durationSec: 8718.7,
      alt: 'La Educación Prohibida',
      hlsReadyAt: '2026-12-31T11:13:57.528Z',
    };
    expect(
      replacedFeatureMedia(old, {
        id: 'new',
        width: 1920,
        height: 1080,
        durationSec: 8718.6,
        mime: 'video/mp4',
        hlsReadyAt: '2026-12-31T16:00:00.000Z',
      }),
    ).toEqual({
      id: 'new',
      type: 'video',
      width: 1920,
      height: 1080,
      durationSec: 8718.6,
      alt: 'La Educación Prohibida',
      mime: 'video/mp4',
      hlsReadyAt: '2026-12-31T16:00:00.000Z',
    });
    expect(replacedFeatureMedia(old, { id: 'new' }).hlsReadyAt).toBeUndefined();
  });
});
