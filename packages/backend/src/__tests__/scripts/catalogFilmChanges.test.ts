import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { postFilms } from '../../db/schema/films';
import {
  artFields,
  definedFilmFields,
  describeChange,
  FILM_FIELD_GROUP_NAMES,
  filmChanges,
  parseOnlyArg,
  plannedLogos,
  sameValue,
} from '../../scripts/lib/catalogFilmChanges';
import { CATALOG_FILMS, type CatalogFilmDefinition } from '../../services/watch/catalogFilms';

type StoredFilm = Partial<typeof postFilms.$inferSelect>;

const base = CATALOG_FILMS.find((film) => film.slug === 'pendatang') as CatalogFilmDefinition;
const film: CatalogFilmDefinition = {
  ...base,
  intro: { startSec: 0, endSec: 25.8 },
  logoScale: 1.2,
  titleLogos: [
    {
      language: 'ms',
      fileId: 'logo-ms',
      title: 'Pendatang',
      alt: 'Pendatang',
      source: 'official',
      original: true,
    },
  ],
};

/** The row a full first run writes for `film`, as Postgres hands it back (jsonb keys reordered, a real). */
function storedAsWritten(definition: CatalogFilmDefinition = film): StoredFilm {
  const written = {
    ...definedFilmFields(definition, { creating: true }),
    ...artFields(definition),
  };
  return {
    ...written,
    synopsis: written.synopsis.map(({ language, text }) => ({ text, language })),
    logoScale: written.logoScale === null ? null : Math.fround(written.logoScale),
    permissionDocUrl: null,
    permissionScope: [],
    seriesId: null,
  } as StoredFilm;
}

describe('--only', () => {
  it('is every group when absent, and the named groups otherwise', () => {
    expect(parseOnlyArg(undefined)).toBeNull();
    expect([...(parseOnlyArg('intro, subtitles') ?? [])]).toEqual(['intro', 'subtitles']);
    for (const group of FILM_FIELD_GROUP_NAMES) expect(parseOnlyArg(group)?.has(group)).toBe(true);
  });

  it('names the same groups as the workflow that runs it, which checks its input against them', () => {
    const workflow = readFileSync(
      join(__dirname, '../../../../../.github/workflows/run-catalog-films-seed.yml'),
      'utf8',
    );
    const listed = /^\s*FIELD_GROUPS: (.+)$/m.exec(workflow)?.[1]?.trim().split(/\s+/);
    expect(listed).toEqual(FILM_FIELD_GROUP_NAMES);
  });

  it('refuses an unknown group, an empty list and a bare flag', () => {
    expect(() => parseOnlyArg('intro,posters')).toThrow(/--only/);
    expect(() => parseOnlyArg('')).toThrow(/--only/);
    expect(() => parseOnlyArg('intro,')).toThrow(/--only/);
    expect(() => parseOnlyArg('true')).toThrow(/--only/);
  });
});

describe('the catalog status', () => {
  it('is published when a film is created, and not written on a film already there', () => {
    expect(definedFilmFields(film, { creating: true }).catalogStatus).toBe('published');
    expect(definedFilmFields(film, { creating: false })).not.toHaveProperty('catalogStatus');
  });

  it("keeps an operator's draft on a full run", () => {
    const stored = { ...storedAsWritten(), catalogStatus: 'draft' as const };
    const wanted = { ...definedFilmFields(film, { creating: false }), ...artFields(film) };
    expect(filmChanges(wanted, stored, null)).toEqual([]);
  });

  it('is written when the definition names one, on creation and on a film already there', () => {
    const drafted: CatalogFilmDefinition = { ...film, catalogStatus: 'draft' };
    expect(definedFilmFields(drafted, { creating: true }).catalogStatus).toBe('draft');
    const stored = { ...storedAsWritten(), catalogStatus: 'published' as const };
    expect(filmChanges(definedFilmFields(drafted, { creating: false }), stored, null)).toEqual([
      { group: 'catalog', field: 'catalogStatus', from: 'published', to: 'draft' },
    ]);
  });
});

