import { describe, expect, it } from 'bun:test';
import { CATALOG_FILMS, type CatalogFilmDefinition } from '../../../services/watch/catalogFilms';
import {
  assertFilmAudioTracks,
  iso6392,
  primaryLanguage,
  storedAudioTracks,
} from '../../../services/watch/filmAudio';

const base = CATALOG_FILMS.find((film) => film.slug === 'pendatang') as CatalogFilmDefinition;

const dub = {
  kind: 'dub' as const,
  language: 'es',
  label: 'Español',
  url: 'https://cdn.example/dub-es.m4a',
  credit: 'Doblaje de Kuman Pictures, CC BY 3.0',
  creditUrl: 'https://example.org/dub',
  license: { name: 'CC BY 3.0', url: 'https://creativecommons.org/licenses/by/3.0/' },
};

const withTracks = (
  overrides: Partial<CatalogFilmDefinition> = {},
  extra: unknown[] = [dub],
): CatalogFilmDefinition =>
  ({
    ...base,
    audioTracks: [{ kind: 'original', language: 'ms', label: 'Bahasa Melayu' }, ...extra],
    ...overrides,
  }) as CatalogFilmDefinition;

describe('a film’s audio tracks', () => {
  it('are accepted: the film’s own sound first and an official dub', () => {
    expect(() => assertFilmAudioTracks(withTracks())).not.toThrow();
    expect(() => assertFilmAudioTracks(base)).not.toThrow();
  });

  it('are two or more, the film’s own first and once', () => {
    expect(() => assertFilmAudioTracks(withTracks({}, []))).toThrow(/one audio track states none/);
    expect(() => assertFilmAudioTracks({ ...base, audioTracks: [dub, dub] as never })).toThrow(
      /comes first/,
    );
    expect(() =>
      assertFilmAudioTracks(
        withTracks({}, [{ kind: 'original', language: 'en', label: 'English' }]),
      ),
    ).toThrow(/exactly one track is the original/);
  });

  it('each have a language, a name of their own and a credited source', () => {
    expect(() => assertFilmAudioTracks(withTracks({}, [{ ...dub, language: 'e s' }]))).toThrow(
      /BCP 47/,
    );
    expect(() => assertFilmAudioTracks(withTracks({}, [{ ...dub, language: 'xx' }]))).toThrow(
      /ISO 639-2/,
    );
    expect(() => assertFilmAudioTracks(withTracks({}, [{ ...dub, label: ' ' }]))).toThrow(
      /no label/,
    );
    expect(() =>
      assertFilmAudioTracks(withTracks({}, [{ ...dub, label: 'bahasa melayu' }])),
    ).toThrow(/two tracks are named/);
    expect(() => assertFilmAudioTracks(withTracks({}, [{ ...dub, url: 'http://x/y' }]))).toThrow(
      /https/,
    );
    expect(() => assertFilmAudioTracks(withTracks({}, [{ ...dub, credit: '' }]))).toThrow(/credit/);
    expect(() =>
      assertFilmAudioTracks(withTracks({}, [{ ...dub, license: { name: '', url: '' } }])),
    ).toThrow(/license/);
    expect(() => assertFilmAudioTracks(withTracks({}, [{ ...dub, stream: -1 }]))).toThrow(/stream/);
    expect(() => assertFilmAudioTracks(withTracks({}, [{ ...dub, offsetSec: 601 }]))).toThrow(
      /offsetSec/,
    );
    expect(() =>
      assertFilmAudioTracks(withTracks({}, [{ ...dub, offsetSec: -2.5, stream: 1 }])),
    ).not.toThrow();
  });

  it('never add a dub to a NoDerivatives film unless the licensor published it', () => {
    const noDerivatives = { licenseId: 'CC-BY-ND-2.0' as const };
    expect(() => assertFilmAudioTracks(withTracks(noDerivatives))).toThrow(/allows no derivatives/);
    expect(() =>
      assertFilmAudioTracks(
        withTracks(noDerivatives, [
          {
            ...dub,
            kind: 'audio-description',
            language: 'en',
            label: 'English (audio description)',
          },
        ]),
      ),
    ).toThrow(/audio description/);
    expect(() =>
      assertFilmAudioTracks(withTracks(noDerivatives, [{ ...dub, official: true }])),
    ).not.toThrow();
  });

  it('are stored in order, the film’s own credited as the film and flagged default', () => {
    const stored = storedAudioTracks(withTracks());
    expect(stored).toEqual([
      {
        language: 'ms',
        label: 'Bahasa Melayu',
        kind: 'original',
        original: true,
        credit: base.attribution,
        creditUrl: base.rights.sourceUrl,
        licenseName: 'CC BY 3.0',
        licenseUrl: 'https://creativecommons.org/licenses/by/3.0/',
      },
      {
        language: 'es',
        label: 'Español',
        kind: 'dub',
        original: false,
        credit: dub.credit,
        creditUrl: dub.creditUrl,
        licenseName: 'CC BY 3.0',
        licenseUrl: 'https://creativecommons.org/licenses/by/3.0/',
      },
    ]);
    expect(storedAudioTracks(base)).toBeNull();
  });

  it('tag the MP4 stream with a three-letter code, the region left to the stored tag', () => {
    expect(iso6392('es-419')).toBe('spa');
    expect(iso6392('zh-Hans')).toBe('zho');
    expect(primaryLanguage('ES-419')).toBe('es');
    expect(iso6392('or')).toBe('ori');
    expect(iso6392('sat')).toBe('sat');
    expect(() => iso6392('kgg')).toThrow(/no ISO 639-2/);
    expect(iso6392('ne')).toBe('nep');
    expect(() => iso6392('xx')).toThrow(/no ISO 639-2/);
  });

  it('are stated by the films that have dubs, and every one of them is shippable', () => {
    const withTracks = CATALOG_FILMS.filter((film) => film.audioTracks);
    expect(withTracks.map((film) => film.slug)).toEqual([
      'pepper-and-carrot-ep6',
      'escape-to-freedom',
      'ada-and-zangemann',
      'bun-hunting-overture',
      'la-educacion-prohibida',
    ]);
    for (const film of withTracks) expect(() => assertFilmAudioTracks(film)).not.toThrow();
  });
});
