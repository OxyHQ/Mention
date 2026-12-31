/**
 * A catalog film's audio tracks (docs/film-catalog.md "Audio tracks"): what its definition may state,
 * the rules the seed holds it to before it encodes anything, and the row it writes.
 *
 * A film with one audio track states none. One with two or more carries each as an AAC stream of its
 * feature file, tagged with its language and name, which Oxy turns into HLS audio renditions
 * (`EXT-X-MEDIA TYPE=AUDIO`) the player's Audio menu lists. PURE: the seed reads the files and
 * writes the row; this decides what is allowed and what is stored.
 */

import type { StoredFilmAudioTrack } from '../../db/schema/films';
import type { CatalogFilmDefinition, FilmAudioTrackDefinition } from './catalogFilms';
import { FILM_LICENSES, licenseAllowsDerivatives } from './filmLicense';

/**
 * ISO 639-1 → ISO 639-2/T, the three-letter code an MP4 audio stream's `language` tag holds (it has
 * no room for a region or script: `es-419` is `spa`). The languages Mention's catalog and app speak
 * and the ones films are dubbed into most; a language outside it is added here, never guessed.
 */
const ISO_639_2: Readonly<Record<string, string>> = {
  ar: 'ara',
  bg: 'bul',
  bn: 'ben',
  ca: 'cat',
  cs: 'ces',
  cy: 'cym',
  da: 'dan',
  de: 'deu',
  el: 'ell',
  en: 'eng',
  es: 'spa',
  et: 'est',
  eu: 'eus',
  fa: 'fas',
  fi: 'fin',
  fr: 'fra',
  gl: 'glg',
  he: 'heb',
  hi: 'hin',
  hr: 'hrv',
  hu: 'hun',
  id: 'ind',
  it: 'ita',
  ja: 'jpn',
  ko: 'kor',
  lt: 'lit',
  lv: 'lav',
  ms: 'msa',
  ne: 'nep',
  nl: 'nld',
  no: 'nor',
  or: 'ori',
  pl: 'pol',
  pt: 'por',
  ro: 'ron',
  ru: 'rus',
  sat: 'sat',
  sk: 'slk',
  sl: 'slv',
  sr: 'srp',
  sv: 'swe',
  sw: 'swa',
  ta: 'tam',
  th: 'tha',
  tr: 'tur',
  uk: 'ukr',
  ur: 'urd',
  vi: 'vie',
  zh: 'zho',
  zxx: 'zxx',
};

/** A BCP 47 language tag: a primary language, then subtags (`es`, `es-419`, `zh-Hans`). */
const BCP_47 = /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/;

/** The primary subtag of a BCP 47 tag (`es-419`: `es`). */
export function primaryLanguage(tag: string): string {
  return tag.split('-')[0]?.toLowerCase() ?? '';
}

/** The three-letter code an MP4 stream's `language` tag takes for a BCP 47 tag; throws for a language not in the table. */
export function iso6392(tag: string): string {
  const code = ISO_639_2[primaryLanguage(tag)];
  if (!code)
    throw new Error(`no ISO 639-2 code known for "${tag}": add its language to filmAudio.ts`);
  return code;
}

/** The farthest an extra track may be shifted against the feature, in seconds. */
export const MAX_AUDIO_OFFSET_SEC = 600;

/** Whether the definition names an audio track that is not the feature's own sound. */
export function isExtraAudio(
  track: FilmAudioTrackDefinition,
): track is Exclude<FilmAudioTrackDefinition, { kind: 'original' }> {
  return track.kind !== 'original';
}

/**
 * Refuses a film's audio tracks that cannot be shipped, before anything is downloaded or encoded: a
 * film states two or more, its own sound first and only once; each has a language the MP4 tag can
 * hold, a name of its own, and an official source it credits; and a derivative of the film (a dub, an
 * audio description) is never added to a NoDerivatives film unless the licensor published it itself.
 */
export function assertFilmAudioTracks(film: CatalogFilmDefinition): void {
  const tracks = film.audioTracks;
  if (!tracks) return;
  const fail = (reason: string): never => {
    throw new Error(`${film.slug}: audioTracks: ${reason}`);
  };
  if (tracks.length < 2) fail('a film with one audio track states none');
  if (tracks[0]?.kind !== 'original') fail("the film's own sound comes first");
  if (tracks.filter((track) => track.kind === 'original').length !== 1) {
    fail('exactly one track is the original');
  }
  const labels = new Set<string>();
  for (const track of tracks) {
    if (!BCP_47.test(track.language)) fail(`"${track.language}" is not a BCP 47 language tag`);
    iso6392(track.language);
    if (!track.label.trim()) fail(`${track.language} has no label`);
    const label = track.label.trim().toLowerCase();
    if (labels.has(label)) fail(`two tracks are named "${track.label}"`);
    labels.add(label);
    if (!isExtraAudio(track)) continue;
    if (!/^https:\/\//.test(track.url))
      fail(`${track.language}: its source is not an https address`);
    if (!track.credit.trim() || !/^https:\/\//.test(track.creditUrl)) {
      fail(`${track.language}: name who made it and where it is published (credit, creditUrl)`);
    }
    if (!track.license.name.trim() || !/^https:\/\//.test(track.license.url)) {
      fail(`${track.language}: name its license`);
    }
    if (track.stream !== undefined && !(Number.isInteger(track.stream) && track.stream >= 0)) {
      fail(`${track.language}: stream is an audio stream number`);
    }
    if (
      track.offsetSec !== undefined &&
      !(Number.isFinite(track.offsetSec) && Math.abs(track.offsetSec) <= MAX_AUDIO_OFFSET_SEC)
    ) {
      fail(`${track.language}: offsetSec is within ${MAX_AUDIO_OFFSET_SEC} seconds`);
    }
    const license = FILM_LICENSES[film.licenseId];
    if (!licenseAllowsDerivatives(film.licenseId) && !track.official) {
      fail(
        `${track.language}: ${license.name} allows no derivatives, so a ${track.kind === 'dub' ? 'dub' : 'audio description'} is the licensor's own or none (official: true)`,
      );
    }
  }
}

/** The tracks as the film block stores them (the definition's order, validated by {@link assertFilmAudioTracks}); null: none. */
export function storedAudioTracks(film: CatalogFilmDefinition): StoredFilmAudioTrack[] | null {
  if (!film.audioTracks) return null;
  const license = FILM_LICENSES[film.licenseId];
  return film.audioTracks.map((track) =>
    isExtraAudio(track)
      ? {
          language: track.language,
          label: track.label,
          kind: track.kind,
          original: false,
          credit: track.credit,
          creditUrl: track.creditUrl,
          licenseName: track.license.name,
          licenseUrl: track.license.url,
        }
      : {
          // The film's own sound is credited as the film is.
          language: track.language,
          label: track.label,
          kind: 'original' as const,
          original: true,
          credit: film.attribution,
          creditUrl: film.rights.sourceUrl,
          licenseName: license.name,
          licenseUrl: license.url,
        },
  );
}