describe('the comparison', () => {
  it('finds nothing to write on a film stored as its definition asks', () => {
    const wanted = { ...definedFilmFields(film, { creating: false }), ...artFields(film) };
    expect(filmChanges(wanted, storedAsWritten(), null)).toEqual([]);
  });

  it('names only the fields that differ, old and new', () => {
    const stored = { ...storedAsWritten(), introStart: null, introEnd: null, title: 'Old title' };
    expect(filmChanges(definedFilmFields(film, { creating: false }), stored, null)).toEqual([
      { group: 'details', field: 'title', from: 'Old title', to: film.title },
      { group: 'intro', field: 'introStart', from: null, to: 0 },
      { group: 'intro', field: 'introEnd', from: null, to: 25.8 },
    ]);
  });

  it('never turns the non-monetized lock off, and leaves fields an operator owns', () => {
    const unlocked: CatalogFilmDefinition = { ...film, nonMonetizedLock: undefined };
    const stored = {
      ...storedAsWritten(unlocked),
      nonMonetizedLock: true,
      permissionDocUrl: 'https://example.org/permission.pdf',
      permissionScope: ['ads'],
      seriesId: 'series-1',
      federate: false,
    };
    expect(filmChanges(definedFilmFields(unlocked, { creating: false }), stored, null)).toEqual([]);
  });

  it('leaves title logos and a backdrop pool a definition does not name', () => {
    const bare: CatalogFilmDefinition = { ...film, titleLogos: undefined, backdropPool: undefined };
    const stored = {
      ...storedAsWritten(),
      backdropPool: [{ key: 'tree', fileId: 'pool-1' }],
    };
    expect(artFields(bare)).toEqual({});
    expect(filmChanges(artFields(bare), stored, null)).toEqual([]);
  });

  it('takes a file named by role, the original title logo over --logo-file-id', () => {
    expect(
      artFields(film, {
        video: { id: 'feature' },
        cardLandscape: { id: 'card' },
        logo: { id: 'flag-logo' },
      }),
    ).toMatchObject({ cardLandscapeFileId: 'card', titleLogoFileId: 'logo-ms' });
    expect(artFields(film, { video: { id: 'feature' } })).not.toHaveProperty('videoFileId');
  });

  it('compares jsonb by value and a real to its precision', () => {
    expect(sameValue({ language: 'en', text: 'a' }, { text: 'a', language: 'en' })).toBe(true);
    expect(sameValue([{ a: 1 }, { b: 2 }], [{ b: 2 }, { a: 1 }])).toBe(false);
    expect(sameValue(Math.fround(1.2), 1.2)).toBe(true);
    expect(sameValue(null, undefined)).toBe(true);
    expect(sameValue(0, null)).toBe(false);
  });
});

describe('the scope', () => {
  const stored = {
    ...storedAsWritten(),
    introStart: 3,
    title: 'Old title',
    subtitles: null,
    logoScale: null,
  };
  const wanted = {
    ...definedFilmFields(film, { creating: false }),
    ...artFields(film),
    subtitles: [],
  };

  it('writes only the groups named', () => {
    expect(filmChanges(wanted, stored, parseOnlyArg('intro'))).toEqual([
      { group: 'intro', field: 'introStart', from: 3, to: 0 },
    ]);
    expect(
      filmChanges(wanted, stored, parseOnlyArg('art,details')).map((change) => change.field),
    ).toEqual(['title', 'logoScale']);
  });

  it('writes no field for media, which only refreshes Oxy’s facts', () => {
    expect(filmChanges(wanted, stored, parseOnlyArg('media'))).toEqual([]);
  });

  it('writes every group without --only', () => {
    expect(filmChanges(wanted, stored, null).map((change) => change.group)).toEqual([
      'details',
      'intro',
      'subtitles',
      'art',
    ]);
  });
});

describe('the spoken audio languages', () => {
  const wanted = definedFilmFields(film, { creating: false });

  it('are written in details on a film stored without them or with another list', () => {
    for (const from of [[], ['en']]) {
      const stored = { ...storedAsWritten(), spokenAudioLanguages: from };
      expect(filmChanges(wanted, stored, parseOnlyArg('details'))).toEqual([
        { group: 'details', field: 'spokenAudioLanguages', from, to: film.spokenAudioLanguages },
      ]);
    }
  });

  it('are left alone when stored as the definition lists them, or outside details', () => {
    expect(filmChanges(wanted, storedAsWritten(), parseOnlyArg('details'))).toEqual([]);
    const stored = { ...storedAsWritten(), spokenAudioLanguages: [] };
    expect(filmChanges(wanted, stored, parseOnlyArg('subtitles'))).toEqual([]);
  });
});

describe('the audio group', () => {
  const tracks = [
    {
      language: 'en',
      label: 'English',
      kind: 'original',
      original: true,
      credit: 'c',
      creditUrl: 'u',
      licenseName: 'l',
      licenseUrl: 'lu',
    },
    {
      language: 'es',
      label: 'Español',
      kind: 'dub',
      original: false,
      credit: 'c',
      creditUrl: 'u',
      licenseName: 'l',
      licenseUrl: 'lu',
    },
  ] as const;

  it('is never written by a definition’s plain fields: only a run that names it asks for it', () => {
    expect(definedFilmFields(film, { creating: false })).not.toHaveProperty('audioTracks');
    expect(definedFilmFields(film, { creating: true })).not.toHaveProperty('audioTracks');
  });

  it('compares the tracks and the feature that carries them, in its own scope', () => {
    const stored = { ...storedAsWritten(), audioTracks: null, videoFileId: 'old' };
    const wanted = { audioTracks: [...tracks], videoFileId: 'new' };
    expect(
      filmChanges(wanted, stored, parseOnlyArg('audio')).map((change) => change.field),
    ).toEqual(['audioTracks', 'videoFileId']);
    expect(filmChanges(wanted, stored, parseOnlyArg('intro'))).toEqual([]);
    expect(
      filmChanges(
        { audioTracks: [...tracks] },
        { audioTracks: [...tracks] } as StoredFilm,
        parseOnlyArg('audio'),
      ),
    ).toEqual([]);
  });

  it('prints a track as added, removed or changed by its language', () => {
    const change = {
      group: 'audio' as const,
      field: 'audioTracks' as const,
      from: [tracks[0]],
      to: [...tracks],
    };
    expect(describeChange(change)[0]).toMatch(/^audio\.audioTracks \+es: /);
  });
});

describe('title logos named by asset', () => {
  const byAsset: CatalogFilmDefinition = {
    ...film,
    titleLogos: [
      {
        language: 'en',
        asset: 'pendatang.png',
        title: 'Pendatang',
        alt: 'Pendatang',
        source: 'official',
        original: true,
      },
    ],
  };

  it('take in a plan the file stored for their language, so an unchanged film shows no change', () => {
    const stored = [
      {
        language: 'en',
        fileId: 'stored-en',
        title: 'Pendatang',
        alt: 'Pendatang',
        source: 'official' as const,
      },
    ];
    const planned = plannedLogos(byAsset, stored);
    const wanted = artFields(planned);
    expect(wanted).toMatchObject({ titleLogoFileId: 'stored-en' });
    expect(filmChanges(wanted, { titleLogos: stored, titleLogoFileId: 'stored-en' }, null)).toEqual(
      [],
    );
  });

  it('show a change in a plan for a language with no logo stored', () => {
    const wanted = artFields(plannedLogos(byAsset, null));
    expect(filmChanges(wanted, { titleLogos: null, titleLogoFileId: null }, null)).toEqual([
      expect.objectContaining({ field: 'titleLogos' }),
      { group: 'art', field: 'titleLogoFileId', from: null, to: 'asset:pendatang.png' },
    ]);
  });
});

describe('a plan’s lines', () => {
  it('state a field as old → new', () => {
    expect(describeChange({ group: 'intro', field: 'introStart', from: null, to: 0 })).toEqual([
      'intro.introStart: null → 0',
    ]);
  });

  it('abridge long text and give its length', () => {
    const long = 'x'.repeat(500);
    const [line] = describeChange({
      group: 'rights',
      field: 'rightsNotes',
      from: long,
      to: 'short',
    });
    expect(line).toBe(`rights.rightsNotes: "${'x'.repeat(48)}…" (500 chars) → "short"`);
  });

  it('show two long texts where they first differ', () => {
    const before = `${'a'.repeat(100)}old ending${'z'.repeat(100)}`;
    const after = `${'a'.repeat(100)}new ending${'z'.repeat(100)}`;
    const [line] = describeChange({ group: 'details', field: 'title', from: before, to: after });
    const around = (word: string) =>
      `"…${'a'.repeat(16)}${word} ending${'z'.repeat(22)}…" (210 chars)`;
    expect(line).toBe(`details.title: ${around('old')} → ${around('new')}`);
  });

  it('list a keyed list item by item', () => {
    const track = (language: string, vtt: string) => ({ language, label: language, vtt });
    expect(
      describeChange({
        group: 'subtitles',
        field: 'subtitles',
        from: [track('en', 'WEBVTT a'), track('fr', 'WEBVTT f')],
        to: [track('en', 'WEBVTT b'), track('ja', 'WEBVTT j')],
      }),
    ).toEqual([
      'subtitles.subtitles -fr: {"label":"fr","language":"fr","vtt":"WEBVTT f"}',
      'subtitles.subtitles ~en.vtt: "WEBVTT a" → "WEBVTT b"',
      'subtitles.subtitles +ja: {"label":"ja","language":"ja","vtt":"WEBVTT j"}',
    ]);
  });
});
