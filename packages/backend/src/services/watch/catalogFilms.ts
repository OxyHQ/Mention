/**
 * The films of Mention Watch's catalog, as the editor (Oxy) sets them: what each title page
 * states, its rights record, where its original file is, and the frames of the film its artwork
 * is cut from (`scripts/seedCatalogFilms.ts` writes them; docs/film-catalog.md).
 *
 * Artwork is only ever frames of the film itself or made by Mention: never a third party's
 * poster or logo. A title with no title logo of Mention's own is drawn as text.
 */

import type {
  FilmAudioKind,
  FilmCatalogStatus,
  FilmKind,
  FilmLocalizedText,
} from '@mention/shared-types';
import type { FilmLicenseId } from './filmLicense';

/** A frame of the film, by its time in seconds; `centerX` (0–1) is where a narrower crop centres. */
export interface FilmFrame {
  at: number;
  centerX?: number;
}

export interface CatalogFilmDefinition {
  slug: string;
  kind: FilmKind;
  title: string;
  synopsis: FilmLocalizedText[];
  year: number;
  runtimeMinutes: number;
  director: string;
  genres: string[];
  /** Its license; name, URL and permissions come from `filmLicense.ts`. */
  licenseId: FilmLicenseId;
  /** The minimum age it is rated for, in years (`0`: all ages), with its source in `rights.notes`; none: not rated. */
  ageRating?: '0' | '8' | '13' | '15' | '16' | '18';
  /** Graphic content: its page plays nothing until the reader reveals it. */
  sensitiveContent?: true;
  /** Never monetized; a noncommercial license needs it to be published. */
  nonMonetizedLock?: true;
  /** The credit shown beside the player. */
  attribution: string;
  rights: { sourceUrl: string; licensor: string; notes: string };
  /**
   * The only countries it is shown in, ISO 3166-1 alpha-2 codes in any case (`['US']`, `['ES', 'FR', 'DE']`);
   * none, null or an empty list: worldwide. Checked and stored upper-case by the seed
   * (`services/watch/filmAvailability.ts`); written with the `rights` group (docs/film-catalog.md "Geo-blocking").
   */
  allowedCountries?: string[] | null;
  /** The hero's order (lowest first); null: never the hero. */
  featuredRank: number | null;
  /**
   * Its catalog status, only to change it: a new film is written `published` and an existing one
   * keeps the status an operator gave it, unless this names one.
   */
  catalogStatus?: FilmCatalogStatus;
  /** The file Mention downloads and stores in the official account's Oxy Files. */
  /**
   * `master`: an editing master (ProRes), read where it is and re-encoded whole for streaming,
   * with `audioUrl` when the master keeps its sound in a file of its own (`audioLayout: 'stereo'`
   * when that file tags its two channels as a layout the AAC encoder refuses: a DCP's Lt/Rt "downmix").
   */
  download: {
    url: string;
    mime: string;
    master?: true;
    audioUrl?: string;
    audioLayout?: 'stereo';
    audioLanguage?: string;
    /**
     * Seconds cut from the start of the downloaded file before it is encoded (a modern distributor's
     * logo a public-domain transfer opens with). The feature is re-encoded, and every time in
     * `backdrop`, `poster`, `trailer` and `intro` is against the trimmed file as stored. Not with `master`.
     */
    trimStartSec?: number;
  };
  /**
   * Its file is HDR the file does not say so itself (untagged): how it is coded. The seed then makes
   * the SDR BT.709 master of it (tone mapped, tagged) that every later step reads, and
   * `scripts/lib/filmEncoding.ts` holds the chain. None: the file is SDR already.
   */
  hdr?: FilmHdrSource;
  /** The 16:9 backdrop and the 2:3 poster, cut from these frames. */
  backdrop: FilmFrame;
  poster: FilmFrame;
  /** The muted preview played on hover or focus: `seconds` from `at`. None for a NoDerivatives film. */
  trailer?: { at: number; seconds: number };
  /** Its title logo's place (`left`, `center`) and size over its art; none: left, as designed. */
  logoPosition?: 'left' | 'center';
  logoScale?: number;
  /**
   * Its title logo's ink, measured from the file (its opaque pixels' relative luminance against
   * Mention's light and dark pages, 3:1): `light` for a logo that does not read on the light page.
   */
  logoInk?: 'light' | 'dark';
  /** Its subtitle tracks, one source per language (`scripts/seedCatalogFilms.ts` reads them). */
  subtitles?: FilmSubtitleDefinition[];
  /**
   * Its audio tracks when it has more than one, the film's own first (`scripts/seedCatalogFilms.ts`
   * muxes each as an AAC stream of the feature; `services/watch/filmAudio.ts` holds the rules); none:
   * one audio track, nothing to choose. Adding or changing them re-encodes the feature.
   */
  audioTracks?: FilmAudioTrackDefinition[];
  /**
   * ISO 639-1 base tags of the spoken audio language(s) available for this film (its original audio
   * languages + extra audio track languages). A zxx entry means dialogue-free.
   */
  spokenAudioLanguages: string[];
  /**
   * Its title logos per language, files already in @mention's Oxy Files: the producer's own
   * (`official`, as published) or Mention's adaptation (`adapted`, only when its license allows
   * derivatives). The `original` one is its title logo; the others are shown in their language.
   */
  titleLogos?: FilmTitleLogoDefinition[];
  /**
   * Its backdrop pool, files already in @mention's Oxy Files: frames of the film or the producer's
   * stills, as published. A landscape card and the hero show one per reader, each only where it is
   * wide enough; the page, its preview and the sitemap keep the backdrop.
   */
  backdropPool?: { key: string; fileId: string }[];
  /**
   * Its opening titles, in seconds into the feature as stored (the player offers Skip intro between
   * them), measured on the file itself; none: not known, and nothing is offered.
   */
  intro?: { startSec: number; endSec: number };
}

/** How an untagged HDR file is coded (PQ, the primaries and matrix it was mastered in) and the SDR master made of it. */
export interface FilmHdrSource {
  transfer: 'smpte2084';
  primaries: 'smpte432' | 'bt2020';
  matrix: 'bt2020nc' | 'bt709';
  /** The SDR master's height: its width follows. A one-shot seed run is bound to 55 minutes, which a 4K HDR encode cannot keep. */
  height: number;
  /** The operator that compresses the highlights; Hable's keeps their contrast. */
  tonemap: 'hable' | 'mobius';
}

/**
 * An audio track of a film: the feature's own sound (`original`, the stream the file plays: its first
 * audio stream, or the `audioUrl` of a master), or an official source added to it by address, with who
 * made it and on what license. `label` is its name in its own language, the stream's `title`.
 */
export type FilmAudioTrackDefinition = { language: string; label: string } & (
  | { kind: 'original' }
  | {
      kind: Exclude<FilmAudioKind, 'original'>;
      /** The audio file, or a video file whose audio it is (https). */
      url: string;
      /** Which audio stream of that file, counted from 0 (default 0). */
      stream?: number;
      /** Seconds the track starts later (positive) or earlier (negative) against the feature; default 0. */
      offsetSec?: number;
      /** Published by the film's licensor itself: the only dub a NoDerivatives film takes. */
      official?: true;
      credit: string;
      creditUrl: string;
      license: { name: string; url: string };
    }
);

export type FilmTitleLogoDefinition = {
  /** ISO 639-1. */
  language: string;
  /** The title it reads. */
  title: string;
  alt: string;
  source: 'official' | 'adapted';
  /** The film's own title logo (its original language's). */
  original?: true;
  /**
   * Its own credit, shown on the film's page under the film's credit line (which it never replaces):
   * for a logo whose license asks for one, such as a producer's logo under a Creative Commons license.
   */
  credit?: { credit: string; license: { name: string; url: string } };
} /** A file already in @mention's Oxy Files. */ & (
  | { fileId: string }
  /**
   * A file of `packages/backend/assets/film-logos/`, which the seed stores in @mention's Oxy Files
   * (deduplicated by content: the same file on every run) and names as above.
   */
  | { asset: string }
);

/**
 * A subtitle track and its source: a Wikimedia Commons TimedText page (`TimedText:<file>.<code>.srt`,
 * fetched and converted to WebVTT by the seed), or the producer's own upload (its WebVTT kept in
 * `subtitles/<film>Kuman.json`).
 */
export type FilmSubtitleDefinition = { language: string; label: string } & (
  | {
      source: 'commons';
      file: string;
      code: string;
      /** The contributors Wikimedia Commons names for the file's tracks, when it does. */
      contributors?: string;
    }
  | {
      /** An SRT or WebVTT file the publisher serves at its own address. */
      source: 'url';
      url: string;
      /** The file's character encoding when it is not UTF-8 (a WHATWG label, `windows-1252`). */
      encoding?: string;
      credit: string;
      creditUrl: string;
      license: { name: string; url: string };
    }
  | {
      /**
       * Mention's machine translation of another track (`subtitles/<film>Mention.json`), with that
       * track's timings. Only for a film whose license allows derivatives.
       */
      source: 'translation';
      credit: string;
      license: { name: string; url: string };
    }
  | {
      source: 'producer';
      credit: string;
      creditUrl: string;
      license: { name: string; url: string };
    }
);

/** Commons' text pages (TimedText among them) are CC BY-SA 4.0. */
export const COMMONS_TEXT_LICENSE = {
  name: 'CC BY-SA 4.0',
  url: 'https://creativecommons.org/licenses/by-sa/4.0/',
};

/** Kuman Pictures' official upload of Pendatang, CC BY on YouTube, with its own subtitles. */
const KUMAN_UPLOAD = 'https://www.youtube.com/watch?v=yI50AwTDpiU';
const PENDATANG_COMMONS_FILE = 'PENDATANG_(2023)_full_movie.webm';
const kuman = (language: string, label: string): FilmSubtitleDefinition => ({
  language,
  label,
  source: 'producer',
  credit: 'Kuman Pictures, CC BY 3.0',
  creditUrl: KUMAN_UPLOAD,
  license: { name: 'CC BY 3.0', url: 'https://creativecommons.org/licenses/by/3.0/' },
});
const commons = (
  language: string,
  label: string,
  code: string,
  file = PENDATANG_COMMONS_FILE,
  contributors?: string,
): FilmSubtitleDefinition => ({
  language,
  label,
  source: 'commons',
  file,
  code,
  ...(contributors ? { contributors } : {}),
});

/** The Wikimedia Commons contributors of Pendatang's TimedText pages (en, it, ms, zh-hans, zh-hant). */
const PENDATANG_CONTRIBUTORS = 'Robertsky, Achim55, PapaYoung89, Tvpuppy';
const pendatangCommons = (language: string, label: string, code: string): FilmSubtitleDefinition =>
  commons(language, label, code, PENDATANG_COMMONS_FILE, PENDATANG_CONTRIBUTORS);

/** A language's own name, as the player's menu lists it. */
const languageName = (tag: string): string => {
  const name = new Intl.DisplayNames([tag], { type: 'language' }).of(tag) ?? tag;
  return name.charAt(0).toLocaleUpperCase(tag) + name.slice(1);
};

/** "Translated by Mention", in the track's own language, for its name in the player's menu. */
const TRANSLATED_BY_MENTION: Record<string, string> = {
  ar: 'ترجمة Mention',
  ca: 'traducció de Mention',
  de: 'Übersetzung von Mention',
  es: 'traducción de Mention',
  fr: 'traduction de Mention',
  hi: 'Mention का अनुवाद',
  it: 'traduzione di Mention',
  ja: 'Mention による翻訳',
  ko: 'Mention 번역',
  pt: 'tradução da Mention',
  ru: 'перевод Mention',
  'zh-Hans': 'Mention 翻译',
};

/** Mention's machine translations, listed after a film's official tracks. */
const translatedTracks = (
  languages: string,
  from: string,
  license: { name: string; url: string },
): FilmSubtitleDefinition[] =>
  languages.split(' ').map((language) => ({
    language,
    label: `${languageName(language)} (${TRANSLATED_BY_MENTION[language]})`,
    source: 'translation',
    credit: `Translated by Mention (machine translation) from ${from}`,
    license,
  }));

/** Netflix's EBU STL subtitles of Meridian, converted to WebVTT and kept with the code (`subtitles/meridianNetflix.json`). */
const meridianCaptions = (language: string, label: string): FilmSubtitleDefinition => ({
  language,
  label,
  source: 'producer',
  credit: 'Netflix, Inc., CC BY 4.0',
  creditUrl: 'https://sites.google.com/netflix.com/opencontent',
  license: { name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' },
});

/** Commons' TimedText tracks of a file, by their page codes (their tag is the code's BCP 47 form). */
const commonsTracks = (file: string, codes: string): FilmSubtitleDefinition[] =>
  codes.split(' ').map((code) => {
    const [language = code] = Intl.getCanonicalLocales(code);
    return commons(language, languageName(language), code, file);
  });

/**
 * The official subtitles of Dominion (one SRT per language, served by Farm Transparency Project), CC BY 4.0
 * as the film (its rights holder's FAQ). Credits as its subtitles page words them, an email address left out;
 * a language with none is credited to the volunteer translators. The page's alternates (English for
 * translation, French alternate, Turkish rewritten) are not listed: a film has one track per language.
 */
const DOMINION_SUBTITLES = 'https://www.dominionmovement.com/subtitles';
const DOMINION_TRANSLATORS: Record<string, string> = {
  bs: 'Jasmina Redzepagic, FB@AwareBalkans, V.B. Borjen, Selma Puzic, Vedran Pavlovic, Aida Gavric, Rijad Memic, Alija Osmic and Lejla Sadinlija',
  bg: 'Svetoslav Chekelev, Member of CAAI (Campaigns and Activism for Animals in the Industry)',
  ca: 'Ricard Soler Roger',
  'zh-Hans': 'Grace Han (Towards A Compassionate Nation (TACN))',
  'zh-Hant': 'Hsiu-Nien Shen',
  hr: 'Vesna Bacic',
  cs: 'Nikola Hurychová/Platforma8.org',
  da: 'Iben Pastell-Andersen',
  nl: 'Helena Kuijsten',
  fi: 'Sami Arho, Siiri Pajunen and Katja Rossi',
  fr: 'Helena Kuijsten',
  de: 'Pia Frische (Organiser - Anonymous for the Voiceless)',
  el: 'Tina Petritsopoulou',
  he: 'Ohad Finkelstein',
  hu: 'Hungarian Vegan Association',
  is: 'Benjamin Sigurgeirsson and Birkir Steinn Erlingsson',
  it: 'Holiphas',
  ja: 'Airi Kanazawa / Shingo Okada',
  ko: 'Young-Taek Seo for Be Veg, Go Green 2 Save the Planet and Be Vegan, Make Peace',
  lt: 'Anonymous',
  no: 'Selma H.F.',
  fa: 'Mohsen Shadmani, IG@Veganzist, Web: www.veganzist.com - in memories of Amir Shabgir',
  pl: 'Bartosz Witański (Poland for Animals)',
  pt: 'Bernardo R Feitosa (Frente de Ações pela Libertação Animal (FALA))',
  'pt-PT': 'Lisbon Animal Save',
  ro: 'Cristina Cojocea (F.R.E.E. / Vegan in Romania)',
  sl: 'Slovenian Vegan Society',
  es: 'Jacqueline Guzmán and Nicolás Fassi',
  'es-ES': 'Aula Animal',
  sv: 'Shahin Mameghani',
  tr: 'the Vegan Association of Turkey',
  vi: 'Animals Asia',
};
const DOMINION_TRACKS: FilmSubtitleDefinition[] = (
  'ar:Arabic bs:Bosnian bg:Bulgarian ca:Catalan zh-Hans:Chinese zh-Hant:Chinese_traditional hr:Croatian ' +
  'cs:Czech da:Danish nl:Dutch en:English fi:Finnish_w_quotes fr:French de:German el:Greek he:Hebrew ' +
  'hu:Hungarian is:Icelandic it:Italian ja:Japanese ko:Korean lt:Lithuanian no:Norwegian fa:Persian ' +
  'pl:Polish pt:Portuguese pt-PT:Portuguese_Portugal ro:Romanian ru:Russian sk:Slovak sl:Slovenian ' +
  'es:Spanish_LatinAmerica es-ES:Spanish_Spain sv:Swedish th:Thai tr:Turkish vi:Vietnamese'
)
  .split(' ')
  .map((entry) => {
    const [language = '', file = ''] = entry.split(':');
    return {
      language,
      label: languageName(language),
      source: 'url',
      url: `https://www.dominionmovement.com/downloads/subtitles/Dominion.${file}.srt`,
      credit: `Dominion (2018) by Farm Transparency Project / Dominion, CC BY 4.0 — Subtitles: ${DOMINION_TRANSLATORS[language] ?? 'Dominion volunteer translators'}`,
      creditUrl: DOMINION_SUBTITLES,
      license: { name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' },
    };
  });

/** A Commons video and Wikimedia's 1080p transcode of it. */
const commons1080p = (path: string, file: string) => ({
  url: `https://upload.wikimedia.org/wikipedia/commons/transcoded/${path}/${file}/${file}.1080p.vp9.webm`,
  mime: 'video/webm',
});

const RE_ENCODED = 'Re-encoded for streaming, with frames and a preview cut by Mention.';
const BLENDER_EXCLUSIONS =
  "Excluded from the license: all logos (the Blender logo, the film's logo, the Creative Commons logo, sponsor logos) and associated trademarks. Mention shows the film's own logo only, as Blender Studio publishes it (unmodified: no crop, recolour or redraw), as the trademark that names the film (Oxy's decision, 2026-12-13), and no other; its frames and preview avoid title and credit cards.";

/** A title logo that is Blender Foundation's trademark, shown as published: its credit on the film's page. */
const BLENDER_LOGO_CREDIT =
  'Title logo © Blender Foundation, shown unmodified as the trademark that names the film.';

/**
 * A film's one title logo, a file of `assets/film-logos/` ({@link FilmTitleLogoDefinition}): `official`
 * as the producer publishes it, `adapted` cut out by Mention from the producer's own artwork or the
 * film's title card (only under a license that allows it).
 */
const titleLogo = (
  asset: string,
  title: string,
  alt: string,
  source: 'official' | 'adapted',
  credit?: FilmTitleLogoDefinition['credit'],
): FilmTitleLogoDefinition[] => [
  { language: 'en', asset, title, alt, source, original: true, ...(credit ? { credit } : {}) },
];

/** A Blender Studio open movie, CC BY 4.0. */
const blender = (
  film: Omit<
    CatalogFilmDefinition,
    'kind' | 'licenseId' | 'attribution' | 'rights' | 'allowedCountries' | 'featuredRank'
  > & { notes: string; credit?: string },
): CatalogFilmDefinition => {
  const { notes, credit = '(CC) Blender Foundation | studio.blender.org', ...definition } = film;
  return {
    ...definition,
    kind: 'short',
    licenseId: 'CC-BY-4.0',
    attribution: `${credit} — ${film.title} (${film.year}), directed by ${film.director}. Licensed under CC BY 4.0. ${RE_ENCODED}${film.titleLogos?.length ? ` ${BLENDER_LOGO_CREDIT}` : ''}`,
    rights: {
      sourceUrl: `https://studio.blender.org/projects/${film.slug}/`,
      licensor: 'Blender Studio',
      notes: `${notes} ${BLENDER_EXCLUSIONS}`,
    },
    allowedCountries: null,
    featuredRank: null,
  };
};

const CC_BY_3_0 = {
  name: 'CC BY 3.0',
  url: 'https://creativecommons.org/licenses/by/3.0/',
};

const CC_BY_SA_4_0 = {
  name: 'CC BY-SA 4.0',
  url: 'https://creativecommons.org/licenses/by-sa/4.0/',
};

/**
 * The captions a publisher serves as WebVTT or SRT files beside its video, one source per language:
 * `entries` are `<BCP 47 tag>:<file name without its extension>`, English first.
 */
const publisherCaptions = (
  base: string,
  extension: 'vtt' | 'srt',
  entries: string,
  credit: string,
  creditUrl: string,
  license: { name: string; url: string },
): FilmSubtitleDefinition[] =>
  entries.split(' ').map((entry) => {
    const [language = '', file = ''] = entry.split(':');
    return {
      language,
      label: languageName(language),
      source: 'url',
      url: `${base}${file}.${extension}`,
      credit,
      creditUrl,
      license,
    };
  });

/** The Free Software Foundation's captions of one of its videos: its WebVTT files, CC BY-SA 4.0 as the video. */
const fsfCaptions = (page: string, base: string, entries: string): FilmSubtitleDefinition[] =>
  publisherCaptions(
    base,
    'vtt',
    entries,
    'Free Software Foundation, CC BY-SA 4.0',
    page,
    CC_BY_SA_4_0,
  );

/** The Free Software Foundation's licence statement, as each of its video pages words it. */
const FSF_LICENSE_NOTE =
  "The fsf.org site footer (CC BY-ND) is the site's own license and does not cover the videos, which state CC BY-SA 4.0 on their own pages.";

/** Morevna Project's subtitle repository, at the commit these tracks were taken from (CC BY 4.0). */
const PEPPER_SUBTITLES =
  'https://raw.githubusercontent.com/morevnaproject-org/subtitles-translation/df5af1600a9fb11e30d77f8e5486e0b4bb327398/output/pepper-and-carrot-ep6/pepper-and-carrot-ep6-';

/** What NASA's public-domain status is, and is not (docs/film-catalog.md). */
const NASA_LICENSE = {
  name: 'Public domain (NASA)',
  url: 'https://www.nasa.gov/nasa-brand-center/images-and-media/',
};
const NASA_CAVEAT =
  'Public domain as a work of the U.S. government (NASA), not a Creative Commons license: third-party footage, music and partner-agency material inside a NASA film is not covered, and NASA marks it. Nothing in its artwork or logo implies NASA endorsement: the NASA insignia (14 CFR 1221) is not used. Never monetized, as The Color of Space.';

/**
 * A NASA documentary: public domain, rated for all ages (content-based), never monetized. Public-domain status
 * does not cover a NASA film's third-party material (news clips, stock footage, library music): Legal
 * (2026-12-17) keeps The Europa Concept and Planetary Defenders: This Is Not an Exercise out for that reason,
 * and a NASA film is added only after its footage and credits are checked.
 */
const nasa = (
  film: Omit<
    CatalogFilmDefinition,
    'licenseId' | 'ageRating' | 'nonMonetizedLock' | 'rights' | 'allowedCountries' | 'featuredRank'
  > & { sourceUrl: string; notes: string },
): CatalogFilmDefinition => {
  const { sourceUrl, notes, ...definition } = film;
  return {
    ...definition,
    licenseId: 'PDM',
    ageRating: '0',
    nonMonetizedLock: true,
    rights: { sourceUrl, licensor: 'NASA', notes: `${notes} ${NASA_CAVEAT}` },
    allowedCountries: null,
    featuredRank: null,
  };
};

/** NASA's English captions on its YouTube upload, kept with the code (`subtitles/<film>Nasa.json`). */
const nasaCaptions = (creditUrl: string): FilmSubtitleDefinition => ({
  language: 'en',
  label: 'English',
  source: 'producer',
  credit: 'NASA, public domain',
  creditUrl,
  license: NASA_LICENSE,
});

/** KDE's official captions on its PeerTube copy of its documentary (kept with the code). */
const KDE_COMMONS_FILE = 'KDE-_The_Documentary_—_The_Story_of_Free_Software_Underdogs.webm';
const kdeCaptions = (language: string, label: string): FilmSubtitleDefinition => ({
  language,
  label,
  source: 'producer',
  credit: 'KDE, CC BY',
  creditUrl: 'https://tube.kockatoo.org/videos/watch/76dca815-c72e-49e3-af59-a6c3691865a1',
  license: { name: 'CC BY', url: 'https://creativecommons.org/licenses/by/4.0/' },
});

/** 096's creator's own captions on his YouTube upload (kept with the code), under the film's license. */
const SCP_096_COMMONS_FILE = '096_-_SCP_Short_Film.webm';
const scp096Captions = (language: string): FilmSubtitleDefinition => ({
  language,
  label: languageName(language),
  source: 'producer',
  credit: 'Klay Abele (MrKlay), CC BY-SA 3.0',
  creditUrl: 'https://www.youtube.com/watch?v=MEOZkf4imaM',
  license: { name: 'CC BY-SA 3.0', url: 'https://creativecommons.org/licenses/by-sa/3.0/' },
});

/** La Educación Prohibida's licence, on the film, its versions and its promotional pieces (https://educacionprohibida.com/?p=legales). */
const CC_BY_NC_SA_3_0 = {
  name: 'CC BY-NC-SA 3.0',
  url: 'https://creativecommons.org/licenses/by-nc-sa/3.0/',
};

/**
 * The producers' official subtitles of La Educación Prohibida's full version, SRT files they serve at
 * https://educacionprohibida.com/?p=descargas: `entries` are `<BCP 47 tag>:<their code>[:<encoding>]`.
 * Three are not saved as UTF-8 (es_ES and pt_BR as Windows-1252, bg_BG as Windows-1251).
 */
const educacionProhibidaCaptions = (entries: string): FilmSubtitleDefinition[] =>
  entries.split(' ').map((entry) => {
    const [language = '', code = '', encoding] = entry.split(':');
    return {
      language,
      label: languageName(language),
      source: 'url',
      url: `https://educacionprohibida.com/datos/pelicula/completa/subtitulos/subtitulos.php?v=${code}`,
      ...(encoding ? { encoding } : {}),
      credit: 'La Educación Prohibida, CC BY-NC-SA 3.0',
      creditUrl: 'https://educacionprohibida.com/?p=descargas',
      license: CC_BY_NC_SA_3_0,
    };
  });

/**
 * A synopsis in one language (ISO 639-1). Every film states one in each language of the app
 * (`packages/frontend/locales`), as the catalog test holds.
 */
const localized =
  (language: string) =>
  (text: string): FilmLocalizedText => ({ language, text });
const en = localized('en');
const es = localized('es');
const ar = localized('ar');
const bn = localized('bn');
const ca = localized('ca');
const de = localized('de');
const fr = localized('fr');
const hi = localized('hi');
const id = localized('id');
const it = localized('it');
const ja = localized('ja');
const pt = localized('pt');
const ru = localized('ru');
const tr = localized('tr');
const zh = localized('zh');

export const CATALOG_FILMS: readonly CatalogFilmDefinition[] = [
  {
    slug: 'pendatang',
    // Its title logo is a light ink (under 3:1 on the light page): a dark ground there.
    logoInk: 'light',
    kind: 'movie',
    title: 'Pendatang',
    synopsis: [
      en(
        'In a dystopian Malaysia where people of different races are forbidden to mix, a Chinese family is relocated to a house in a rural village — and finds that a young Malay girl is already hiding there.',
      ),
      es(
        'En una Malasia distópica en la que está prohibido que personas de razas distintas se mezclen, una familia china es trasladada a una casa en un pueblo rural… y descubre que una niña malaya ya se esconde allí.',
      ),
      ar(
        'في ماليزيا ديستوبية يُمنع فيها اختلاط الناس من أعراق مختلفة، تُنقل عائلة صينية إلى منزل في قرية ريفية، لتكتشف أن فتاة ملايوية صغيرة تختبئ فيه بالفعل.',
      ),
      bn(
        'ডিস্টোপিয়ান মালয়েশিয়ায়, যেখানে ভিন্ন জাতিগোষ্ঠীর মানুষের মেলামেশা নিষিদ্ধ, একটি চীনা পরিবারকে গ্রামাঞ্চলের একটি বাড়িতে স্থানান্তর করা হয়। সেখানে গিয়ে তারা দেখে, একটি ছোট্ট মালয় মেয়ে আগে থেকেই বাড়িটিতে লুকিয়ে আছে।',
      ),
      ca(
        "En una Malàisia distòpica on està prohibit que persones de races diferents es barregin, una família xinesa és traslladada a una casa d'un poble rural… i descobreix que una nena malaia ja s'hi amaga.",
      ),
      de(
        'In einem dystopischen Malaysia, in dem es Menschen unterschiedlicher Ethnien verboten ist, sich zu vermischen, wird eine chinesische Familie in ein Haus in einem Dorf auf dem Land umgesiedelt – und entdeckt, dass sich dort bereits ein junges malaiisches Mädchen versteckt.',
      ),
      fr(
        "Dans une Malaisie dystopique où il est interdit aux personnes d'ethnies différentes de se mélanger, une famille chinoise est relogée dans une maison d'un village rural… et découvre qu'une jeune fille malaise s'y cache déjà.",
      ),
      hi(
        'एक डिस्टोपियाई मलेशिया में, जहाँ अलग-अलग नस्लों के लोगों का आपस में मेलजोल प्रतिबंधित है, एक चीनी परिवार को ग्रामीण गाँव के एक घर में बसा दिया जाता है — और उसे पता चलता है कि वहाँ एक मलय बच्ची पहले से छिपी हुई है।',
      ),
      id(
        'Di Malaysia distopia yang melarang orang dari ras berbeda berbaur, sebuah keluarga Tionghoa dipindahkan ke rumah di desa pedesaan — dan mendapati seorang gadis Melayu muda sudah bersembunyi di sana.',
      ),
      it(
        'In una Malesia distopica dove è vietato che persone di etnie diverse si mescolino, una famiglia cinese viene trasferita in una casa di un villaggio rurale… e scopre che una giovane ragazza malese vi si nasconde già.',
      ),
      ja(
        '異なる人種が交わることを禁じられたディストピアのマレーシア。農村の家に移住させられた中国系の家族は、そこにすでにマレー系の少女がひそかに身を隠していることを知る。',
      ),
      pt(
        'Em uma Malásia distópica, onde é proibido que pessoas de raças diferentes se misturem, uma família chinesa é transferida para uma casa em uma aldeia rural… e descobre que uma menina malaia já se esconde ali.',
      ),
      ru(
        'В антиутопической Малайзии, где людям разных рас запрещено смешиваться, китайскую семью переселяют в дом в сельской деревне — и она обнаруживает, что там уже прячется юная малайская девочка.',
      ),
      tr(
        "Farklı ırklardan insanların bir araya gelmesinin yasak olduğu distopik bir Malezya'da, Çinli bir aile kırsal bir köydeki bir eve yerleştirilir ve orada genç bir Malay kızının çoktan saklanmakta olduğunu fark eder.",
      ),
      zh(
        '在一个禁止不同种族来往的反乌托邦式马来西亚,一户华人家庭被迁往乡村的一栋房子,却发现一名年幼的马来族女孩早已藏身其中。',
      ),
    ],
    year: 2023,
    runtimeMinutes: 98,
    director: 'Ken Kin',
    genres: ['drama', 'science-fiction'],
    licenseId: 'CC-BY-3.0',
    attribution:
      'Pendatang (2023) by Kuman Pictures, in association with Sunstrong Entertainment & Tapir Films. Directed by Ken Kin. Licensed under CC BY 3.0. Re-encoded for streaming, with frames and a preview cut by Mention.',
    rights: {
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:PENDATANG_(2023)_full_movie.webm',
      licensor: 'Kuman Pictures',
      notes:
        "Original file: https://upload.wikimedia.org/wikipedia/commons/6/62/PENDATANG_%282023%29_full_movie.webm (3840x2160 VP9, 5902 s). First published by Kuman Pictures on YouTube (https://www.youtube.com/watch?v=yI50AwTDpiU) under CC BY 3.0; license reviewed on Wikimedia Commons on 2026-04-20 (YouTubeReview). Commons credit: \"Kuman Pictures\". Mention stores Wikimedia's 1080p transcode of that file in @mention's Oxy Files. Subtitles: en, ms, zh-Hans, zh-Hant, it, yue from the Commons TimedText pages of that file (Wikimedia Commons contributors, CC BY-SA 4.0); es, ta, id, ja from Kuman Pictures' official upload https://www.youtube.com/watch?v=yI50AwTDpiU (Kuman Pictures official upload; YouTube licence field: Creative Commons Attribution license (reuse allowed); subtitles es/ta/id/ja by Kuman Pictures, CC BY 3.0). Artwork: poster (frame at 55:00) and backdrop (frame at 10:00) extracted from the 1080p copy; card art landscape (frame at 45:00, 1920x1080) and portrait (frame at 30:00, 1000x1500) extracted text-free from the 4K Commons original, all CC BY 3.0 by Kuman Pictures; title logo: the film's original title treatment cropped from Kuman Pictures' official artwork https://commons.wikimedia.org/wiki/File:Pendatang.jpg (CC BY 3.0, Kuman Pictures), background removed to a transparent PNG. No AI imagery.",
    },
    allowedCountries: null,
    featuredRank: 1,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/transcoded/6/62/PENDATANG_%282023%29_full_movie.webm/PENDATANG_%282023%29_full_movie.webm.1080p.vp9.webm',
      mime: 'video/webm',
    },
    backdrop: { at: 420 },
    poster: { at: 2940, centerX: 0.33 },
    trailer: { at: 400, seconds: 20 },
    // The Sunstrong, Kuman and Tapir logos from the opening black; the story's first frame at 25.8 s.
    intro: { startSec: 0, endSec: 25.8 },
    // One source per language: Commons' tracks, and the producer's own where Commons has none.
    subtitles: [
      pendatangCommons('en', 'English', 'en'),
      pendatangCommons('ms', 'Bahasa Melayu', 'ms'),
      pendatangCommons('zh-Hans', '中文（简体）', 'zh-hans'),
      pendatangCommons('zh-Hant', '中文（繁體）', 'zh-hant'),
      pendatangCommons('it', 'Italiano', 'it'),
      commons('yue', '粵語', 'yue'),
      kuman('es', 'Español'),
      kuman('ta', 'தமிழ்'),
      kuman('id', 'Bahasa Indonesia'),
      kuman('ja', '日本語'),
      // Translated from Commons' English track, so under its license (CC BY-SA).
      ...translatedTracks(
        'ca fr de pt ar hi ko ru',
        'the English subtitles of Wikimedia Commons contributors',
        COMMONS_TEXT_LICENSE,
      ),
    ],
    spokenAudioLanguages: ['zh', 'ms'],
  },
  {
    slug: 'singularity',
    // Its title logo: Blender Studio's own (https://studio.blender.org/files/public/logo/85/77/8577466d4b7170f4cfe1a9933373e84c.webp, published on https://studio.blender.org/projects/singularity/), stored as published (its WebP re-encoded losslessly to PNG). A trademark, outside the film's license.
    logoInk: 'light',
    titleLogos: titleLogo('singularity.png', 'SINGULARITY', 'Singularity', 'official'),
    kind: 'short',
    title: 'Singularity',
    synopsis: [
      en(
        "A painterly space adventure set in a universe before the beginning of our time. When an ominous cosmic event swallows a small space critter's home, he must find refuge among a group of others, watched over by a mysterious celestial being.",
      ),
      es(
        'Una aventura espacial pictórica en un universo anterior al principio de nuestro tiempo. Cuando un siniestro suceso cósmico se traga el hogar de una pequeña criatura espacial, esta debe buscar refugio entre otras como ella, bajo la mirada de un misterioso ser celestial.',
      ),
      ar(
        'مغامرة فضائية بلمسة فنية تشبه اللوحات المرسومة، تدور أحداثها في كون سابق لبداية زماننا. حين تبتلع ظاهرة كونية مشؤومة موطن مخلوق فضائي صغير، يتعيّن عليه أن يجد ملاذًا بين مجموعة من أمثاله، بينما يراقبهم كائن سماوي غامض.',
      ),
      bn(
        'আমাদের সময়ের শুরুর আগের এক মহাবিশ্বে ঘটা, তুলিতে আঁকা ছবির মতো এক মহাকাশ-অভিযান। এক অশুভ মহাজাগতিক ঘটনা যখন ছোট্ট এক মহাকাশ-প্রাণীর বাসস্থান গ্রাস করে নেয়, তখন তাকে অন্যদের একটি দলের মাঝে আশ্রয় খুঁজে নিতে হয়, যাদের ওপর নজর রাখে এক রহস্যময় মহাজাগতিক সত্তা।',
      ),
      ca(
        "Una aventura espacial pictòrica en un univers anterior al començament del nostre temps. Quan un sinistre esdeveniment còsmic engoleix la llar d'una petita criatura espacial, aquesta ha de buscar refugi entre d'altres com ella, sota la mirada d'un misteriós ésser celestial.",
      ),
      de(
        'Ein malerisches Weltraumabenteuer in einem Universum vor dem Beginn unserer Zeit. Als ein unheilvolles kosmisches Ereignis das Zuhause eines kleinen Weltraumwesens verschlingt, muss es Zuflucht bei einer Gruppe anderer suchen, über die ein geheimnisvolles himmlisches Wesen wacht.',
      ),
      fr(
        "Une aventure spatiale picturale dans un univers antérieur au commencement de notre temps. Lorsqu'un sinistre événement cosmique engloutit le foyer d'une petite créature de l'espace, celle-ci doit trouver refuge parmi d'autres créatures, sous le regard d'un mystérieux être céleste.",
      ),
      hi(
        'हमारे समय की शुरुआत से पहले के एक ब्रह्मांड में रची गई, चित्रकारी जैसी शैली की अंतरिक्ष यात्रा। जब एक अशुभ ब्रह्मांडीय घटना एक नन्हे अंतरिक्ष जीव का घर निगल लेती है, तो उसे दूसरे जीवों के एक समूह के बीच शरण ढूँढनी पड़ती है, जिन पर एक रहस्यमय खगोलीय सत्ता की नज़र रहती है।',
      ),
      id(
        'Petualangan luar angkasa bergaya lukisan yang berlatar di alam semesta sebelum awal waktu kita. Ketika peristiwa kosmik yang mengerikan menelan rumah seekor makhluk angkasa kecil, ia harus mencari perlindungan di antara sekelompok makhluk lain, yang diawasi oleh sosok langit yang misterius.',
      ),
      it(
        "Un'avventura spaziale pittorica in un universo precedente all'inizio del nostro tempo. Quando un sinistro evento cosmico inghiotte la casa di una piccola creatura spaziale, questa deve cercare rifugio tra altre come lei, sotto lo sguardo di un misterioso essere celeste.",
      ),
      ja(
        '私たちの時代が始まるよりも前の宇宙を舞台にした、絵画のような宇宙冒険。不吉な宇宙の異変によって住処をのみ込まれた小さな宇宙の生き物は、謎めいた天上の存在に見守られながら、仲間たちのもとに身を寄せる場所を探さなければならない。',
      ),
      pt(
        'Uma aventura espacial pictórica em um universo anterior ao início do nosso tempo. Quando um sinistro evento cósmico engole o lar de uma pequena criatura espacial, ela precisa buscar refúgio entre outras como ela, sob o olhar de um misterioso ser celestial.',
      ),
      ru(
        'Живописное космическое приключение во вселенной, существовавшей до начала нашего времени. Когда зловещее космическое событие поглощает дом маленького космического зверька, ему приходится искать убежище среди других таких же существ, за которыми присматривает загадочное небесное создание.',
      ),
      tr(
        'Zamanımızın başlangıcından önceki bir evrende geçen, resim tadında bir uzay macerası. Uğursuz bir kozmik olay küçük bir uzay yaratığının yuvasını yutunca, yaratık gizemli bir göksel varlığın gözetiminde, kendi gibiler arasında sığınacak bir yer bulmak zorunda kalır.',
      ),
      zh(
        '一部宛如油画的太空冒险,故事发生在我们的时间开始之前的宇宙。当一场不祥的宇宙事件吞没了一只太空小生物的家园,它必须在一群同类之中寻找庇护,而一位神秘的天体存在则在一旁默默守望。',
      ),
    ],
    year: 2026,
    runtimeMinutes: 7,
    director: 'Andy Goralczyk',
    genres: ['animation', 'science-fiction'],
    licenseId: 'CC-BY-4.0',
    ageRating: '8',
    attribution:
      'Blender Studio, CC BY — (CC) Blender Foundation | studio.blender.org. Singularity (2026), directed by Andy Goralczyk. Licensed under CC BY 4.0. Re-encoded for streaming, with frames and a preview cut by Mention. ' +
      BLENDER_LOGO_CREDIT,
    rights: {
      sourceUrl: 'https://studio.blender.org/projects/singularity/',
      licensor: 'Blender Studio',
      notes:
        "License and credit: https://studio.blender.org/projects/singularity/pages/licensing/ — attribution \"(CC) Blender Foundation | studio.blender.org\". Excluded from the license: all logos (the Blender logo, the Singularity logo, the Creative Commons logo, sponsor logos) and associated trademarks. Mention shows the Singularity logo only, as Blender Studio publishes it (unmodified), as the trademark that names the film (Oxy's decision, 2026-12-13), and no other; its frames and preview avoid the film's title and credit cards. File: the Wikimedia Commons copy https://commons.wikimedia.org/wiki/File:SINGULARITY_-_Blender_Open_Movie-full_movie.webm (from Blender Studio's YouTube upload https://www.youtube.com/watch?v=l5OZu-IrXpw); Mention stores that 3840x1608 original in @mention's Oxy Files. Age 8+: the director, Andy Goralczyk (https://studio.blender.org/blog/announcing-singularity/: \"I wouldn't recommend it for kids below the age of 8\").",
    },
    allowedCountries: null,
    featuredRank: 2,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/f/f2/SINGULARITY_-_Blender_Open_Movie-full_movie.webm',
      mime: 'video/webm',
    },
    backdrop: { at: 40 },
    poster: { at: 160, centerX: 0.4 },
    trailer: { at: 125, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'dominion',
    // Its title logo: the DOMINION title of Farm Transparency Project's official poster (https://www.dominionmovement.com/images/Poster-6-web.jpg, https://www.dominionmovement.com/posters), cut out by Mention to a transparent white ink (CC BY 4.0, as the film).
    logoInk: 'light',
    titleLogos: titleLogo('dominion.png', 'DOMINION', 'Dominion', 'adapted'),
    kind: 'movie',
    title: 'Dominion',
    synopsis: [
      en(
        '18+: graphic footage of cruelty to animals. Using drones, hidden and handheld cameras, Dominion exposes animal agriculture and other ways humans use animals — for food, clothing, entertainment and research — and questions the morality of our dominion over them. Filmed in Australia.',
      ),
      es(
        'Para mayores de 18 años: imágenes explícitas de crueldad contra animales. Con drones y cámaras ocultas y de mano, Dominion expone la ganadería y otras formas en que los humanos usan a los animales —alimentación, ropa, entretenimiento e investigación— y cuestiona la moralidad de nuestro dominio sobre ellos. Filmado en Australia.',
      ),
      ar(
        '18+: لقطات صريحة لقسوة ضد الحيوانات. يكشف فيلم Dominion، مستخدمًا الطائرات المسيّرة والكاميرات الخفية والمحمولة باليد، واقع تربية الحيوانات للأغراض الزراعية وسائر الطرق التي يستخدم بها البشر الحيوانات، من أجل الغذاء والملابس والترفيه والأبحاث، ويتساءل عن أخلاقية سيطرتنا عليها. صُوِّر في أستراليا.',
      ),
      bn(
        '18+: পশুর প্রতি নিষ্ঠুরতার বীভৎস দৃশ্য রয়েছে। ড্রোন, লুকানো ও হাতে ধরা ক্যামেরা ব্যবহার করে Dominion পশুপালন শিল্প এবং মানুষ যেসব উপায়ে প্রাণীদের ব্যবহার করে — খাদ্য, পোশাক, বিনোদন ও গবেষণার জন্য — তা উন্মোচন করে এবং প্রাণীদের ওপর আমাদের কর্তৃত্বের নৈতিকতা নিয়ে প্রশ্ন তোলে। অস্ট্রেলিয়ায় ধারণ করা।',
      ),
      ca(
        'Per a majors de 18 anys: imatges explícites de crueltat envers els animals. Amb drons i càmeres amagades i de mà, Dominion exposa la ramaderia i altres maneres com els humans fem servir els animals —alimentació, roba, entreteniment i recerca— i qüestiona la moralitat del nostre domini sobre ells. Filmat a Austràlia.',
      ),
      de(
        '18+: explizite Aufnahmen von Tierquälerei. Mit Drohnen sowie versteckten Kameras und Handkameras legt Dominion die Tierhaltung in der Landwirtschaft und andere Arten offen, wie Menschen Tiere nutzen – für Nahrung, Kleidung, Unterhaltung und Forschung – und stellt die Moral unserer Herrschaft über sie infrage. Gedreht in Australien.',
      ),
      fr(
        "18+ : images explicites de cruauté envers les animaux. À l'aide de drones, de caméras cachées et de caméras à main, Dominion met au jour l'élevage et les autres manières dont les humains utilisent les animaux — pour l'alimentation, l'habillement, le divertissement et la recherche — et interroge la moralité de notre domination sur eux. Tourné en Australie.",
      ),
      hi(
        '18+: पशु क्रूरता के विचलित करने वाले दृश्य। ड्रोन, छिपे हुए और हाथ में पकड़े जाने वाले कैमरों की मदद से Dominion पशुपालन उद्योग और उन सभी तरीकों को उजागर करता है जिनसे इंसान जानवरों का इस्तेमाल करते हैं — भोजन, कपड़ों, मनोरंजन और शोध के लिए — और उन पर हमारे प्रभुत्व की नैतिकता पर सवाल उठाता है। ऑस्ट्रेलिया में फ़िल्माई गई।',
      ),
      id(
        '18+: berisi cuplikan eksplisit kekejaman terhadap hewan. Dengan drone, kamera tersembunyi, dan kamera genggam, Dominion membongkar industri peternakan dan berbagai cara lain manusia memanfaatkan hewan — untuk pangan, pakaian, hiburan, dan penelitian — serta mempertanyakan moralitas kekuasaan kita atas mereka. Difilmkan di Australia.',
      ),
      it(
        "Vietato ai minori di 18 anni: immagini esplicite di crudeltà sugli animali. Con droni, telecamere nascoste e portatili, Dominion mette a nudo l'allevamento e gli altri modi in cui gli esseri umani sfruttano gli animali — per cibo, abbigliamento, intrattenimento e ricerca — e mette in discussione la moralità del nostro dominio su di loro. Girato in Australia.",
      ),
      ja(
        '18+:動物への残酷な行為を生々しく映した映像を含みます。ドローンや隠しカメラ、手持ちカメラを用いて、Dominion は畜産業をはじめ、食料、衣類、娯楽、研究のために人間が動物を利用するさまざまな方法を暴き、人間による動物の支配のあり方に倫理的な問いを投げかける。オーストラリアで撮影。',
      ),
      pt(
        'Para maiores de 18 anos: imagens explícitas de crueldade contra animais. Com drones e câmeras escondidas e portáteis, Dominion expõe a pecuária e outras formas como os humanos usam os animais — para alimentação, vestuário, entretenimento e pesquisa — e questiona a moralidade do nosso domínio sobre eles. Filmado na Austrália.',
      ),
      ru(
        '18+: откровенные кадры жестокого обращения с животными. С помощью дронов, скрытых и ручных камер Dominion разоблачает животноводство и другие способы, которыми люди используют животных, — ради еды, одежды, развлечений и научных исследований, — и ставит под сомнение нравственность нашего господства над ними. Снято в Австралии.',
      ),
      tr(
        "18+: Hayvanlara yönelik zulme dair çarpıcı görüntüler içerir. Dronlar, gizli kameralar ve el kameralarıyla Dominion, hayvancılığı ve insanların hayvanları kullandığı diğer yolları (gıda, giyim, eğlence ve araştırma) gözler önüne seriyor ve onlar üzerindeki hâkimiyetimizin ahlakî boyutunu sorguluyor. Avustralya'da çekildi.",
      ),
      zh(
        '18+:含有虐待动物的血腥画面。Dominion 借助无人机、隐藏摄像机和手持摄像机,揭露畜牧业,以及人类为食物、服饰、娱乐和研究而利用动物的其他方式,并质疑我们对动物的统治在道德上是否站得住脚。拍摄于澳大利亚。',
      ),
    ],
    year: 2018,
    runtimeMinutes: 120,
    director: 'Chris Delforce',
    genres: ['documentary'],
    licenseId: 'CC-BY-4.0',
    ageRating: '18',
    sensitiveContent: true,
    attribution: `Dominion (2018) by Farm Transparency Project, directed by Chris Delforce. Licensed under CC BY 4.0. ${RE_ENCODED} Title logo cut out by Mention from the film's official poster.`,
    rights: {
      sourceUrl:
        'https://commons.wikimedia.org/wiki/File:Dominion_(2018)_%E2%80%93_full_documentary.webm',
      licensor: 'Farm Transparency Project',
      notes:
        'License reviewed on the Wikimedia Commons file page: {{CC-BY-4.0}}, with the producer\'s confirmation by email ("Yes CCBY for Dominion is intentional – it belongs to the movement"). Mention stores Wikimedia\'s 1080p transcode. Subtitles: the 37 official files at https://www.dominionmovement.com/subtitles (one per language, translators credited per track), which states no separate license: Legal treats them as CC BY 4.0 like the film, which the FAQ of its rights holder publishes under CC BY 4.0 (2026-12-16). 18+: graphic animal cruelty; the artwork and preview avoid it.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: commons1080p('0/0b', 'Dominion_%282018%29_%E2%80%93_full_documentary.webm'),
    backdrop: { at: 4280 },
    poster: { at: 100, centerX: 0.62 },
    trailer: { at: 128, seconds: 15 },
    // The opening credits, after the narrated prologue (its last shot ends at 154.3 s): Aussie Farms
    // presents, the credits over farm footage with no narration, DOMINION, black; Pigs fades in at 252.7 s.
    intro: { startSec: 154.3, endSec: 252.7 },
    subtitles: DOMINION_TRACKS,
    spokenAudioLanguages: ['en'],
  },
  {
    slug: 'paywall',
    // Its title logo is a light ink (under 3:1 on the light page): a dark ground there.
    logoInk: 'light',
    kind: 'movie',
    title: 'Paywall: The Business of Scholarship',
    synopsis: [
      en(
        'A documentary on the need for open access to research and science. It questions the $25.2 billion a year that flows to for-profit academic publishers and the 35–40% profit margin of the largest of them, Elsevier, higher than that of some of the most profitable technology companies.',
      ),
      es(
        'Un documental sobre la necesidad del acceso abierto a la investigación y la ciencia. Cuestiona los 25.200 millones de dólares anuales que van a las editoriales académicas con ánimo de lucro y el margen de beneficio del 35-40 % de la mayor de ellas, Elsevier, superior al de algunas de las tecnológicas más rentables.',
      ),
      ar(
        'وثائقي عن الحاجة إلى الوصول المفتوح إلى الأبحاث والعلوم. يتساءل عن 25.2 مليار دولار تتدفق سنويًا إلى دور النشر الأكاديمية الربحية، وعن هامش الربح البالغ 35–40% لدى أكبرها، إلسفير، وهو أعلى من هامش بعض أكثر شركات التكنولوجيا ربحية.',
      ),
      bn(
        'গবেষণা ও বিজ্ঞানে উন্মুক্ত প্রবেশাধিকারের প্রয়োজনীয়তা নিয়ে একটি প্রামাণ্যচিত্র। মুনাফাভিত্তিক একাডেমিক প্রকাশকদের কাছে প্রতি বছর যে 25.2 বিলিয়ন ডলার যায়, এবং তাদের মধ্যে সবচেয়ে বড় প্রকাশক এলসেভিয়ারের 35–40% মুনাফার হার — যা কিছু সবচেয়ে লাভজনক প্রযুক্তি কোম্পানির চেয়েও বেশি — তা নিয়ে এটি প্রশ্ন তোলে।',
      ),
      ca(
        "Un documental sobre la necessitat de l'accés obert a la recerca i la ciència. Qüestiona els 25.200 milions de dòlars anuals que van a parar a les editorials acadèmiques amb ànim de lucre i el marge de benefici del 35-40 % de la més gran, Elsevier, superior al d'algunes de les tecnològiques més rendibles.",
      ),
      de(
        'Eine Dokumentation über die Notwendigkeit eines offenen Zugangs zu Forschung und Wissenschaft. Sie stellt die 25,2 Milliarden US-Dollar infrage, die jährlich an gewinnorientierte Wissenschaftsverlage fließen, sowie die Gewinnmarge von 35–40 % des größten unter ihnen, Elsevier, die höher ist als die mancher der profitabelsten Technologiekonzerne.',
      ),
      fr(
        "Un documentaire sur la nécessité d'un accès ouvert à la recherche et à la science. Il remet en question les 25,2 milliards de dollars par an qui vont aux éditeurs académiques à but lucratif et la marge bénéficiaire de 35 à 40 % du plus grand d'entre eux, Elsevier, supérieure à celle de certaines des entreprises technologiques les plus rentables.",
      ),
      hi(
        'शोध और विज्ञान तक खुली पहुँच की ज़रूरत पर एक वृत्तचित्र। यह हर साल मुनाफ़े के लिए चलने वाले अकादमिक प्रकाशकों को जाने वाले 25.2 अरब डॉलर और उनमें सबसे बड़े प्रकाशक एल्सेवियर के 35–40% मुनाफ़े के मार्जिन पर सवाल उठाता है, जो कुछ सबसे मुनाफ़े वाली टेक्नोलॉजी कंपनियों से भी ज़्यादा है।',
      ),
      id(
        'Dokumenter tentang perlunya akses terbuka terhadap riset dan sains. Film ini mempertanyakan dana US$25,2 miliar per tahun yang mengalir ke penerbit akademik berorientasi laba dan margin laba 35–40% milik penerbit terbesarnya, Elsevier, yang lebih tinggi daripada beberapa perusahaan teknologi paling menguntungkan.',
      ),
      it(
        "Un documentario sulla necessità dell'accesso aperto alla ricerca e alla scienza. Mette in discussione i 25,2 miliardi di dollari l'anno che vanno agli editori accademici a scopo di lucro e il margine di profitto del 35-40% del più grande tra loro, Elsevier, superiore a quello di alcune delle aziende tecnologiche più redditizie.",
      ),
      ja(
        '研究と科学へのオープンアクセスの必要性を訴えるドキュメンタリー。営利目的の学術出版社に毎年流れ込む252億ドルと、その最大手エルゼビアの35〜40%という利益率(一部の最も収益性の高いテクノロジー企業を上回る水準)を問いただす。',
      ),
      pt(
        'Um documentário sobre a necessidade de acesso aberto à pesquisa e à ciência. Questiona os 25,2 bilhões de dólares por ano que vão para as editoras acadêmicas com fins lucrativos e a margem de lucro de 35–40% da maior delas, a Elsevier, superior à de algumas das empresas de tecnologia mais lucrativas.',
      ),
      ru(
        'Документальный фильм о необходимости открытого доступа к исследованиям и науке. Он ставит под вопрос 25,2 млрд долларов в год, которые уходят коммерческим научным издательствам, и маржу прибыли крупнейшего из них, Elsevier, — 35–40 %, что выше, чем у некоторых самых прибыльных технологических компаний.',
      ),
      tr(
        "Araştırmaya ve bilime açık erişim ihtiyacını ele alan bir belgesel. Kâr amacı güden akademik yayıncılara her yıl akan 25,2 milyar doları ve bunların en büyüğü Elsevier'in, en kârlı teknoloji şirketlerinden bazılarınınkini aşan yüzde 35–40'lık kâr marjını sorguluyor.",
      ),
      zh(
        '一部探讨研究与科学为何需要开放获取的纪录片。影片质疑每年流向营利性学术出版商的252亿美元,以及其中规模最大的爱思唯尔高达35%至40%的利润率,这一数字高于一些最赚钱的科技公司。',
      ),
    ],
    year: 2018,
    runtimeMinutes: 65,
    director: 'Jason Schmitt',
    genres: ['documentary'],
    licenseId: 'CC-BY-4.0',
    attribution: `Paywall: The Business of Scholarship (2018), produced and directed by Jason Schmitt. Licensed under CC BY 4.0. Title logo recolored by Mention, outer frame removed from the original logo. ${RE_ENCODED}`,
    rights: {
      sourceUrl: 'https://archive.org/details/PaywallTheBusinessOfScholarshipFinalMovieMastered',
      licensor: 'Jason Schmitt',
      notes:
        "CC BY 4.0: the director's own Internet Archive upload (licenseurl by/4.0) and the Wikimedia Commons file page. File: the 1080p copy https://archive.org/details/paywall_the_business_of_scholarship_documentary (licenseurl by/4.0). paywallthemovie.com no longer belongs to the film (it serves unrelated content, checked 2026-12-13). English subtitles: the official track of https://github.com/paywallthemovie/subtitles (whose download on Amara refuses automated requests), from the copy Sau-chin Chen, its official Traditional Chinese translator, published at https://github.com/SCgeeker/Paywall_CH_Subtitles (CC BY 4.0); its closing cues credit the same transcribers, and its timing matches this file (offset 0).",
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://archive.org/download/paywall_the_business_of_scholarship_documentary/paywall_the_business_of_scholarship_1080p.mp4',
      mime: 'video/mp4',
    },
    subtitles: [
      {
        language: 'en',
        label: 'English',
        source: 'url',
        url: 'https://raw.githubusercontent.com/SCgeeker/Paywall_CH_Subtitles/4b4ffc0cbafd1d08bc4e0974dbd5454967a4acf9/Paywall%20The%20Business%20of%20Scholarship%20CC%20BY%2040.en.srt',
        credit:
          'Giannis Tsakonas, based on a transcription by an anonymous Lifespan.io member, with Elena Milova, Joshua Conway and others; CC BY 4.0',
        creditUrl: 'https://github.com/paywallthemovie/subtitles',
        license: { name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' },
      },
      {
        language: 'zh-TW',
        label: '中文（繁體）',
        source: 'url',
        // Sau-Chin Chen's set, at the same commit as the English one (the film's official subtitles page lists it).
        url: 'https://raw.githubusercontent.com/SCgeeker/Paywall_CH_Subtitles/4b4ffc0cbafd1d08bc4e0974dbd5454967a4acf9/Paywall%20The%20Business%20of%20Scholarship%20CC%20BY%2040.zh-tw.srt',
        credit: 'Sau-Chin Chen, CC BY 4.0',
        creditUrl: 'https://github.com/SCgeeker/Paywall_CH_Subtitles',
        license: { name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' },
      },
    ],
    backdrop: { at: 388 },
    poster: { at: 77, centerX: 0.41 },
    trailer: { at: 22, seconds: 16 },
    // Utopian Turtletop Productions' animated logo from the opening black, until it whites out at 18.4 s,
    // where the radio cold open begins (its voice from 19.1 s).
    intro: { startSec: 0, endSec: 18.4 },
    spokenAudioLanguages: ['en'],
  },
  blender({
    slug: 'spring',
    // Its title logo: Blender Studio's own (published on https://studio.blender.org/projects/spring/), as published, already in @mention's Oxy Files. A
    // trademark, outside the film's license.
    titleLogos: [
      {
        language: 'en',
        fileId: '01a26fd1-ee9a-7c64-9222-96d49cfcf110',
        title: 'SPRING',
        alt: 'Spring',
        source: 'official',
        original: true,
      },
    ],
    title: 'Spring',
    synopsis: [
      en('A shepherd girl and her dog face ancient spirits to continue the cycle of life.'),
      es(
        'Una pastora y su perro se enfrentan a espíritus ancestrales para que el ciclo de la vida continúe.',
      ),
      ar('فتاة راعية وكلبها يواجهان أرواحًا قديمة لتستمر دورة الحياة.'),
      bn('এক রাখাল মেয়ে ও তার কুকুর জীবনচক্র চালু রাখতে প্রাচীন আত্মাদের মুখোমুখি হয়।'),
      ca(
        "Una pastora i el seu gos s'enfronten a esperits ancestrals perquè el cicle de la vida continuï.",
      ),
      de(
        'Ein Hirtenmädchen und ihr Hund stellen sich uralten Geistern, damit der Kreislauf des Lebens weitergeht.',
      ),
      fr(
        'Une jeune bergère et son chien affrontent des esprits ancestraux pour que le cycle de la vie se poursuive.',
      ),
      hi('एक चरवाहा लड़की और उसका कुत्ता जीवन-चक्र को आगे बढ़ाने के लिए प्राचीन आत्माओं का सामना करते हैं।'),
      id(
        'Seorang gadis penggembala dan anjingnya menghadapi roh-roh purba demi melanjutkan siklus kehidupan.',
      ),
      it(
        'Una pastorella e il suo cane affrontano antichi spiriti per far sì che il ciclo della vita continui.',
      ),
      ja('羊飼いの少女と愛犬が、命の循環をつなぐために太古の精霊たちに立ち向かう。'),
      pt(
        'Uma pastora e seu cachorro enfrentam espíritos ancestrais para que o ciclo da vida continue.',
      ),
      ru(
        'Девочка-пастушка и её собака противостоят древним духам, чтобы круговорот жизни продолжался.',
      ),
      tr('Çoban bir kız ve köpeği, yaşam döngüsünün sürmesi için kadim ruhlarla yüzleşir.'),
      zh('一名牧羊少女和她的狗直面远古的精灵,只为让生命的轮回生生不息。'),
    ],
    year: 2019,
    runtimeMinutes: 8,
    director: 'Andy Goralczyk',
    genres: ['animation'],
    credit: '© Blender Foundation | cloud.blender.org/spring',
    notes:
      'CC BY 4.0, https://studio.blender.org/projects/spring/pages/about/ (attribution "© Blender Foundation | cloud.blender.org/spring"). No dialogue; subtitles (titles and credits) from Commons TimedText (CC BY-SA 4.0). File: Wikimedia\'s 1080p transcode of https://commons.wikimedia.org/wiki/File:Spring_-_Blender_Open_Movie.webm (license reviewed).',
    download: commons1080p('a/a5', 'Spring_-_Blender_Open_Movie.webm'),
    subtitles: commonsTracks(
      'Spring_-_Blender_Open_Movie.webm',
      'ar cs en es es-419 fa fr hi hr hu id it ja ka ko lt nl pl pt pt-br ro sr tr vi zh-cn zh-tw',
    ),
    backdrop: { at: 232, centerX: 0.55 },
    poster: { at: 324, centerX: 0.62 },
    trailer: { at: 228, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  }),
  blender({
    slug: 'coffee-run',
    // Its title logo: Blender Studio's own (https://studio.blender.org/files/public/logo/d7/f2/d7f2b33ae8c0806edd512b294ca3b0b4.png, published on https://studio.blender.org/projects/coffee-run/), stored as published. A trademark, outside the film's license.
    logoInk: 'light',
    titleLogos: titleLogo('coffee-run.png', 'coffee RUN', 'Coffee Run', 'official'),
    title: 'Coffee Run',
    synopsis: [
      en(
        'Fuelled by caffeine, a young woman runs through the bittersweet memories of a past relationship.',
      ),
      es(
        'Impulsada por la cafeína, una joven corre a través de los recuerdos agridulces de una relación pasada.',
      ),
      ar('مدفوعة بالكافيين، تركض شابة عبر ذكريات حلوة ومُرّة لعلاقة انتهت.'),
      bn('ক্যাফেইনের জোরে এক তরুণী ছুটে চলে অতীতের এক সম্পর্কের মিষ্টি-তেতো স্মৃতির ভেতর দিয়ে।'),
      ca(
        "Impulsada per la cafeïna, una jove corre a través dels records agredolços d'una relació passada.",
      ),
      de(
        'Angetrieben von Koffein rennt eine junge Frau durch die bittersüßen Erinnerungen an eine vergangene Beziehung.',
      ),
      fr(
        "Portée par la caféine, une jeune femme court à travers les souvenirs doux-amers d'une relation passée.",
      ),
      hi('कैफ़ीन के सहारे एक युवती एक बीते रिश्ते की खट्टी-मीठी यादों के बीच दौड़ती चली जाती है।'),
      id(
        'Berbekal kafein, seorang perempuan muda berlari menembus kenangan pahit manis dari hubungan di masa lalu.',
      ),
      it(
        'Spinta dalla caffeina, una giovane donna corre attraverso i ricordi agrodolci di una relazione passata.',
      ),
      ja(
        'カフェインに背中を押され、ひとりの若い女性が、過ぎ去った恋のほろ苦い記憶の中を駆け抜ける。',
      ),
      pt(
        'Movida a cafeína, uma jovem corre pelas lembranças agridoces de um relacionamento passado.',
      ),
      ru(
        'Заряженная кофеином, молодая женщина бежит сквозь горько-сладкие воспоминания о прошлых отношениях.',
      ),
      tr('Kafeinin gücüyle bir genç kadın, geçmiş bir ilişkinin buruk anılarının arasından koşar.'),
      zh('在咖啡因的驱使下,一名年轻女子在一段过往恋情苦乐参半的回忆中奔跑。'),
    ],
    year: 2020,
    runtimeMinutes: 3,
    director: 'Hjalti Hjálmarsson',
    genres: ['animation', 'drama'],
    notes:
      "CC BY 4.0, https://studio.blender.org/projects/coffee-run/pages/licensing/. No subtitles published. File: Blender's own 1080p on https://video.blender.org/w/ff8fe61b-026f-4f07-b66b-2a790d6f6ab1.",
    download: {
      url: 'https://video.blender.org/download/web-videos/ff8fe61b-026f-4f07-b66b-2a790d6f6ab1-804.mp4',
      mime: 'video/mp4',
    },
    backdrop: { at: 48 },
    poster: { at: 77, centerX: 0.34 },
    trailer: { at: 36, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  }),
  blender({
    slug: 'sprite-fright',
    // Its title logo: Blender Studio's own (https://studio.blender.org/files/public/logo/8a/5a/8a5a7dce55e93c13127cf865782ed159.png, published on https://studio.blender.org/projects/sprite-fright/), stored as published. A trademark, outside the film's license.
    logoInk: 'light',
    titleLogos: titleLogo('sprite-fright.png', 'SPRITE FRIGHT', 'Sprite Fright', 'official'),
    title: 'Sprite Fright',
    ageRating: '13',
    synopsis: [
      en(
        "An 80's-inspired horror comedy set in Britain: when a group of rowdy teenagers treks into an isolated forest, they discover peaceful mushroom creatures that turn out to be an unexpected force of nature.",
      ),
      es(
        'Una comedia de terror al estilo de los años 80 ambientada en Gran Bretaña: un grupo de adolescentes alborotadores se adentra en un bosque aislado y descubre unas pacíficas criaturas-seta que resultan ser una inesperada fuerza de la naturaleza.',
      ),
      ar(
        'فيلم كوميديا رعب مستوحى من ثمانينيات القرن الماضي تدور أحداثه في بريطانيا: عندما تتوغل مجموعة من المراهقين الصاخبين في غابة معزولة، يكتشفون مخلوقات فطرية مسالمة تتحول إلى قوة طبيعية غير متوقعة.',
      ),
      bn(
        'আশির দশকের অনুপ্রেরণায় তৈরি, ব্রিটেনের পটভূমিতে এক হরর কমেডি: একদল হইচইপ্রিয় কিশোর যখন এক নির্জন বনে হেঁটে ঢোকে, তারা আবিষ্কার করে শান্তিপ্রিয় ব্যাঙের ছাতার মতো প্রাণীদের, যারা শেষমেশ প্রকৃতির এক অপ্রত্যাশিত শক্তি হয়ে ওঠে।',
      ),
      ca(
        "Una comèdia de terror a l'estil dels anys 80 ambientada a Gran Bretanya: un grup d'adolescents esbojarrats s'endinsa en un bosc isolat i descobreix unes pacífiques criatures-bolet que resulten ser una inesperada força de la natura.",
      ),
      de(
        'Eine von den Achtzigern inspirierte Horrorkomödie in Großbritannien: Als eine Gruppe ungestümer Teenager in einen abgelegenen Wald zieht, entdeckt sie friedliche Pilzwesen, die sich als unerwartete Naturgewalt entpuppen.',
      ),
      fr(
        "Une comédie d'horreur d'inspiration années 80, située en Grande-Bretagne : lorsqu'une bande d'adolescents turbulents s'aventure dans une forêt isolée, ils découvrent de paisibles créatures-champignons qui se révèlent être une force de la nature inattendue.",
      ),
      hi(
        '80 के दशक से प्रेरित एक हॉरर कॉमेडी, जो ब्रिटेन में सेट है: जब शोर-शराबे वाले किशोरों का एक झुंड एक सुनसान जंगल में निकल पड़ता है, तो उसे शांतिप्रिय मशरूम जीव मिलते हैं, जो प्रकृति की एक अप्रत्याशित ताक़त साबित होते हैं।',
      ),
      id(
        'Komedi horor bernuansa era 1980-an yang berlatar di Britania Raya: ketika sekelompok remaja berisik menjelajah ke hutan terpencil, mereka menemukan makhluk jamur yang damai, yang ternyata menjadi kekuatan alam tak terduga.',
      ),
      it(
        "Una commedia horror in stile anni '80 ambientata in Gran Bretagna: un gruppo di adolescenti chiassosi si addentra in una foresta isolata e scopre pacifiche creature-fungo che si rivelano una forza della natura inaspettata.",
      ),
      ja(
        '80年代風のホラーコメディで、舞台はイギリス。騒々しいティーンエイジャーたちが人里離れた森に足を踏み入れ、穏やかなキノコの生き物たちと出会う。ところが彼らは、思いがけない自然の脅威だった。',
      ),
      pt(
        'Uma comédia de terror inspirada nos anos 80, ambientada na Grã-Bretanha: um grupo de adolescentes arruaceiros se embrenha em uma floresta isolada e descobre criaturas-cogumelo pacíficas que se revelam uma inesperada força da natureza.',
      ),
      ru(
        'Комедийный ужастик в духе 80-х, действие которого происходит в Британии: когда компания шумных подростков отправляется в глухой лес, они находят мирных грибных созданий, которые оказываются неожиданной стихийной силой.',
      ),
      tr(
        "80'lerden esinlenen, Britanya'da geçen bir korku komedisi: Bir grup gürültücü genç ıssız bir ormana yürüyerek girer ve barışçıl mantar yaratıklarıyla karşılaşır; bu yaratıklar beklenmedik bir doğa gücü çıkar.",
      ),
      zh(
        '一部受80年代风格启发的恐怖喜剧,故事发生在英国:一群吵吵闹闹的青少年徒步走进一片与世隔绝的森林,发现了性情平和的蘑菇生物,而它们竟是一股出人意料的自然之力。',
      ),
    ],
    year: 2021,
    runtimeMinutes: 10,
    director: 'Matthew Luhn & Hjalti Hjálmarsson',
    genres: ['animation', 'comedy'],
    notes:
      'CC BY 4.0, stated on the film\'s end card ("licensed as creative commons attribution 4.0 © Blender Foundation"); https://studio.blender.org/projects/sprite-fright/pages/about/ reads "Attribution 1.0", taken as a typo. File: Wikimedia\'s 1080p transcode of the Commons copy (CC BY 4.0). Subtitles from Commons TimedText (CC BY-SA 4.0). Age 13+: a horror comedy (content-based, Oxy editorial).',
    download: commons1080p('7/76', 'Sprite_Fright_-_Blender_Open_Movie-full_movie.webm'),
    backdrop: { at: 188 },
    poster: { at: 214, centerX: 0.52 },
    trailer: { at: 205, seconds: 15 },
    subtitles: [
      // Blender Studio's own Malayalam captions on its YouTube upload, kept with the code.
      {
        language: 'ml',
        label: languageName('ml'),
        source: 'producer',
        credit: 'Blender Studio, CC BY 4.0',
        creditUrl: 'https://www.youtube.com/watch?v=_cMxraX_5RE',
        license: { name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' },
      },
      ...commonsTracks(
        'Sprite_Fright_-_Blender_Open_Movie-full_movie.webm',
        'bn de en es fa hu id it pt ru su',
      ),
    ],
    spokenAudioLanguages: ['en'],
  }),
  blender({
    slug: 'charge',
    // Its title logo: Blender Studio's own (published on https://studio.blender.org/projects/charge/), as published, already in @mention's Oxy Files. A
    // trademark, outside the film's license.
    titleLogos: [
      {
        language: 'en',
        fileId: '01a26f7e-cfe6-73c0-8b74-604de1f8ae54',
        title: 'CHARGE',
        alt: 'Charge',
        source: 'official',
        original: true,
      },
    ],
    title: 'Charge',
    synopsis: [
      en(
        'In a bleak world where power is scarce, an old man breaks into a battery factory and finds himself facing a deadly security droid.',
      ),
      es(
        'En un mundo desolado donde la energía escasea, un anciano se cuela en una fábrica de baterías y acaba enfrentándose a un letal androide de seguridad.',
      ),
      ar(
        'في عالم قاتم تشحّ فيه الطاقة، يقتحم رجل مسنّ مصنعًا للبطاريات فيجد نفسه في مواجهة روبوت أمني قاتل.',
      ),
      bn(
        'শক্তি দুষ্প্রাপ্য এমন এক বিষণ্ণ পৃথিবীতে এক বৃদ্ধ ব্যাটারি কারখানায় ঢুকে পড়ে এবং নিজেকে এক প্রাণঘাতী নিরাপত্তা ড্রয়েডের মুখোমুখি দেখতে পায়।',
      ),
      ca(
        "En un món desolat on l'energia escasseja, un ancià es cola en una fàbrica de bateries i acaba enfrontant-se a un letal androide de seguretat.",
      ),
      de(
        'In einer trostlosen Welt, in der Energie knapp ist, bricht ein alter Mann in eine Batteriefabrik ein und sieht sich plötzlich einem tödlichen Sicherheitsdroiden gegenüber.',
      ),
      fr(
        "Dans un monde désolé où l'énergie se fait rare, un vieil homme s'introduit dans une usine de batteries et se retrouve face à un droïde de sécurité mortel.",
      ),
      hi(
        'एक उजाड़ दुनिया में, जहाँ ऊर्जा की कमी है, एक बूढ़ा आदमी बैटरी फ़ैक्टरी में घुस जाता है और खुद को एक जानलेवा सुरक्षा ड्रॉइड के सामने पाता है।',
      ),
      id(
        'Di dunia suram yang kekurangan tenaga, seorang pria tua menyusup ke pabrik baterai dan mendapati dirinya berhadapan dengan droid keamanan yang mematikan.',
      ),
      it(
        "In un mondo desolato dove l'energia scarseggia, un vecchio si introduce in una fabbrica di batterie e si ritrova a fronteggiare un letale droide di sicurezza.",
      ),
      ja(
        '電力が乏しい荒涼とした世界で、ひとりの老人がバッテリー工場に忍び込み、命を狙う警備ドロイドと対峙することになる。',
      ),
      pt(
        'Em um mundo desolado onde a energia é escassa, um velho invade uma fábrica de baterias e se vê diante de um letal androide de segurança.',
      ),
      ru(
        'В безрадостном мире, где не хватает энергии, старик проникает на фабрику аккумуляторов и оказывается лицом к лицу со смертоносным охранным дроидом.',
      ),
      tr(
        'Enerjinin kıt olduğu kasvetli bir dünyada yaşlı bir adam bir pil fabrikasına gizlice girer ve ölümcül bir güvenlik droidiyle karşı karşıya kalır.',
      ),
      zh('在一个能源匮乏的荒凉世界里,一位老人潜入电池工厂,却发现自己要面对一台致命的安保机器人。'),
    ],
    year: 2022,
    runtimeMinutes: 4,
    director: 'Hjalti Hjálmarsson',
    genres: ['animation', 'science-fiction'],
    notes:
      'CC BY 4.0, stated on the film\'s end card ("Licensed as Creative Commons Attribution 4.0 © Blender Foundation | studio.blender.org/charge"). File: Wikimedia\'s 1080p transcode of the Commons copy. Subtitles (captions of its sounds) from Commons TimedText (CC BY-SA 4.0).',
    download: commons1080p('7/7a', 'Charge_-_Blender_Open_Movie-full_movie.webm'),
    backdrop: { at: 26 },
    poster: { at: 120, centerX: 0.47 },
    trailer: { at: 85, seconds: 15 },
    subtitles: commonsTracks(
      'Charge_-_Blender_Open_Movie-full_movie.webm',
      'az bg de el en es fi fr hi hu id is it ja nl pl ro ru sk sr ta te tr uk ur',
    ),
    spokenAudioLanguages: ['zxx'],
  }),
  blender({
    slug: 'wing-it',
    // Its title logo: Blender Studio's own (https://studio.blender.org/files/public/logo/97/cd/97cd0265392e567290abd8fa2aa6b82c.png, published on https://studio.blender.org/projects/wing-it/), stored as published. A trademark, outside the film's license.
    logoInk: 'light',
    titleLogos: titleLogo('wing-it.png', 'WING IT! a Pet Project', 'Wing It!', 'official'),
    title: 'Wing It!',
    synopsis: [
      en(
        'An uptight engineer gets an unwelcome visit from an enthusiastic wannabe pilot, and both are launched on a flight neither of them is ready for.',
      ),
      es(
        'Un ingeniero muy estricto recibe la visita inoportuna de un entusiasta aspirante a piloto, y ambos acaban lanzados en un vuelo para el que ninguno está preparado.',
      ),
      ar(
        'يتلقى مهندس صارم زيارة غير مرحّب بها من طيار طموح متحمّس، فينطلق الاثنان في رحلة جوية لا يكون أي منهما مستعدًا لها.',
      ),
      bn(
        'কড়া মেজাজের এক প্রকৌশলীর কাছে অনাকাঙ্ক্ষিতভাবে হাজির হয় উৎসাহী এক পাইলট-হতে-চাওয়া মানুষ, আর দুজনেই এমন এক উড়ানে ছিটকে পড়ে, যার জন্য কেউই প্রস্তুত নয়।',
      ),
      ca(
        "Un enginyer molt estricte rep la visita inoportuna d'un entusiasta aspirant a pilot, i tots dos acaben llançats en un vol per al qual cap dels dos no està preparat.",
      ),
      de(
        'Ein verbissener Ingenieur bekommt unerwünschten Besuch von einem begeisterten Möchtegern-Piloten, und beide starten zu einem Flug, auf den keiner von ihnen vorbereitet ist.',
      ),
      fr(
        "Un ingénieur très strict reçoit la visite importune d'un apprenti pilote plein d'enthousiasme, et les deux se retrouvent lancés dans un vol auquel ni l'un ni l'autre n'est préparé.",
      ),
      hi(
        'एक सख़्त मिज़ाज इंजीनियर के यहाँ एक उत्साही, पायलट बनने के ख़्वाहिशमंद शख़्स का बिन बुलाया आगमन होता है, और दोनों एक ऐसी उड़ान पर निकल पड़ते हैं जिसके लिए कोई भी तैयार नहीं है।',
      ),
      id(
        'Seorang insinyur yang kaku kedatangan tamu tak diundang, seorang calon pilot yang penuh semangat, dan keduanya terlempar ke dalam penerbangan yang tak siap dihadapi keduanya.',
      ),
      it(
        'Un ingegnere pignolo riceve la visita sgradita di un entusiasta aspirante pilota, e i due si ritrovano lanciati in un volo per cui nessuno dei due è pronto.',
      ),
      ja(
        '神経質なまでに几帳面なエンジニアのもとに、パイロットを夢見る熱心な男が突然やって来る。二人は、どちらも心の準備ができていない空の旅へと飛び立つことになる。',
      ),
      pt(
        'Um engenheiro rígido recebe a visita inconveniente de um entusiasmado aspirante a piloto, e os dois acabam lançados em um voo para o qual nenhum deles está preparado.',
      ),
      ru(
        'К педантичному инженеру без приглашения заявляется восторженный начинающий пилот, и оба оказываются в полёте, к которому ни один из них не готов.',
      ),
      tr(
        'Aşırı titiz bir mühendis, hevesli bir pilot adayının istenmeyen ziyaretine uğrar ve ikisi de hazır olmadıkları bir uçuşa fırlatılır.',
      ),
      zh(
        '一位循规蹈矩、过分拘谨的工程师,迎来了一位满腔热情、梦想当飞行员的不速之客,两人随即被卷入一场谁都没有准备好的飞行。',
      ),
    ],
    year: 2023,
    runtimeMinutes: 4,
    director: 'Rik Schutte',
    genres: ['animation', 'comedy'],
    notes:
      "CC BY 4.0, https://studio.blender.org/projects/wing-it/pages/licensing/. No subtitles published in a licensed source. File: Wikimedia's 1080p transcode of the Commons copy.",
    download: commons1080p('3/38', 'WING_IT%21_-_Blender_Open_Movie-full_movie.webm'),
    backdrop: { at: 90 },
    poster: { at: 80, centerX: 0.45 },
    trailer: { at: 88, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  }),
  {
    slug: 'calafou',
    // Its title logo: the film's own title card (0:15.5 of the archive.org file), cut out by Mention to a transparent white ink (CC BY 3.0, as the film). No other official logo is published.
    logoInk: 'light',
    titleLogos: titleLogo(
      'calafou.png',
      'calafou techno·industrial eco·village',
      'CALAFOU – Techno Industrial Eco-Village',
      'adapted',
    ),
    kind: 'short',
    title: 'CALAFOU – Techno Industrial Eco-Village',
    synopsis: [
      en(
        'A look at Calafou, the Cooperativa Integral Catalana’s post-capitalist eco-industrial colony: an old factory village with more than 30 homes and space for production, where its members build economic and technological alternatives in cooperative, peaceful and sustainable ways. In Spanish.',
      ),
      es(
        'Un retrato de Calafou, la colonia ecoindustrial poscapitalista de la Cooperativa Integral Catalana: un antiguo pueblo fabril con más de 30 viviendas y espacio productivo donde sus integrantes construyen alternativas económicas y tecnológicas en formas cooperativas, pacíficas y sostenibles.',
      ),
      ar(
        'نظرة على Calafou، المستعمرة الإيكولوجية الصناعية ما بعد الرأسمالية التابعة لـ Cooperativa Integral Catalana: قرية مصانع قديمة تضم أكثر من 30 منزلًا ومساحة للإنتاج، يبني فيها أعضاؤها بدائل اقتصادية وتكنولوجية بطرق تعاونية وسلمية ومستدامة. بالإسبانية.',
      ),
      bn(
        'Calafou-র একটি পর্যবেক্ষণ — Cooperativa Integral Catalana-র পুঁজিবাদোত্তর পরিবেশবান্ধব শিল্প-উপনিবেশ: 30টির বেশি বাসস্থান ও উৎপাদনের জায়গাসহ একটি পুরোনো কারখানা-গ্রাম, যেখানে এর সদস্যরা সমবায়ী, শান্তিপূর্ণ ও টেকসই উপায়ে অর্থনৈতিক ও প্রযুক্তিগত বিকল্প গড়ে তোলেন। স্প্যানিশ ভাষায়।',
      ),
      ca(
        'Una mirada a Calafou, la colònia ecoindustrial postcapitalista de la Cooperativa Integral Catalana: un antic poble fabril amb més de 30 habitatges i espai productiu on els seus membres construeixen alternatives econòmiques i tecnològiques de manera cooperativa, pacífica i sostenible. En castellà.',
      ),
      de(
        'Ein Blick auf Calafou, die postkapitalistische öko-industrielle Kolonie der Cooperativa Integral Catalana: ein altes Fabrikdorf mit mehr als 30 Wohnungen und Raum für Produktion, in dem seine Mitglieder auf kooperative, friedliche und nachhaltige Weise wirtschaftliche und technologische Alternativen aufbauen. Auf Spanisch.',
      ),
      fr(
        'Un regard sur Calafou, la colonie écoindustrielle postcapitaliste de la Cooperativa Integral Catalana : un ancien village industriel de plus de 30 logements, avec des espaces de production, où ses membres construisent des alternatives économiques et technologiques de manière coopérative, pacifique et durable. En espagnol.',
      ),
      hi(
        'Calafou पर एक नज़र, जो Cooperativa Integral Catalana की पूँजीवाद-पश्चात इको-औद्योगिक बस्ती है: 30 से अधिक घरों और उत्पादन के लिए जगह वाला एक पुराना कारखाना-गाँव, जहाँ इसके सदस्य सहकारी, शांतिपूर्ण और टिकाऊ तरीक़ों से आर्थिक और तकनीकी विकल्प गढ़ते हैं। स्पेनिश भाषा में।',
      ),
      id(
        'Sekilas tentang Calafou, koloni ekoindustri pascakapitalis milik Cooperativa Integral Catalana: bekas desa pabrik dengan lebih dari 30 rumah dan ruang produksi, tempat para anggotanya membangun alternatif ekonomi dan teknologi dengan cara yang kooperatif, damai, dan berkelanjutan. Dalam bahasa Spanyol.',
      ),
      it(
        'Uno sguardo su Calafou, la colonia ecoindustriale postcapitalista della Cooperativa Integral Catalana: un antico villaggio industriale con più di 30 abitazioni e spazi per la produzione, dove i suoi membri costruiscono alternative economiche e tecnologiche in modo cooperativo, pacifico e sostenibile. In spagnolo.',
      ),
      ja(
        'カタルーニャの Cooperativa Integral Catalana がつくったポスト資本主義のエコ産業コロニー、Calafou を紹介する。30戸以上の住居と生産スペースを備えた旧工場の村で、メンバーたちが協同的で平和的、持続可能な方法で経済的・技術的なオルタナティブを築いている。スペイン語。',
      ),
      pt(
        'Um olhar sobre Calafou, a colônia ecoindustrial pós-capitalista da Cooperativa Integral Catalana: uma antiga vila fabril com mais de 30 moradias e espaço para produção, onde seus membros constroem alternativas econômicas e tecnológicas de forma cooperativa, pacífica e sustentável. Em espanhol.',
      ),
      ru(
        'Взгляд на Калафу — посткапиталистическую эко-индустриальную колонию Cooperativa Integral Catalana: бывший фабричный посёлок с более чем 30 жилищами и пространством для производства, где его участники кооперативными, мирными и устойчивыми способами создают экономические и технологические альтернативы. На испанском языке.',
      ),
      tr(
        "Cooperativa Integral Catalana'nın kapitalizm sonrası eko-endüstriyel kolonisi Calafou'ya bir bakış: 30'dan fazla konutu ve üretim alanı olan eski bir fabrika köyü; üyeleri burada kooperatif, barışçıl ve sürdürülebilir yollarla ekonomik ve teknolojik alternatifler inşa ediyor. İspanyolca.",
      ),
      zh(
        '走进 Cooperativa Integral Catalana 的后资本主义生态工业聚居地 Calafou:这是一座旧工厂村落,拥有30多套住房和生产空间,成员们在这里以合作、和平和可持续的方式构建经济与技术上的替代方案。西班牙语。',
      ),
    ],
    year: 2011,
    runtimeMinutes: 5,
    director: 'Sheryle Carlson',
    genres: ['documentary'],
    licenseId: 'CC-BY-3.0',
    attribution:
      'CALAFOU – Techno Industrial Eco-Village, de la Cooperativa Integral Catalana. Licencia CC BY 3.0. Recodificado para streaming por Mention. Logotipo recortado por Mention del rótulo de título de la película.',
    rights: {
      sourceUrl: 'https://archive.org/details/CALAFOU-TechnoIndustrialECO-Village_Castellano_',
      licensor: 'Cooperativa Integral Catalana',
      notes:
        'CC BY 3.0, the Internet Archive item\'s licenseurl (http://creativecommons.org/licenses/by/3.0/), uploaded by comunicacio@cooperativaintegral.cat. Shot and edited by Sheryle Carlson, "music copyleft" (end card). Spoken in Spanish; no licensed subtitles found.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://archive.org/download/CALAFOU-TechnoIndustrialECO-Village_Castellano_/technoindustrialecovillagecalafouespanol.mp4',
      mime: 'video/mp4',
    },
    backdrop: { at: 6 },
    poster: { at: 92, centerX: 0.25 },
    trailer: { at: 72, seconds: 15 },
    spokenAudioLanguages: ['es'],
  },
  {
    slug: 'dreceres',
    // Its title logo is a light ink (under 3:1 on the light page): a dark ground there.
    logoInk: 'light',
    kind: 'movie',
    title: 'Dreceres – La Revolució Integral',
    synopsis: [
      en(
        'In a system in crisis, some people trace new paths. This documentary enters the lives of those who have decided to disconnect from capitalism and choose other ways of relating, living, consuming and using their time, told from within the Cooperativa Integral Catalana, a decentralised network of projects covering housing, work, food, health, education and energy.',
      ),
      es(
        'En un sistema en crisis, hay personas que trazan caminos nuevos. Este documental se adentra en las vidas de quienes han decidido desconectarse del capitalismo y elegir otras formas de relacionarse, vivir, consumir y usar su tiempo, contadas desde la Cooperativa Integral Catalana, una red descentralizada de proyectos de vivienda, trabajo, alimentación, salud, educación y energía.',
      ),
      ar(
        'في نظام يمرّ بأزمة، يشقّ بعض الناس دروبًا جديدة. يدخل هذا الوثائقي حياة أولئك الذين قرروا الانفصال عن الرأسمالية واختيار طرق أخرى للتواصل والعيش والاستهلاك واستثمار وقتهم، ويرويها من داخل Cooperativa Integral Catalana، وهي شبكة لامركزية من المشاريع تشمل السكن والعمل والغذاء والصحة والتعليم والطاقة.',
      ),
      bn(
        'সংকটে থাকা এক ব্যবস্থায় কিছু মানুষ নতুন পথ কেটে চলেন। এই প্রামাণ্যচিত্র সেইসব মানুষের জীবনে প্রবেশ করে, যাঁরা পুঁজিবাদ থেকে বিচ্ছিন্ন হয়ে সম্পর্ক গড়ার, বাঁচার, ভোগ করার ও সময় কাটানোর ভিন্ন পথ বেছে নিয়েছেন; কাহিনিটি বলা হয়েছে Cooperativa Integral Catalana-র ভেতর থেকে, যা আবাসন, কাজ, খাদ্য, স্বাস্থ্য, শিক্ষা ও জ্বালানি জুড়ে ছড়িয়ে থাকা প্রকল্পগুলোর একটি বিকেন্দ্রীভূত নেটওয়ার্ক।',
      ),
      ca(
        "En un sistema en crisi, hi ha persones que tracen camins nous. Aquest documental s'endinsa en la vida de qui ha decidit desconnectar-se del capitalisme i triar altres maneres de relacionar-se, viure, consumir i fer servir el seu temps, explicades des de la Cooperativa Integral Catalana, una xarxa descentralitzada de projectes d'habitatge, treball, alimentació, salut, educació i energia.",
      ),
      de(
        'In einem System in der Krise bahnen sich manche Menschen neue Wege. Diese Dokumentation taucht in das Leben derer ein, die sich vom Kapitalismus abgekoppelt haben und andere Formen gewählt haben, miteinander umzugehen, zu leben, zu konsumieren und ihre Zeit zu nutzen – erzählt aus dem Inneren der Cooperativa Integral Catalana, eines dezentralen Netzwerks von Projekten rund um Wohnen, Arbeit, Ernährung, Gesundheit, Bildung und Energie.',
      ),
      fr(
        "Dans un système en crise, certaines personnes tracent de nouveaux chemins. Ce documentaire plonge dans la vie de celles et ceux qui ont décidé de se déconnecter du capitalisme et de choisir d'autres façons de se relier aux autres, de vivre, de consommer et d'utiliser leur temps, raconté depuis l'intérieur de la Cooperativa Integral Catalana, un réseau décentralisé de projets de logement, de travail, d'alimentation, de santé, d'éducation et d'énergie.",
      ),
      hi(
        'संकट से गुज़रती व्यवस्था में कुछ लोग नए रास्ते बना रहे हैं। यह वृत्तचित्र उन लोगों की ज़िंदगियों में उतरता है जिन्होंने पूँजीवाद से नाता तोड़ने और रिश्ते निभाने, जीने, उपभोग करने और अपना समय बिताने के दूसरे तरीक़े चुनने का फ़ैसला किया है। यह कहानी Cooperativa Integral Catalana के भीतर से कही गई है, जो आवास, काम, भोजन, स्वास्थ्य, शिक्षा और ऊर्जा से जुड़ी परियोजनाओं का एक विकेंद्रीकृत नेटवर्क है।',
      ),
      id(
        'Dalam sistem yang sedang krisis, sebagian orang membuka jalan baru. Dokumenter ini menyelami kehidupan mereka yang memutuskan melepaskan diri dari kapitalisme dan memilih cara lain dalam menjalin hubungan, hidup, berkonsumsi, dan memanfaatkan waktu, dituturkan dari dalam Cooperativa Integral Catalana, jaringan proyek terdesentralisasi yang mencakup perumahan, pekerjaan, pangan, kesehatan, pendidikan, dan energi.',
      ),
      it(
        "In un sistema in crisi, c'è chi traccia nuove strade. Questo documentario entra nella vita di chi ha deciso di staccarsi dal capitalismo e di scegliere altri modi di relazionarsi, vivere, consumare e usare il proprio tempo, raccontati dall'interno della Cooperativa Integral Catalana, una rete decentralizzata di progetti che riguardano abitazione, lavoro, alimentazione, salute, istruzione ed energia.",
      ),
      ja(
        '危機に瀕したシステムの中で、新しい道を切り開く人々がいる。このドキュメンタリーは、資本主義から離脱し、人との関わり方、暮らし方、消費の仕方、時間の使い方に別の選択をした人々の生活に分け入っていく。語りは、住まい、仕事、食、健康、教育、エネルギーに及ぶ分散型のプロジェクト・ネットワーク、Cooperativa Integral Catalana の内側から。',
      ),
      pt(
        'Em um sistema em crise, algumas pessoas traçam novos caminhos. Este documentário entra na vida de quem decidiu se desconectar do capitalismo e escolher outras formas de se relacionar, viver, consumir e usar o próprio tempo, contadas de dentro da Cooperativa Integral Catalana, uma rede descentralizada de projetos de moradia, trabalho, alimentação, saúde, educação e energia.',
      ),
      ru(
        'В системе, переживающей кризис, одни люди прокладывают новые пути. Этот документальный фильм погружает в жизнь тех, кто решил отключиться от капитализма и выбрать другие способы общаться, жить, потреблять и распоряжаться своим временем; история рассказана изнутри Cooperativa Integral Catalana — децентрализованной сети проектов в сфере жилья, труда, питания, здравоохранения, образования и энергетики.',
      ),
      tr(
        "Krizdeki bir sistemin içinde bazı insanlar yeni yollar açıyor. Bu belgesel, kapitalizmle bağını koparmaya ve ilişki kurmanın, yaşamanın, tüketmenin ve zamanını kullanmanın başka yollarını seçmeye karar verenlerin hayatlarına giriyor; hikâyeyi barınma, iş, gıda, sağlık, eğitim ve enerji alanlarını kapsayan merkezsiz bir proje ağı olan Cooperativa Integral Catalana'nın içinden anlatıyor.",
      ),
      zh(
        '在一个陷入危机的体系中,有些人开辟出新的道路。这部纪录片走进那些决定与资本主义脱钩、选择以另一种方式相处、生活、消费并安排时间的人们的生活,讲述视角来自 Cooperativa Integral Catalana 内部,这是一个涵盖住房、工作、食物、健康、教育和能源的去中心化项目网络。',
      ),
    ],
    year: 2014,
    runtimeMinutes: 79,
    director: 'Gloria Matamala & Irene C. Matamala',
    genres: ['documentary'],
    licenseId: 'CC-BY-NC-ND-3.0',
    nonMonetizedLock: true,
    attribution:
      'Dreceres – La Revolució Integral, de Gloria Matamala e Irene C. Matamala. Licencia CC BY-NC-ND 3.0',
    rights: {
      sourceUrl: 'https://archive.org/details/Dreceres',
      licensor: 'Gloria Matamala & Irene C. Matamala',
      notes:
        "CC BY-NC-ND 3.0, the Internet Archive item's licenseurl (http://creativecommons.org/licenses/by-nc-nd/3.0/); publication cleared by Oxy's legal team. NoDerivatives: the whole film, at its own resolution, with no cuts, preview clip, adapted logo or subtitles of Mention's; the item publishes no subtitle files. NonCommercial: never monetized. File: the item's original Dreceres.m4v (H.264, 720x576 stored at SAR 64:45, DAR 16:9, 4747 s), converted whole to square pixels (1024x576) for streaming. Poster and backdrop are frames of the film with nothing added. The title logos (Catalan original DRECERES, Spanish ATAJOS, English SHORTCUTS) and the tree and bridge stills are the producers' official artwork, used as published: not re-encoded, cropped or enlarged.",
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://archive.org/download/Dreceres/Dreceres.m4v',
      mime: 'video/mp4',
    },
    backdrop: { at: 4082 },
    poster: { at: 4272 },
    // The opening credits over stills of the colony, then DRECERES / ATAJOS / SHORTCUTS on black; the
    // story's first shot fades in at 118.3 s.
    intro: { startSec: 0, endSec: 118.3 },
    titleLogos: [
      {
        language: 'ca',
        fileId: '01a26f3b-537b-70b0-bd6f-8e2f27b442b2',
        title: 'Dreceres',
        alt: 'Dreceres',
        source: 'official',
        original: true,
      },
      {
        language: 'es',
        fileId: '01a26f3b-4ac7-724f-9709-49fa626b198d',
        title: 'Atajos',
        alt: 'Atajos',
        source: 'official',
      },
      {
        language: 'en',
        fileId: '01a26f3b-4eaa-75c1-ad7b-6cfe9568c06d',
        title: 'Shortcuts',
        alt: 'Shortcuts',
        source: 'official',
      },
    ],
    backdropPool: [
      // The producers' still of the tree (1672x941), as published: the backdrop (the page, its preview, the sitemap).
      { key: 'tree', fileId: '01a26f7e-826e-7d45-a84f-03324f6fa3a4' },
      // A frame of the film (1024x576).
      { key: 'frame', fileId: '01a26f35-74c6-7052-b85d-36e36ece8475' },
      // The producers' still of the bridge (640x360): small cards only.
      { key: 'bridge', fileId: '01a26f3b-5f0f-72fc-8c22-46ab1aea0595' },
    ],
    spokenAudioLanguages: ['ca', 'es'],
  },
  {
    slug: 'the-color-of-space',
    // Its title logo: the title of NASA+'s key art for the film (https://plus.nasa.gov/wp-content/uploads/2024/01/TCOS.jpg, on its NASA+ page), cut out by Mention to a transparent ink of its own yellow (public domain, as the film).
    logoInk: 'light',
    titleLogos: titleLogo(
      'the-color-of-space.png',
      'THE COLOR OF SPACE',
      'The Color of Space',
      'adapted',
    ),
    kind: 'movie',
    title: 'The Color of Space',
    synopsis: [
      en(
        'Seven current and former NASA astronauts, among them Victor Glover, Stephanie Wilson, Jeanette Epps, Leland Melvin, Bernard Harris, Robert Curbeam and Bobby Satcher, tell their own stories of being selected, training for space and what drove them, in a conversation hosted by Johnson Space Center director Vanessa Wyche.',
      ),
      es(
        'Siete astronautas de la NASA, en activo y retirados, entre ellos Victor Glover, Stephanie Wilson, Jeanette Epps, Leland Melvin, Bernard Harris, Robert Curbeam y Bobby Satcher, cuentan cómo fueron seleccionados, cómo se entrenaron para ir al espacio y qué los movió, en una conversación presentada por Vanessa Wyche, directora del Centro Espacial Johnson.',
      ),
      ar(
        'سبعة من رواد فضاء ناسا الحاليين والسابقين، من بينهم فيكتور غلوفر وستيفاني ويلسون وجينيت إبس وليلاند ملفين وبرنارد هاريس وروبرت كوربيم وبوبي ساتشر، يروون قصصهم بأنفسهم عن اختيارهم وتدريبهم للسفر إلى الفضاء وما الذي دفعهم، في حوار تديره فانيسا وايش، مديرة مركز جونسون للفضاء.',
      ),
      bn(
        'নাসার সাতজন বর্তমান ও সাবেক নভোচারী — ভিক্টর গ্লোভার, স্টেফানি উইলসন, জিনেট এপস, লেল্যান্ড মেলভিন, বার্নার্ড হ্যারিস, রবার্ট কার্বিম ও ববি স্যাচার-সহ — জনসন স্পেস সেন্টারের পরিচালক ভেনেসা ওয়াইচ-এর সঞ্চালনায় এক আলাপচারিতায় নিজেদের মুখে বলেন কীভাবে তাঁরা নির্বাচিত হয়েছিলেন, কীভাবে মহাকাশের জন্য প্রশিক্ষণ নিয়েছিলেন এবং কী তাঁদের অনুপ্রাণিত করেছিল।',
      ),
      ca(
        "Set astronautes de la NASA, en actiu i retirats, entre ells Victor Glover, Stephanie Wilson, Jeanette Epps, Leland Melvin, Bernard Harris, Robert Curbeam i Bobby Satcher, expliquen les seves pròpies històries: com van ser seleccionats, com es van entrenar per anar a l'espai i què els va moure, en una conversa presentada per Vanessa Wyche, directora del Centre Espacial Johnson.",
      ),
      de(
        'Sieben aktuelle und ehemalige NASA-Astronauten, darunter Victor Glover, Stephanie Wilson, Jeanette Epps, Leland Melvin, Bernard Harris, Robert Curbeam und Bobby Satcher, erzählen in einem Gespräch, das von Vanessa Wyche, der Direktorin des Johnson Space Center, moderiert wird, ihre eigenen Geschichten: wie sie ausgewählt wurden, wie sie sich auf den Weltraum vorbereitet haben und was sie angetrieben hat.',
      ),
      fr(
        "Sept astronautes de la NASA, en activité et à la retraite, parmi lesquels Victor Glover, Stephanie Wilson, Jeanette Epps, Leland Melvin, Bernard Harris, Robert Curbeam et Bobby Satcher, racontent leur propre parcours : comment ils ont été sélectionnés, comment ils se sont entraînés pour l'espace et ce qui les a animés, lors d'une conversation animée par Vanessa Wyche, directrice du Johnson Space Center.",
      ),
      hi(
        'नासा के सात मौजूदा और पूर्व अंतरिक्ष यात्री, जिनमें विक्टर ग्लोवर, स्टेफ़नी विल्सन, जेनेट एप्स, लेलैंड मेल्विन, बर्नार्ड हैरिस, रॉबर्ट कर्बीम और बॉबी सैचर शामिल हैं, जॉनसन स्पेस सेंटर की निदेशक वैनेसा वाइच की मेज़बानी में हुई बातचीत में चयन, अंतरिक्ष के लिए प्रशिक्षण और अपनी प्रेरणा की कहानियाँ ख़ुद सुनाते हैं।',
      ),
      id(
        'Tujuh astronaut NASA, aktif maupun purnatugas, di antaranya Victor Glover, Stephanie Wilson, Jeanette Epps, Leland Melvin, Bernard Harris, Robert Curbeam, dan Bobby Satcher, menuturkan sendiri kisah mereka tentang proses seleksi, pelatihan menuju antariksa, dan hal yang mendorong mereka, dalam percakapan yang dipandu direktur Johnson Space Center, Vanessa Wyche.',
      ),
      it(
        'Sette astronauti della NASA, in servizio e in pensione, tra cui Victor Glover, Stephanie Wilson, Jeanette Epps, Leland Melvin, Bernard Harris, Robert Curbeam e Bobby Satcher, raccontano in prima persona come sono stati selezionati, come si sono addestrati per andare nello spazio e che cosa li ha spinti, in una conversazione condotta da Vanessa Wyche, direttrice del Johnson Space Center.',
      ),
      ja(
        'NASAの現役および元宇宙飛行士7人(ヴィクター・グローヴァー、ステファニー・ウィルソン、ジャネット・エップス、リーランド・メルヴィン、バーナード・ハリス、ロバート・カービーム、ボビー・サッチャーら)が、宇宙飛行士に選ばれたいきさつ、宇宙に向けた訓練、そして自らを突き動かしたものを、それぞれの言葉で語る。進行役はジョンソン宇宙センター所長のヴァネッサ・ワイチ。',
      ),
      pt(
        'Sete astronautas da NASA, atuais e aposentados, entre eles Victor Glover, Stephanie Wilson, Jeanette Epps, Leland Melvin, Bernard Harris, Robert Curbeam e Bobby Satcher, contam suas próprias histórias de como foram selecionados, como se prepararam para ir ao espaço e o que os motivou, em uma conversa apresentada por Vanessa Wyche, diretora do Johnson Space Center.',
      ),
      ru(
        'Семь нынешних и бывших астронавтов НАСА, среди них Виктор Гловер, Стефани Уилсон, Жанетт Эппс, Леланд Мелвин, Бернард Харрис, Роберт Кербим и Бобби Сатчер, рассказывают собственные истории: как их отбирали, как они готовились к полёту в космос и что ими двигало. Беседу ведёт Ванесса Уайш, директор Космического центра имени Джонсона.',
      ),
      tr(
        "Aralarında Victor Glover, Stephanie Wilson, Jeanette Epps, Leland Melvin, Bernard Harris, Robert Curbeam ve Bobby Satcher'ın da bulunduğu yedi görevdeki ve emekli NASA astronotu; Johnson Uzay Merkezi direktörü Vanessa Wyche'nin sunduğu bir sohbette seçilme süreçlerini, uzay için aldıkları eğitimi ve onları harekete geçiren şeyi kendi ağızlarından anlatıyor.",
      ),
      zh(
        '七位现役和已退役的NASA宇航员,其中包括维克多·格洛弗、斯蒂芬妮·威尔逊、珍妮特·埃普斯、利兰·梅尔文、伯纳德·哈里斯、罗伯特·柯比姆和鲍比·萨彻,在约翰逊航天中心主任瓦妮莎·怀什主持的一场对话中,亲口讲述自己如何入选、如何接受太空训练,以及是什么驱使着他们。',
      ),
    ],
    year: 2022,
    runtimeMinutes: 50,
    director: 'NASA',
    genres: ['documentary'],
    licenseId: 'PDM',
    ageRating: '0',
    nonMonetizedLock: true,
    attribution: `The Color of Space (2022), a NASA documentary. Public domain (U.S. government work). ${RE_ENCODED} Title logo cut out by Mention from NASA+'s key art.`,
    rights: {
      sourceUrl:
        'https://commons.wikimedia.org/wiki/File:The_Color_of_Space_-_A_NASA_Documentary_Showcasing_the_Stories_of_Black_Astronauts.webm',
      licensor: 'NASA',
      notes:
        'Public domain: {{PD-USGov-NASA}} with a license review on the Wikimedia Commons file page; source https://plus.nasa.gov/video/the-color-of-space-a-nasa-documentary-showcasing-the-stories-of-black-astronauts/. File: the Commons original (1920x1080 VP9). English captions: the SRT NASA publishes on images.nasa.gov. All ages: content-based (interviews; Oxy editorial). The NASA insignia is not used in the artwork as a mark. Released 2022 (https://www.nasa.gov/humans-in-space/nasas-the-color-of-space-documentary-celebrates-black-space-explorers/). Never monetized, as legal decided.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/e/e8/The_Color_of_Space_-_A_NASA_Documentary_Showcasing_the_Stories_of_Black_Astronauts.webm',
      mime: 'video/webm',
    },
    subtitles: [
      {
        language: 'en',
        label: 'English',
        source: 'url',
        url: 'https://images-assets.nasa.gov/video/NHQ_2022_0619_The%20Color%20of%20Space%20%20Stories%20of%20Inspiration%20from%20Black%20NASA%20Astronauts/NHQ_2022_0619_The%20Color%20of%20Space%20%20Stories%20of%20Inspiration%20from%20Black%20NASA%20Astronauts.srt',
        credit: 'NASA, public domain',
        creditUrl: 'https://images.nasa.gov/',
        license: {
          name: 'Public domain (NASA)',
          url: 'https://www.nasa.gov/nasa-brand-center/images-and-media/',
        },
      },
      ...translatedTracks('es ca fr de it pt ar hi zh-Hans ja ko ru', "NASA's English captions", {
        name: 'Public domain (NASA)',
        url: 'https://www.nasa.gov/nasa-brand-center/images-and-media/',
      }),
    ],
    backdrop: { at: 1030 },
    poster: { at: 1263 },
    trailer: { at: 1018, seconds: 15 },
    spokenAudioLanguages: ['en'],
  },
  {
    slug: 'sol-levante',
    // Its title logo is a light ink (under 3:1 on the light page): a dark ground there.
    logoInk: 'light',
    kind: 'short',
    title: 'Sol Levante',
    synopsis: [
      en(
        'A young warrior faces the elements in a painted world. Sol Levante is an experimental anime short by Netflix and Production I.G, the first made in 4K HDR with immersive sound, and released with its production materials as open content.',
      ),
      es(
        'Una joven guerrera se enfrenta a los elementos en un mundo pintado. Sol Levante es un corto de anime experimental de Netflix y Production I.G, el primero hecho en 4K HDR con sonido envolvente, publicado junto con sus materiales de producción como contenido abierto.',
      ),
      ar(
        'محاربة شابة تواجه عناصر الطبيعة في عالم مرسوم. Sol Levante فيلم أنمي تجريبي قصير من إنتاج نتفليكس وProduction I.G، وهو الأول المنجز بتقنية 4K HDR مع صوت محيطي، وقد أُطلق مع مواد إنتاجه كمحتوى مفتوح.',
      ),
      bn(
        'এক তরুণ যোদ্ধা তুলিতে আঁকা এক জগতে প্রকৃতির শক্তির মুখোমুখি হয়। Sol Levante নেটফ্লিক্স ও Production I.G-র একটি পরীক্ষামূলক অ্যানিমে শর্টফিল্ম, যা 4K HDR ও ইমারসিভ সাউন্ডে নির্মিত প্রথম কাজ, এবং এর প্রযোজনা-সামগ্রীসহ উন্মুক্ত কনটেন্ট হিসেবে প্রকাশ করা হয়েছে।',
      ),
      ca(
        "Una jove guerrera s'enfronta als elements en un món pintat. Sol Levante és un curt d'anime experimental de Netflix i Production I.G, el primer fet en 4K HDR amb so immersiu, i publicat amb els seus materials de producció com a contingut obert.",
      ),
      de(
        'Eine junge Kriegerin stellt sich in einer gemalten Welt den Elementen. Sol Levante ist ein experimenteller Anime-Kurzfilm von Netflix und Production I.G, der erste in 4K HDR mit Surround-Sound, veröffentlicht samt seinen Produktionsmaterialien als offener Inhalt.',
      ),
      fr(
        "Une jeune guerrière affronte les éléments dans un monde peint. Sol Levante est un court métrage d'animation japonaise expérimental de Netflix et Production I.G, le premier réalisé en 4K HDR avec un son immersif, publié avec ses matériaux de production en tant que contenu ouvert.",
      ),
      hi(
        'एक युवा योद्धा चित्रित दुनिया में प्रकृति के तत्वों का सामना करती है। Sol Levante नेटफ़्लिक्स और Production I.G की एक प्रयोगात्मक एनीमे लघु फ़िल्म है, जो 4K HDR और इमर्सिव साउंड में बनी पहली फ़िल्म है और जिसे इसकी निर्माण सामग्री के साथ खुली सामग्री के रूप में जारी किया गया है।',
      ),
      id(
        'Seorang pejuang muda menghadapi unsur-unsur alam di dunia yang dilukis. Sol Levante adalah film pendek anime eksperimental dari Netflix dan Production I.G, yang pertama dibuat dalam 4K HDR dengan suara imersif, dan dirilis bersama materi produksinya sebagai konten terbuka.',
      ),
      it(
        'Una giovane guerriera affronta gli elementi in un mondo dipinto. Sol Levante è un cortometraggio anime sperimentale di Netflix e Production I.G, il primo realizzato in 4K HDR con audio immersivo, e pubblicato insieme ai suoi materiali di produzione come contenuto aperto.',
      ),
      ja(
        '絵画のような世界で、若き女戦士が自然の力に立ち向かう。Sol Levante は、NetflixとProduction I.Gによる実験的なアニメ短編で、4K HDRとイマーシブサウンドで制作された初の作品。制作素材とともに、オープンコンテンツとして公開された。',
      ),
      pt(
        'Uma jovem guerreira enfrenta os elementos em um mundo pintado. Sol Levante é um curta de animê experimental da Netflix e da Production I.G, o primeiro feito em 4K HDR com som imersivo, e lançado com seus materiais de produção como conteúdo aberto.',
      ),
      ru(
        'Юная воительница противостоит стихиям в нарисованном мире. Sol Levante — экспериментальный аниме-короткометражный фильм от Netflix и Production I.G, первый, снятый в 4K HDR с объёмным звуком, и выпущенный вместе с производственными материалами как открытый контент.',
      ),
      tr(
        "Resim gibi bir dünyada genç bir kadın savaşçı doğanın güçleriyle yüzleşir. Sol Levante, Netflix ve Production I.G'nin deneysel bir anime kısa filmi; 4K HDR ve sürükleyici sesle yapılan ilk film olan yapım, üretim materyalleriyle birlikte açık içerik olarak yayımlandı.",
      ),
      zh(
        '在一个彩绘般的世界里,一名年轻的女战士直面自然元素的考验。Sol Levante 是Netflix与Production I.G合作的实验性动画短片,也是首部以4K HDR和沉浸式音效制作的作品,并连同制作素材一起作为开放内容发布。',
      ),
    ],
    year: 2020,
    runtimeMinutes: 4,
    director: 'Akira Saitoh',
    genres: ['animation'],
    licenseId: 'CC-BY-4.0',
    ageRating: '13',
    attribution: `Sol Levante (2020), directed by Akira Saitoh, animated by Production I.G, © Netflix. Licensed under CC BY 4.0. ${RE_ENCODED}`,
    rights: {
      sourceUrl: 'https://sites.google.com/netflix.com/opencontent',
      licensor: 'Netflix',
      notes:
        'CC BY 4.0: Netflix Open Content ("Our open source content is available under the Creative Commons Attribution 4.0 International Public License") and the license file beside the masters. File: the SDR UHD ProRes master (https://s3.amazonaws.com/download.opencontent.netflix.com/SolLevante/sdr/SolLevante_SDR_UHD_24fps.mov), which has no sound, with the stereo mix of the IMF master; re-encoded to H.264 3840x2160. Age 13+: rated PG-13 in Japan (TMDB, https://www.themoviedb.org/movie/688900).',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://s3.amazonaws.com/download.opencontent.netflix.com/SolLevante/sdr/SolLevante_SDR_UHD_24fps.mov',
      mime: 'video/quicktime',
      master: true,
      audioUrl:
        'https://s3.amazonaws.com/download.opencontent.netflix.com/SolLevante/imf/SolLevante_IMF_DolbyVision_PQP3D65_UHD_24fps/AUDIO_4467fc2f-2536-44ba-b1f9-010e0ae3f6b1.mxf',
    },
    backdrop: { at: 28 },
    poster: { at: 178 },
    trailer: { at: 74, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'lucent',
    // Its title logo: the LUCENT title of Farm Transparency Project's official artwork (https://www.farmtransparency.org/uploads/documentaries/lucent_wide.jpg, https://www.farmtransparency.org/documentaries/lucent), cut out by Mention to a transparent white ink (CC BY 4.0, as the film).
    logoInk: 'light',
    titleLogos: titleLogo('lucent.png', 'LUCENT', 'Lucent', 'adapted'),
    kind: 'movie',
    title: 'Lucent',
    synopsis: [
      en(
        'Using hidden and handheld cameras, Lucent documents what happens inside Australia’s pig farms and slaughterhouses. Contains graphic footage of cruelty to animals.',
      ),
      es(
        'Con cámaras ocultas y de mano, Lucent documenta lo que ocurre dentro de las granjas de cerdos y los mataderos de Australia. Contiene imágenes explícitas de crueldad contra animales.',
      ),
      ar(
        'بكاميرات خفية ومحمولة باليد، يوثّق Lucent ما يحدث داخل مزارع الخنازير والمسالخ في أستراليا. يحتوي على لقطات صريحة لقسوة ضد الحيوانات.',
      ),
      bn(
        'লুকানো ও হাতে ধরা ক্যামেরা ব্যবহার করে Lucent অস্ট্রেলিয়ার শূকরের খামার ও কসাইখানার ভেতরে কী ঘটে তা নথিবদ্ধ করে। এতে পশুর প্রতি নিষ্ঠুরতার বীভৎস দৃশ্য রয়েছে।',
      ),
      ca(
        "Amb càmeres amagades i de mà, Lucent documenta què passa dins de les granges de porcs i els escorxadors d'Austràlia. Conté imatges explícites de crueltat envers els animals.",
      ),
      de(
        'Mit versteckten Kameras und Handkameras dokumentiert Lucent, was in Australiens Schweinefarmen und Schlachthöfen geschieht. Enthält explizite Aufnahmen von Tierquälerei.',
      ),
      fr(
        "À l'aide de caméras cachées et de caméras à main, Lucent documente ce qui se passe dans les élevages de porcs et les abattoirs d'Australie. Contient des images explicites de cruauté envers les animaux.",
      ),
      hi(
        'छिपे हुए और हाथ में पकड़े जाने वाले कैमरों से Lucent ऑस्ट्रेलिया के सुअर फ़ार्मों और बूचड़खानों के भीतर होने वाली घटनाओं को दर्ज करता है। इसमें पशु क्रूरता के विचलित करने वाले दृश्य हैं।',
      ),
      id(
        'Dengan kamera tersembunyi dan kamera genggam, Lucent mendokumentasikan apa yang terjadi di dalam peternakan babi dan rumah potong hewan di Australia. Berisi cuplikan eksplisit kekejaman terhadap hewan.',
      ),
      it(
        "Con telecamere nascoste e portatili, Lucent documenta ciò che accade all'interno degli allevamenti di maiali e dei macelli australiani. Contiene immagini esplicite di crudeltà sugli animali.",
      ),
      ja(
        '隠しカメラと手持ちカメラを使い、Lucent はオーストラリアの養豚場と食肉処理場の内部で起きていることを記録する。動物への残酷な行為を生々しく映した映像を含みます。',
      ),
      pt(
        'Com câmeras escondidas e portáteis, Lucent documenta o que acontece dentro das granjas de porcos e dos matadouros da Austrália. Contém imagens explícitas de crueldade contra animais.',
      ),
      ru(
        'С помощью скрытых и ручных камер Lucent документирует, что происходит на австралийских свинофермах и скотобойнях. Содержит откровенные кадры жестокого обращения с животными.',
      ),
      tr(
        "Gizli ve el kameralarıyla Lucent, Avustralya'daki domuz çiftliklerinin ve mezbahaların içinde yaşananları belgeliyor. Hayvanlara yönelik zulme dair çarpıcı görüntüler içerir.",
      ),
      zh(
        'Lucent 借助隐藏摄像机和手持摄像机,记录了澳大利亚养猪场和屠宰场内部发生的一切。含有虐待动物的血腥画面。',
      ),
    ],
    year: 2014,
    runtimeMinutes: 107,
    director: 'Chris Delforce',
    genres: ['documentary'],
    licenseId: 'CC-BY-4.0',
    ageRating: '15',
    sensitiveContent: true,
    attribution: `Lucent (2014) by Farm Transparency Project, directed by Chris Delforce. Licensed under CC BY 4.0. ${RE_ENCODED} Title logo cut out by Mention from the film's official artwork.`,
    rights: {
      sourceUrl: 'https://www.farmtransparency.org/videos?id=7Teq4Icbec',
      licensor: 'Farm Transparency Project',
      notes:
        'CC BY 4.0, stated on the official page ("Please credit: Farm Transparency Project"). Its 1080p download needs a login, so the file is the 720p full copy https://archive.org/details/lucent-2014-full-documentary-720p (1280x720), which states no license of its own. No subtitles published. Age 15+ and graphic-content cover: Oxy editorial, content-based; the artwork and preview avoid graphic footage.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://archive.org/download/lucent-2014-full-documentary-720p/lucent_%282014%29_-_full_documentary%20%28720p%29.mp4',
      mime: 'video/mp4',
    },
    backdrop: { at: 128 },
    poster: { at: 4224, centerX: 0.3 },
    trailer: { at: 120, seconds: 12 },
    spokenAudioLanguages: ['en'],
  },
  {
    slug: 'agent-327',
    // Its title logo: Blender Studio's own (https://studio.blender.org/files/public/logo/dc/18/dc18d546a633047b3407cde0df70b0b1.png, published on https://studio.blender.org/projects/agent-327/), stored as published. A trademark, outside the film's license.
    logoInk: 'light',
    titleLogos: titleLogo(
      'agent-327.png',
      'AGENT 327',
      'Agent 327: Operation Barbershop',
      'official',
    ),
    kind: 'short',
    title: 'Agent 327: Operation Barbershop',
    synopsis: [
      en(
        'Agent 327, the Dutch secret agent of Martin Lodewijk’s comics, walks into a barbershop on an undercover mission and finds far more trouble than a haircut.',
      ),
      es(
        'El Agente 327, el agente secreto neerlandés de los cómics de Martin Lodewijk, entra en una barbería en misión encubierta y se encuentra con muchos más problemas que un corte de pelo.',
      ),
      ar(
        'العميل 327، الجاسوس الهولندي من قصص مارتن لوديفيك المصوّرة، يدخل صالون حلاقة في مهمة سرية فيجد متاعب أكثر بكثير من قصّة شعر.',
      ),
      bn(
        'এজেন্ট 327, মার্টিন লোডেভিকের কমিকসের ডাচ গুপ্তচর, গোপন মিশনে এক নাপিতের দোকানে ঢুকে চুল কাটার চেয়ে ঢের বড় ঝামেলায় জড়িয়ে পড়ে।',
      ),
      ca(
        "L'Agent 327, l'agent secret neerlandès dels còmics de Martin Lodewijk, entra en una barberia en una missió encoberta i s'hi troba molts més problemes que un tall de cabells.",
      ),
      de(
        'Agent 327, der niederländische Geheimagent aus Martin Lodewijks Comics, betritt in verdeckter Mission einen Barbershop und gerät in weit mehr Schwierigkeiten als nur einen Haarschnitt.',
      ),
      fr(
        "Agent 327, l'agent secret néerlandais des bandes dessinées de Martin Lodewijk, entre dans un salon de barbier en mission d'infiltration et y trouve bien plus d'ennuis qu'une simple coupe de cheveux.",
      ),
      hi(
        'एजेंट 327, मार्टिन लोडेविक की कॉमिक्स का डच गुप्त एजेंट, एक खुफ़िया मिशन पर नाई की दुकान में कदम रखता है और हेयरकट से कहीं बड़ी मुसीबत में फँस जाता है।',
      ),
      id(
        'Agen 327, agen rahasia Belanda dari komik karya Martin Lodewijk, memasuki sebuah barbershop dalam misi penyamaran dan mendapati masalah yang jauh lebih besar daripada sekadar potong rambut.',
      ),
      it(
        "L'Agente 327, l'agente segreto olandese dei fumetti di Martin Lodewijk, entra in una barberia per una missione sotto copertura e trova molti più guai di un semplice taglio di capelli.",
      ),
      ja(
        'マルティン・ロデウェイクの漫画に登場するオランダの秘密諜報員、エージェント327が、潜入任務で理髪店に足を踏み入れ、散髪どころではない大騒動に巻き込まれる。',
      ),
      pt(
        'O Agente 327, o agente secreto holandês dos quadrinhos de Martin Lodewijk, entra em uma barbearia em uma missão disfarçada e encontra muito mais problemas do que um corte de cabelo.',
      ),
      ru(
        'Агент 327, голландский секретный агент из комиксов Мартина Лодевейка, заходит в барбершоп с тайным заданием и сталкивается с куда большими неприятностями, чем стрижка.',
      ),
      tr(
        "Martin Lodewijk'in çizgi romanlarının Hollandalı gizli ajanı Ajan 327, gizli bir görev için bir berber dükkânına girer ve saç kesiminden çok daha fazla belayla karşılaşır.",
      ),
      zh(
        '马丁·洛德韦克漫画中的荷兰特工327号,为执行卧底任务走进一家理发店,结果遇上的麻烦远不止一次理发那么简单。',
      ),
    ],
    year: 2017,
    runtimeMinutes: 4,
    director: 'Hjalti Hjálmarsson & Colin Levy',
    genres: ['animation', 'comedy'],
    licenseId: 'CC-BY-ND-2.0',
    attribution:
      '(CC) Blender Foundation | studio.blender.org — Agent 327: Operation Barbershop (2017), directed by Hjalti Hjálmarsson and Colin Levy, based on the comics by Martin Lodewijk. Licensed under CC BY-ND 2.0. ' +
      BLENDER_LOGO_CREDIT,
    rights: {
      sourceUrl: 'https://studio.blender.org/projects/agent-327/',
      licensor: 'Blender Studio',
      notes:
        'CC BY-ND, https://studio.blender.org/projects/agent-327/pages/about/ (linking by-nd/2.0). NoDerivatives: the whole film with no preview clip, subtitles or logo of Mention’s (its title logo is Blender Studio’s own, unmodified); Blender publishes no subtitle files for it. File: Blender’s own 1920x804 on https://video.blender.org/w/264ff760-803e-430e-8d81-15648e904183. Poster and backdrop are frames with nothing added.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://video.blender.org/download/web-videos/264ff760-803e-430e-8d81-15648e904183-804.mp4',
      mime: 'video/mp4',
    },
    backdrop: { at: 13 },
    poster: { at: 78 },
    spokenAudioLanguages: ['en'],
  },
  {
    slug: 'cosmos-laundromat',
    // Its title logo: Blender Studio's own (https://studio.blender.org/files/public/logo/fe/b6/feb68ab2e1bc54649654b790347e4ec0.png, published on https://studio.blender.org/projects/cosmos-laundromat/), stored as published. A trademark, outside the film's license.
    logoInk: 'light',
    titleLogos: titleLogo(
      'cosmos-laundromat.png',
      'cosmos laundromat first cycle',
      'Cosmos Laundromat',
      'official',
    ),
    kind: 'short',
    title: 'Cosmos Laundromat',
    synopsis: [
      en(
        'On a desolate island, Franck, a depressed sheep, sees only one way out — until a salesman offers him all the lives he ever wanted. The film deals with suicide.',
      ),
      es(
        'En una isla desolada, Franck, una oveja deprimida, solo ve una salida, hasta que un vendedor le ofrece todas las vidas que siempre quiso. La película trata el suicidio.',
      ),
      ar(
        'على جزيرة مقفرة، لا يرى فرانك، الخروف المكتئب، سوى مخرج واحد، إلى أن يعرض عليه بائع كل الحيوات التي تمنّاها يومًا. يتناول الفيلم موضوع الانتحار.',
      ),
      bn(
        'এক নির্জন দ্বীপে বিষণ্ণ এক ভেড়া ফ্রাঙ্ক শুধু একটাই বেরোনোর পথ দেখতে পায়, যতক্ষণ না এক বিক্রেতা তাকে সেই সবকটি জীবন দেওয়ার প্রস্তাব দেয়, যা সে কখনো চেয়েছিল। ছবিটিতে আত্মহত্যার প্রসঙ্গ রয়েছে।',
      ),
      ca(
        'En una illa desolada, Franck, una ovella deprimida, només veu una sortida, fins que un venedor li ofereix totes les vides que sempre va voler. La pel·lícula tracta el suïcidi.',
      ),
      de(
        'Auf einer trostlosen Insel sieht Franck, ein depressives Schaf, nur einen einzigen Ausweg – bis ihm ein Verkäufer all die Leben anbietet, die er sich je gewünscht hat. Der Film behandelt das Thema Suizid.',
      ),
      fr(
        "Sur une île désolée, Franck, un mouton dépressif, ne voit qu'une seule issue, jusqu'à ce qu'un vendeur lui propose toutes les vies dont il a toujours rêvé. Le film aborde le suicide.",
      ),
      hi(
        'एक वीरान द्वीप पर अवसाद से घिरे भेड़ फ़्रैंक को बाहर निकलने का बस एक ही रास्ता दिखता है, तभी एक सेल्समैन उसे वे सारी ज़िंदगियाँ देने की पेशकश करता है जो उसने कभी चाही थीं। फ़िल्म में आत्महत्या का विषय है।',
      ),
      id(
        'Di sebuah pulau yang sunyi, Franck, seekor domba yang depresi, hanya melihat satu jalan keluar, sampai seorang penjual menawarinya semua kehidupan yang pernah ia dambakan. Film ini mengangkat tema bunuh diri.',
      ),
      it(
        "In un'isola desolata, Franck, una pecora depressa, vede una sola via d'uscita, finché un venditore non gli offre tutte le vite che ha sempre desiderato. Il film affronta il tema del suicidio.",
      ),
      ja(
        '荒涼とした島で、うつ状態の羊フランクには、たったひとつの出口しか見えていなかった。そこへ、彼がずっと望んできたあらゆる人生を差し出すセールスマンが現れる。この作品は自殺を扱っています。',
      ),
      pt(
        'Em uma ilha desolada, Franck, uma ovelha deprimida, vê apenas uma saída, até que um vendedor lhe oferece todas as vidas que ele sempre quis. O filme trata do suicídio.',
      ),
      ru(
        'На безлюдном острове Франк, подавленная овца, видит лишь один выход — пока торговец не предлагает ему все жизни, о которых он когда-либо мечтал. В фильме затрагивается тема самоубийства.',
      ),
      tr(
        'Kasvetli bir adada, depresyondaki koyun Franck tek bir çıkış yolu görür; ta ki bir satıcı ona hep istediği tüm hayatları sunana kadar. Film intiharı konu alır.',
      ),
      zh(
        '在一座荒凉的小岛上,抑郁的绵羊弗兰克只看得到一条出路,直到一位推销员向他提出可以给他一切他曾向往的人生。影片涉及自杀。',
      ),
    ],
    year: 2015,
    runtimeMinutes: 12,
    director: 'Mathieu Auvray',
    genres: ['animation', 'drama'],
    licenseId: 'CC-BY-3.0',
    ageRating: '13',
    attribution: `(CC) Blender Foundation | gooseberry.blender.org — Cosmos Laundromat: First Cycle (2015), directed by Mathieu Auvray. Licensed under CC BY 3.0. ${RE_ENCODED} ${BLENDER_LOGO_CREDIT}`,
    rights: {
      sourceUrl: 'https://gooseberry.blender.org/about/',
      licensor: 'Blender Studio',
      notes:
        'CC BY 3.0 per the official project page (the Commons file page tags it CC BY-SA 3.0); logos excluded. Age 13+: the project’s stated audience ("aged 13 and older"). File: the Commons original (2048x858). Subtitles from Commons TimedText (CC BY-SA 4.0). ' +
        BLENDER_EXCLUSIONS,
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/3/36/Cosmos_Laundromat_-_First_Cycle_-_Official_Blender_Foundation_release.webm',
      mime: 'video/webm',
    },
    backdrop: { at: 102 },
    poster: { at: 394, centerX: 0.45 },
    trailer: { at: 66, seconds: 15 },
    // Blender Foundation presents, a Blender Institute production, the Gooseberry open movie project, on
    // black; the story's first frame at 17.3 s. (Its title card at 52 s is over the story.)
    intro: { startSec: 0, endSec: 17.3 },
    subtitles: commonsTracks(
      'Cosmos_Laundromat_-_First_Cycle_-_Official_Blender_Foundation_release.webm',
      'apc cs da de en en-gb es fi fr he hu id it ja nb nl pl pt pt-br ru sk sr sv th tr zh-cn zh-hk zh-tw',
    ),
    spokenAudioLanguages: ['en'],
  },
  {
    slug: 'caminandes-llamigos',
    // Its title logo: Blender Studio's own (https://studio.blender.org/files/public/logo/af/05/af05345c14503c9a8606a7ef4d515be5.png, published on https://studio.blender.org/projects/caminandes-3/), stored as published. A trademark, outside the film's license.
    logoInk: 'light',
    titleLogos: titleLogo(
      'caminandes-llamigos.png',
      'Caminandes Llamigos',
      'Caminandes 3: Llamigos',
      'official',
    ),
    kind: 'short',
    title: 'Caminandes 3: Llamigos',
    synopsis: [
      en(
        'It is winter in Patagonia and food is scarce. Koro the llama and a pesky penguin fight over the last tasty berry.',
      ),
      es(
        'Es invierno en la Patagonia y escasea la comida. Koro la llama y un pingüino fastidioso se pelean por la última baya sabrosa.',
      ),
      ar(
        'إنه الشتاء في باتاغونيا والطعام شحيح. يتشاجر كورو اللاما وبطريق مزعج على آخر ثمرة توت لذيذة.',
      ),
      bn(
        'প্যাটাগোনিয়ায় শীতকাল, খাবারের টান। লামা কোরো আর এক জ্বালাতনকারী পেঙ্গুইন শেষ সুস্বাদু বেরিটির জন্য ঝগড়ায় জড়িয়ে পড়ে।',
      ),
      ca(
        "És hivern a la Patagònia i escasseja el menjar. Koro la llama i un pingüí empipador es barallen per l'última baia saborosa.",
      ),
      de(
        'In Patagonien ist Winter, und das Futter ist knapp. Das Lama Koro und ein lästiger Pinguin streiten sich um die letzte leckere Beere.',
      ),
      fr(
        "C'est l'hiver en Patagonie et la nourriture se fait rare. Koro le lama et un manchot agaçant se disputent la dernière baie savoureuse.",
      ),
      hi(
        'पैटागोनिया में सर्दी का मौसम है और खाने की कमी है। लामा कोरो और एक तंग करने वाला पेंगुइन आख़िरी स्वादिष्ट बेरी के लिए आपस में भिड़ जाते हैं।',
      ),
      id(
        'Musim dingin di Patagonia dan makanan sulit didapat. Koro si llama dan seekor penguin yang menyebalkan berebut buah beri lezat yang terakhir.',
      ),
      it(
        "È inverno in Patagonia e il cibo scarseggia. Koro il lama e un fastidioso pinguino si contendono l'ultima gustosa bacca.",
      ),
      ja(
        'パタゴニアは冬で、食べ物が乏しい。ラマのコロと、うるさいペンギンが、最後のおいしいベリーをめぐって争う。',
      ),
      pt(
        'É inverno na Patagônia e a comida é escassa. Koro, a lhama, e um pinguim chato disputam a última frutinha saborosa.',
      ),
      ru(
        'В Патагонии зима, и еды мало. Лама Коро и надоедливый пингвин сражаются за последнюю вкусную ягоду.',
      ),
      tr(
        "Patagonya'da kış; yiyecek kıt. Lama Koro ile sinir bozucu bir penguen, son lezzetli yemiş için kapışır.",
      ),
      zh('巴塔哥尼亚的冬天,食物稀少。羊驼科罗和一只讨人厌的企鹅,为了最后一颗美味的浆果争执不休。'),
    ],
    year: 2016,
    runtimeMinutes: 3,
    director: 'Pablo Vazquez',
    genres: ['animation', 'comedy'],
    licenseId: 'CC-BY-3.0',
    ageRating: '0',
    attribution: `(CC) Blender Foundation | caminandes.com — Caminandes 3: Llamigos (2016), directed by Pablo Vazquez. Licensed under CC BY 3.0. ${RE_ENCODED} ${BLENDER_LOGO_CREDIT}`,
    rights: {
      sourceUrl: 'https://video.blender.org/videos/watch/23f3ef79-15dc-44c5-aa45-cf92e78a4509',
      licensor: 'Blender Studio',
      notes:
        'CC BY: the licence field of Blender’s own video server ("Attribution") and of its YouTube upload (CC BY 3.0, as the Commons copy records). No dialogue. All ages: content-based. File: Blender’s 1080p download. ' +
        BLENDER_EXCLUSIONS,
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://video.blender.org/download/web-videos/23f3ef79-15dc-44c5-aa45-cf92e78a4509-1080.mp4',
      mime: 'video/mp4',
    },
    backdrop: { at: 81 },
    poster: { at: 105, centerX: 0.42 },
    trailer: { at: 33, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'pepper-and-carrot-ep6',
    // Its title logo: film's own title card at 95 s (fully faded in 93.5-97 s), dark brown lettering keyed from the pale green misty ground, cut out by Mention to a transparent ink of its own colour (CC BY-SA 4.0, as the film).
    logoInk: 'dark',
    titleLogos: titleLogo(
      'pepper-and-carrot-ep6.png',
      'Pepper & Carrot / Episode 6: The Potion Contest',
      'Pepper & Carrot – Episode 6: The Potion Contest',
      'adapted',
    ),
    kind: 'short',
    title: 'Pepper & Carrot – Episode 6: The Potion Contest',
    synopsis: [
      en(
        "Pepper goes to Komona island to take part in the Potion Contest. She has put a great deal of effort into preparing the best potion ever and is ready to meet the strongest rivals. What could go wrong? An animation by Morevna Project of David Revoy's webcomic, published under a free license.",
      ),
      es(
        'Pepper viaja a la isla de Komona para participar en el Concurso de Pociones. Se ha esforzado muchísimo en preparar la mejor poción de todos los tiempos y está lista para enfrentarse a los rivales más fuertes. ¿Qué podría salir mal? Una animación del webcómic de David Revoy, publicado con una licencia libre, a cargo de Morevna Project.',
      ),
      ar(
        'تتوجه بيبر إلى جزيرة كومونا للمشاركة في مسابقة الجرعات. بذلت جهدًا كبيرًا في تحضير أفضل جرعة على الإطلاق وهي مستعدة لمواجهة أقوى المنافسين. ما الذي قد يسوء؟ رسوم متحركة أنتجها Morevna Project عن القصة المصوّرة الإلكترونية لديفيد ريفوا، المنشورة برخصة حرة.',
      ),
      bn(
        'পেপার কোমোনা দ্বীপে যায় পোশন কনটেস্টে অংশ নিতে। সেরা পোশনটি তৈরি করতে সে প্রচণ্ড পরিশ্রম করেছে এবং সবচেয়ে শক্তিশালী প্রতিদ্বন্দ্বীদের মোকাবিলায় প্রস্তুত। কী-ই বা ভুল হতে পারে? ডেভিড রেভয়ের ওয়েবকমিকের এই অ্যানিমেশনটি Morevna Project-এর তৈরি, যা মুক্ত লাইসেন্সে প্রকাশিত।',
      ),
      ca(
        "Pepper viatja a l'illa de Komona per participar en el Concurs de Pocions. S'ha esforçat moltíssim a preparar la millor poció de tots els temps i està a punt per enfrontar-se als rivals més forts. Què podria sortir malament? Una animació del Morevna Project del webcòmic de David Revoy, publicat amb una llicència lliure.",
      ),
      de(
        'Pepper reist zur Insel Komona, um am Zaubertrank-Wettbewerb teilzunehmen. Sie hat sich enorm angestrengt, den besten Trank aller Zeiten zu brauen, und ist bereit, den stärksten Rivalen zu begegnen. Was könnte schon schiefgehen? Eine Animation des Morevna Project nach David Revoys Webcomic, veröffentlicht unter einer freien Lizenz.',
      ),
      fr(
        "Pepper se rend sur l'île de Komona pour participer au Concours de potions. Elle s'est donné beaucoup de mal pour préparer la meilleure potion de tous les temps et se sent prête à affronter les rivaux les plus redoutables. Qu'est-ce qui pourrait mal tourner ? Une animation du Morevna Project, adaptée du webcomic de David Revoy, publié sous licence libre.",
      ),
      hi(
        'पेपर पोशन प्रतियोगिता में हिस्सा लेने के लिए कोमोना द्वीप जाती है। उसने अब तक की सबसे बेहतरीन पोशन तैयार करने में बहुत मेहनत की है और सबसे ताक़तवर प्रतिद्वंद्वियों से भिड़ने को तैयार है। भला क्या ग़लत हो सकता है? डेविड रेवॉय के वेबकॉमिक पर आधारित यह एनिमेशन Morevna Project ने बनाया है, जिसे मुक्त लाइसेंस के तहत प्रकाशित किया गया है।',
      ),
      id(
        'Pepper pergi ke Pulau Komona untuk mengikuti Kontes Ramuan. Ia sudah berusaha keras menyiapkan ramuan terbaik sepanjang masa dan siap menghadapi para pesaing terkuat. Apa yang bisa salah? Animasi dari Morevna Project berdasarkan webkomik karya David Revoy, yang diterbitkan dengan lisensi bebas.',
      ),
      it(
        "Pepper va sull'isola di Komona per partecipare al Concorso delle Pozioni. Ha messo moltissimo impegno nel preparare la miglior pozione di sempre ed è pronta ad affrontare i rivali più forti. Cosa potrebbe andare storto? Un'animazione del Morevna Project tratta dal webcomic di David Revoy, pubblicato con una licenza libera.",
      ),
      ja(
        'ペッパーは魔法薬コンテストに出場するため、コモナ島へやって来る。史上最高の魔法薬を作るために大変な努力を重ね、最強のライバルたちとの対決に備えている。うまくいかないことなんてあるだろうか? フリーライセンスで公開されているダヴィッド・ルヴォワのウェブコミックを、Morevna Projectがアニメ化した作品。',
      ),
      pt(
        'Pepper vai à ilha de Komona para participar do Concurso de Poções. Ela se esforçou muito para preparar a melhor poção de todos os tempos e está pronta para enfrentar os rivais mais fortes. O que poderia dar errado? Uma animação do Morevna Project baseada na webcomic de David Revoy, publicada sob uma licença livre.',
      ),
      ru(
        'Пеппер отправляется на остров Комона, чтобы принять участие в Конкурсе зелий. Она вложила массу усилий в приготовление лучшего зелья на свете и готова встретиться с самыми сильными соперниками. Что может пойти не так? Анимация Morevna Project по вебкомиксу Давида Ревуа, опубликованному под свободной лицензией.',
      ),
      tr(
        "Pepper, İksir Yarışması'na katılmak için Komona Adası'na gider. Gelmiş geçmiş en iyi iksiri hazırlamak için büyük emek vermiştir ve en güçlü rakipleriyle karşılaşmaya hazırdır. Ters gidebilecek ne olabilir ki? David Revoy'nin özgür bir lisansla yayımlanan web çizgi romanının Morevna Project tarafından yapılmış bir animasyonu.",
      ),
      zh(
        '佩珀前往科莫纳岛参加魔药大赛。为了调制出史上最棒的魔药,她倾注了大量心血,也已做好迎战最强对手的准备。还能出什么岔子呢?本片是Morevna Project根据大卫·雷沃伊(David Revoy)以自由许可发布的网络漫画改编的动画。',
      ),
    ],
    year: 2017,
    runtimeMinutes: 8,
    director: 'Morevna Project',
    genres: ['animation', 'fantasy', 'comedy'],
    licenseId: 'CC-BY-SA-4.0',
    ageRating: '0',
    attribution:
      '"Pepper & Carrot Episode 6: The Potion Contest" by Morevna Project (https://morevnaproject.org/pepper-and-carrot/episode-6/), based on the webcomic "Pepper & Carrot" by David Revoy (https://www.peppercarrot.com), music by Grégoire Lourme, sound effects by Freesound.org contributors (listed at the source page). Licensed under CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/). No changes made.',
    rights: {
      sourceUrl: 'https://morevnaproject.org/pepper-and-carrot/episode-6/',
      licensor: 'Morevna Project',
      notes:
        'CC BY-SA 4.0, stated on https://morevnaproject.org/pepper-and-carrot/episode-6/ ("This work is provided under the terms of Creative Commons Attribution Share-Alike 4.0 license"). An animation of the open-source webcomic "Pepper & Carrot" by David Revoy. Music by Grégoire Lourme: his tracks are CC BY-ND on Jamendo, and he gave the project a special permission to include them under CC BY-SA (https://morevnaproject.org/2017/07/09/pepper-carrot-episode-6-clarifications-music-license/); only the finished film is stored, never the loose music tracks or the dub pack, and neither the French (Touhoppai) nor the Russian (3df voice) fan dubs. File: the finished film https://archive.org/download/peppercarrot-ep6/pepper-en-hq.mp4. Subtitles (da, de, en, eo, fr, it, jbo, ja, pt, ru, es): Morevna Project\'s https://github.com/morevnaproject-org/subtitles-translation (CC BY 4.0), at the commit the definition names. All ages: content-based (Oxy editorial).',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://archive.org/download/peppercarrot-ep6/pepper-en-hq.mp4',
      mime: 'video/mp4',
    },
    // The film's own sound, then Morevna Project's own Russian dub. Its picture runs 0.625 s (to 0.75 s from about 190 s) ahead of the English one
    // (the scene cuts of both files, matched pair by pair), so its sound starts 0.7 s later; its 1.3 s of tail past the feature is cut.
    audioTracks: [
      { language: 'en', label: 'English', kind: 'original' },
      {
        language: 'ru',
        label: 'Русский',
        kind: 'dub',
        url: 'https://archive.org/download/peppercarrot-ep6/pepper-ru-hq.mp4',
        offsetSec: 0.7,
        official: true,
        credit: 'Russian dub: official, Morevna Project',
        creditUrl: 'https://morevnaproject.org/pepper-and-carrot/episode-6/',
        license: CC_BY_SA_4_0,
      },
    ],
    subtitles: publisherCaptions(
      PEPPER_SUBTITLES,
      'srt',
      'en:eng da:dan de:deu eo:epo es:spa fr:fra it:ita jbo:jbo ja:jpn pt:por ru:rus',
      'Morevna Project subtitles-translation, CC BY 4.0',
      'https://github.com/morevnaproject-org/subtitles-translation/tree/master/output/pepper-and-carrot-ep6',
      { name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' },
    ),
    backdrop: { at: 78 },
    poster: { at: 66.5, centerX: 0.38 },
    trailer: { at: 60, seconds: 15 },
    spokenAudioLanguages: ['en', 'ru'],
  },
  {
    slug: 'escape-to-freedom',
    // Its title logo: film's own title card at 4.0 s (fully in 2-5 s), silver lettering with black outline keyed from the teal dusk sky; 'presented by The Free Software Foundation' line deliberately excluded, cut out by Mention to a transparent ink of its own colour (CC BY-SA 4.0, as the film).
    titleLogos: titleLogo(
      'escape-to-freedom.png',
      'ESCAPE TO FREEDOM',
      'Escape to Freedom',
      'adapted',
    ),
    kind: 'short',
    title: 'Escape to Freedom',
    synopsis: [
      en(
        'A surreal animated fable by the Free Software Foundation: Zara, in search of freedom, learns what free software is worth as she finds her way through the labyrinth of challenges of a digital society that trades important rights for convenience.',
      ),
      es(
        'Una fábula animada y surrealista de la Free Software Foundation: Zara, en busca de libertad, descubre el valor del software libre mientras recorre el laberinto de desafíos de una sociedad digital que cambia derechos importantes por comodidad.',
      ),
      ar(
        'حكاية مصوّرة بالرسوم المتحركة وسريالية من مؤسسة البرمجيات الحرة: زارا، وهي تبحث عن الحرية، تتعلّم قيمة البرمجيات الحرة وهي تشقّ طريقها عبر متاهة من التحديات في مجتمع رقمي يستبدل حقوقًا مهمة بالراحة.',
      ),
      bn(
        'ফ্রি সফটওয়্যার ফাউন্ডেশনের একটি পরাবাস্তব অ্যানিমেটেড রূপকথা: স্বাধীনতার খোঁজে থাকা জারা এমন এক ডিজিটাল সমাজের চ্যালেঞ্জের গোলকধাঁধায় পথ খুঁজতে খুঁজতে শেখে ফ্রি সফটওয়্যারের মূল্য কতখানি, যে সমাজ সুবিধার বিনিময়ে গুরুত্বপূর্ণ অধিকার বিকিয়ে দেয়।',
      ),
      ca(
        "Una faula animada i surrealista de la Free Software Foundation: la Zara, a la recerca de llibertat, descobreix què val el programari lliure mentre troba el seu camí pel laberint de reptes d'una societat digital que canvia drets importants per comoditat.",
      ),
      de(
        'Eine surreale Animationsfabel der Free Software Foundation: Auf der Suche nach Freiheit lernt Zara, was freie Software wert ist, während sie sich durch das Labyrinth der Herausforderungen einer digitalen Gesellschaft kämpft, die wichtige Rechte gegen Bequemlichkeit eintauscht.',
      ),
      fr(
        "Une fable animée surréaliste de la Free Software Foundation : en quête de liberté, Zara découvre ce que vaut le logiciel libre en se frayant un chemin dans le labyrinthe des défis d'une société numérique qui échange des droits essentiels contre du confort.",
      ),
      hi(
        'फ़्री सॉफ़्टवेयर फ़ाउंडेशन की एक अतियथार्थवादी एनिमेटेड कथा: आज़ादी की तलाश में ज़ारा एक ऐसे डिजिटल समाज की चुनौतियों की भूलभुलैया से गुज़रते हुए जानती है कि फ़्री सॉफ़्टवेयर की क्या क़ीमत है, जो सुविधा के बदले अहम अधिकार दे देता है।',
      ),
      id(
        'Fabel animasi surealis dari Free Software Foundation: Zara, yang mencari kebebasan, belajar betapa berharganya perangkat lunak bebas saat menempuh labirin tantangan masyarakat digital yang menukar hak-hak penting demi kenyamanan.',
      ),
      it(
        'Una favola animata e surreale della Free Software Foundation: Zara, in cerca di libertà, scopre quanto vale il software libero mentre si fa strada nel labirinto di sfide di una società digitale che scambia diritti importanti con la comodità.',
      ),
      ja(
        'フリーソフトウェア財団によるシュールなアニメの寓話。自由を求めるザラは、利便性と引き換えに大切な権利を手放してしまうデジタル社会の難題が待つ迷路を進みながら、フリーソフトウェアの価値を知っていく。',
      ),
      pt(
        'Uma fábula animada e surreal da Free Software Foundation: Zara, em busca de liberdade, descobre quanto vale o software livre ao abrir caminho pelo labirinto de desafios de uma sociedade digital que troca direitos importantes por conveniência.',
      ),
      ru(
        'Сюрреалистическая анимационная басня от Free Software Foundation: в поисках свободы Зара узнаёт, чего стоит свободное ПО, пробираясь по лабиринту испытаний цифрового общества, которое меняет важные права на удобство.',
      ),
      tr(
        "Free Software Foundation'ın gerçeküstü animasyonlu bir masalı: Özgürlük arayışındaki Zara, önemli hakların kolaylık karşılığında takas edildiği dijital bir toplumun zorluklarla dolu labirentinde yolunu bulurken özgür yazılımın değerini öğrenir.",
      ),
      zh(
        '自由软件基金会出品的超现实动画寓言:追寻自由的扎拉在数字社会布满挑战的迷宫中摸索前行,明白了自由软件的价值,而这个社会为了图方便,不惜拿重要的权利作交换。',
      ),
    ],
    year: 2022,
    runtimeMinutes: 4,
    director: 'Brad Burkhart',
    genres: ['animation'],
    licenseId: 'CC-BY-SA-4.0',
    ageRating: '0',
    attribution:
      '"Escape to Freedom" by the Free Software Foundation, Copyright © 2022 (https://www.fsf.org/blogs/community/help-others-find-free-software-watch-and-share-escape-to-freedom). Licensed under CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/). No changes made.',
    rights: {
      sourceUrl:
        'https://www.fsf.org/blogs/community/help-others-find-free-software-watch-and-share-escape-to-freedom',
      licensor: 'Free Software Foundation',
      notes: `CC BY-SA 4.0: its page's video credits read "Escape to Freedom by the Free Software Foundation Copyright © 2022 is licensed under the Creative Commons Attribution-ShareAlike 4.0 International License". ${FSF_LICENSE_NOTE} Producer and director Brad Burkhart, story Brad Burkhart and the Free Software Foundation, narrator Zoë Kooyman, animator Zygis Luksas. File: the FSF's own 1080p WebM. Captions: the WebVTT files the FSF publishes in https://static.fsf.org/nosvn/videos/escape-to-freedom/captions/ (CC BY-SA 4.0, as the video). Its official Spanish and Mandarin voice-overs (translators iShareFreedom and Anonymous) are not stored. All ages: content-based (Oxy editorial).`,
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://static.fsf.org/nosvn/videos/escape-to-freedom/videos/escape-to-freedom-1080p.webm',
      mime: 'video/webm',
    },
    // The film's own sound, then the FSF's Spanish and Mandarin voice-overs (the same picture, 3 ms apart in length: no offset).
    audioTracks: [
      { language: 'en', label: 'English', kind: 'original' },
      {
        language: 'es',
        label: 'Español',
        kind: 'dub',
        url: 'https://static.fsf.org/nosvn/videos/escape-to-freedom/videos/escape-to-freedom-720p-spanish.webm',
        credit:
          'Spanish voice-over: translator iShareFreedom (ISF), published by the Free Software Foundation',
        creditUrl:
          'https://www.fsf.org/blogs/community/escape-to-freedom-now-also-available-in-mandarin-and-spanish',
        license: CC_BY_SA_4_0,
      },
      {
        language: 'zh',
        label: '中文（普通话）',
        kind: 'dub',
        url: 'https://static.fsf.org/nosvn/videos/escape-to-freedom/videos/escape-to-freedom-720p-mandarin.webm',
        credit:
          'Mandarin voice-over: translator Anonymous, published by the Free Software Foundation',
        creditUrl:
          'https://www.fsf.org/blogs/community/escape-to-freedom-now-also-available-in-mandarin-and-spanish',
        license: CC_BY_SA_4_0,
      },
    ],
    subtitles: fsfCaptions(
      'https://www.fsf.org/blogs/community/help-others-find-free-software-watch-and-share-escape-to-freedom',
      'https://static.fsf.org/nosvn/videos/escape-to-freedom/captions/',
      'en:escape-to-freedom_en cs:escape-to-freedom_cs de:escape-to-freedom_de es:escape-to-freedom_es es-AR:escape-to-freedom_es-ar fa:escape-to-freedom_fa fr:escape-to-freedom_fr zh-Hans:escape-to-freedom_zh',
    ),
    backdrop: { at: 157 },
    poster: { at: 110, centerX: 0.74 },
    trailer: { at: 152, seconds: 12 },
    spokenAudioLanguages: ['en', 'es', 'zh'],
  },
  {
    slug: 'fight-to-repair',
    // No title logo: No title card of its own: the film starts straight on the story and the title 'Fight to Repair' is never shown on screen; the only end cards are the FSF logo and URL.
    kind: 'short',
    title: 'Fight to Repair',
    synopsis: [
      en(
        "Two free software engineers race to fix a life-threatening bug in a vehicle's autopilot code, and face a malicious proprietary software corporation in a high-speed motorcycle chase. An animated video by the Free Software Foundation about the right to repair.",
      ),
      es(
        'Dos especialistas en software libre corren contra el reloj para arreglar un fallo que pone vidas en peligro en el código del piloto automático de un vehículo, y se enfrentan a una corporación de software privativo en una persecución en moto a toda velocidad. Un vídeo animado de la Free Software Foundation sobre el derecho a reparar.',
      ),
      ar(
        'مهندسان في البرمجيات الحرة يسابقان الزمن لإصلاح خلل يهدد الأرواح في شيفرة القيادة الآلية لمركبة، ويواجهان شركة برمجيات احتكارية خبيثة في مطاردة بالدراجات النارية بسرعة فائقة. فيديو رسوم متحركة من مؤسسة البرمجيات الحرة عن الحق في الإصلاح.',
      ),
      bn(
        'ফ্রি সফটওয়্যারের দুই প্রকৌশলী একটি গাড়ির অটোপাইলট কোডের প্রাণঘাতী বাগ ঠিক করতে সময়ের সঙ্গে পাল্লা দেয়, আর দ্রুতগতির মোটরসাইকেল ধাওয়ায় মুখোমুখি হয় এক বিদ্বেষপরায়ণ মালিকানাধীন সফটওয়্যার কর্পোরেশনের। মেরামতের অধিকার নিয়ে ফ্রি সফটওয়্যার ফাউন্ডেশনের একটি অ্যানিমেটেড ভিডিও।',
      ),
      ca(
        "Dos enginyers de programari lliure corren contra el rellotge per arreglar un error que posa vides en perill al codi del pilot automàtic d'un vehicle, i s'enfronten a una corporació de programari privatiu malintencionada en una persecució en moto a tota velocitat. Un vídeo animat de la Free Software Foundation sobre el dret a reparar.",
      ),
      de(
        'Zwei Ingenieure für freie Software kämpfen gegen die Zeit, um einen lebensgefährlichen Fehler im Autopilot-Code eines Fahrzeugs zu beheben, und legen sich in einer rasanten Motorradverfolgungsjagd mit einem skrupellosen Konzern für proprietäre Software an. Ein animiertes Video der Free Software Foundation über das Recht auf Reparatur.',
      ),
      fr(
        "Deux ingénieurs en logiciel libre courent contre la montre pour corriger un bogue mortel dans le code du pilote automatique d'un véhicule, et affrontent une société de logiciels propriétaires malveillante lors d'une course-poursuite en moto à toute vitesse. Une vidéo animée de la Free Software Foundation sur le droit à la réparation.",
      ),
      hi(
        'फ़्री सॉफ़्टवेयर के दो इंजीनियर किसी वाहन के ऑटोपायलट कोड में जानलेवा बग ठीक करने के लिए समय से होड़ लगाते हैं, और तेज़ रफ़्तार मोटरसाइकिल पीछा करते हुए एक दुर्भावनापूर्ण प्रोप्राइटरी सॉफ़्टवेयर कॉर्पोरेशन का सामना करते हैं। मरम्मत के अधिकार पर फ़्री सॉफ़्टवेयर फ़ाउंडेशन का एक एनिमेटेड वीडियो।',
      ),
      id(
        'Dua insinyur perangkat lunak bebas berpacu dengan waktu untuk memperbaiki bug yang mengancam nyawa pada kode autopilot sebuah kendaraan, dan menghadapi korporasi perangkat lunak proprietari yang jahat dalam kejar-kejaran sepeda motor berkecepatan tinggi. Video animasi dari Free Software Foundation tentang hak untuk memperbaiki.',
      ),
      it(
        'Due ingegneri del software libero corrono contro il tempo per risolvere un bug che mette a rischio delle vite nel codice del pilota automatico di un veicolo, e affrontano una società di software proprietario senza scrupoli in un inseguimento in moto ad alta velocità. Un video animato della Free Software Foundation sul diritto alla riparazione.',
      ),
      ja(
        '二人のフリーソフトウェア・エンジニアが、車両の自動操縦プログラムに潜む命にかかわるバグを修正しようと時間と競い、悪意あるプロプライエタリソフトウェア企業と猛スピードのバイクチェイスを繰り広げる。修理する権利を題材にした、フリーソフトウェア財団のアニメーション動画。',
      ),
      pt(
        'Dois engenheiros de software livre correm contra o tempo para corrigir um bug que ameaça vidas no código do piloto automático de um veículo, e enfrentam uma corporação de software proprietário mal-intencionada em uma perseguição de moto em alta velocidade. Um vídeo animado da Free Software Foundation sobre o direito ao reparo.',
      ),
      ru(
        'Два инженера по свободному ПО спешат исправить угрожающую жизни ошибку в коде автопилота транспортного средства и сталкиваются со злонамеренной корпорацией, выпускающей проприетарное ПО, в стремительной погоне на мотоциклах. Анимационный ролик Free Software Foundation о праве на ремонт.',
      ),
      tr(
        "İki özgür yazılım mühendisi, bir aracın otopilot kodundaki hayati tehlike taşıyan bir hatayı düzeltmek için zamanla yarışır ve yüksek hızlı bir motosiklet kovalamacasında kötü niyetli bir tescilli yazılım şirketiyle karşı karşıya gelir. Free Software Foundation'ın onarım hakkı üzerine hazırladığı animasyonlu bir video.",
      ),
      zh(
        '两名自由软件工程师争分夺秒,要修复某车辆自动驾驶代码中一个危及生命的漏洞,并在一场高速摩托追逐中对抗一家心怀恶意的专有软件公司。这是自由软件基金会制作的一部关于维修权的动画视频。',
      ),
    ],
    year: 2021,
    runtimeMinutes: 3,
    director: 'Brad Burkhart',
    genres: ['animation'],
    licenseId: 'CC-BY-SA-4.0',
    ageRating: '0',
    attribution:
      '"Fight to Repair" by the Free Software Foundation, Copyright © 2021 (https://www.fsf.org/blogs/community/watch-fight-to-repair-demand-the-right-to-repair). Licensed under CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/). No changes made.',
    rights: {
      sourceUrl:
        'https://www.fsf.org/blogs/community/watch-fight-to-repair-demand-the-right-to-repair',
      licensor: 'Free Software Foundation',
      notes: `CC BY-SA 4.0: its page's video credits read "Fight to Repair by the Free Software Foundation Copyright © 2021 is licensed under the Creative Commons Attribution-ShareAlike 4.0 International License". ${FSF_LICENSE_NOTE} Producer and director Brad Burkhart, story Brad Burkhart, animator Zygis Luksas. File: the FSF's own 720p MP4 (the FSF publishes no 1080p). Captions: the WebVTT files the FSF publishes in https://static.fsf.org/nosvn/videos/fight-to-repair/captions/ (CC BY-SA 4.0, as the video). All ages: content-based (Oxy editorial; a cartoon chase).`,
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://static.fsf.org/nosvn/videos/fight-to-repair/videos/Fight-to-Repair-720p.mp4',
      mime: 'video/mp4',
    },
    subtitles: fsfCaptions(
      'https://www.fsf.org/blogs/community/watch-fight-to-repair-demand-the-right-to-repair',
      'https://static.fsf.org/nosvn/videos/fight-to-repair/captions/',
      'en:fight-to-repair_en de:fight-to-repair_de es:fight-to-repair_es fa:fight-to-repair_fa fr:fight-to-repair_fr it:fight-to-repair_it nl:fight-to-repair_nl pt-BR:fight-to-repair_pt_br tr:fight-to-repair_tr',
    ),
    backdrop: { at: 126 },
    poster: { at: 171, centerX: 0.5 },
    trailer: { at: 66, seconds: 8 },
    spokenAudioLanguages: ['en'],
  },
  {
    slug: 'rewind',
    // No title logo: No title card of its own: the film opens on the story (first frame black, train at 0.1 s) and the title 'Rewind' is never shown; end cards are FSF logo and FSF '35 years' card.
    kind: 'short',
    title: 'Rewind',
    synopsis: [
      en(
        'A scientist in a dystopian reality modifies the code of a program and makes a groundbreaking discovery. But in a world dominated by proprietary software, would she have the freedom she needs to make a difference? An animated video made for the Free Software Foundation.',
      ),
      es(
        'En una realidad distópica, una científica modifica el código de un programa y logra un descubrimiento revolucionario. Pero en un mundo dominado por el software privativo, ¿tendría la libertad que necesita para marcar la diferencia? Un vídeo animado hecho para la Free Software Foundation.',
      ),
      ar(
        'عالمة في واقع ديستوبي تعدّل شيفرة برنامج وتتوصل إلى اكتشاف رائد. لكن في عالم تهيمن عليه البرمجيات الاحتكارية، هل ستتوفر لها الحرية التي تحتاجها لإحداث فرق؟ فيديو رسوم متحركة أُنجز لصالح مؤسسة البرمجيات الحرة.',
      ),
      bn(
        'এক ডিস্টোপিয়ান বাস্তবতায় এক বিজ্ঞানী একটি প্রোগ্রামের কোড পরিবর্তন করে যুগান্তকারী এক আবিষ্কার করে ফেলেন। কিন্তু মালিকানাধীন সফটওয়্যারের দাপটে চলা পৃথিবীতে পরিবর্তন আনার জন্য যে স্বাধীনতা দরকার, তা কি তাঁর থাকবে? ফ্রি সফটওয়্যার ফাউন্ডেশনের জন্য বানানো একটি অ্যানিমেটেড ভিডিও।',
      ),
      ca(
        "Una científica en una realitat distòpica modifica el codi d'un programa i fa un descobriment revolucionari. Però en un món dominat pel programari privatiu, tindria la llibertat que necessita per marcar la diferència? Un vídeo animat fet per a la Free Software Foundation.",
      ),
      de(
        'Eine Wissenschaftlerin in einer dystopischen Realität verändert den Code eines Programms und macht eine bahnbrechende Entdeckung. Doch hätte sie in einer Welt, die von proprietärer Software beherrscht wird, die Freiheit, die sie braucht, um etwas zu bewegen? Ein animiertes Video, produziert für die Free Software Foundation.',
      ),
      fr(
        "Dans une réalité dystopique, une scientifique modifie le code d'un programme et fait une découverte révolutionnaire. Mais dans un monde dominé par les logiciels propriétaires, aurait-elle la liberté dont elle a besoin pour changer les choses ? Une vidéo animée réalisée pour la Free Software Foundation.",
      ),
      hi(
        'एक डिस्टोपियाई हक़ीक़त में एक वैज्ञानिक एक प्रोग्राम का कोड बदलती है और एक क्रांतिकारी खोज कर बैठती है। लेकिन प्रोप्राइटरी सॉफ़्टवेयर के दबदबे वाली दुनिया में क्या उसके पास वह आज़ादी होगी जो बदलाव लाने के लिए ज़रूरी है? फ़्री सॉफ़्टवेयर फ़ाउंडेशन के लिए बना एक एनिमेटेड वीडियो।',
      ),
      id(
        'Seorang ilmuwan di realitas distopia mengubah kode sebuah program dan membuat penemuan yang revolusioner. Namun di dunia yang dikuasai perangkat lunak proprietari, akankah ia memiliki kebebasan yang ia butuhkan untuk membuat perbedaan? Video animasi yang dibuat untuk Free Software Foundation.',
      ),
      it(
        'In una realtà distopica, una scienziata modifica il codice di un programma e fa una scoperta rivoluzionaria. Ma in un mondo dominato dal software proprietario, avrebbe la libertà di cui ha bisogno per fare la differenza? Un video animato realizzato per la Free Software Foundation.',
      ),
      ja(
        'ディストピアの現実を生きる科学者がプログラムのコードを改変し、画期的な発見をする。しかし、プロプライエタリソフトウェアに支配された世界で、彼女は変化をもたらすために必要な自由を手にできるのだろうか。フリーソフトウェア財団のために制作されたアニメーション動画。',
      ),
      pt(
        'Em uma realidade distópica, uma cientista modifica o código de um programa e faz uma descoberta revolucionária. Mas, em um mundo dominado pelo software proprietário, ela teria a liberdade de que precisa para fazer a diferença? Um vídeo animado feito para a Free Software Foundation.',
      ),
      ru(
        'Учёная в антиутопической реальности изменяет код программы и совершает революционное открытие. Но обладала бы она в мире, где господствует проприетарное ПО, той свободой, которая нужна ей, чтобы изменить ход вещей? Анимационный ролик, созданный для Free Software Foundation.',
      ),
      tr(
        'Distopik bir gerçeklikte yaşayan bir bilim insanı bir programın kodunu değiştirir ve çığır açan bir keşif yapar. Ama tescilli yazılımın egemen olduğu bir dünyada, fark yaratmak için ihtiyaç duyduğu özgürlüğe sahip olabilir mi? Free Software Foundation için hazırlanmış animasyonlu bir video.',
      ),
      zh(
        '在一个反乌托邦的现实中,一位科学家修改了某个程序的代码,取得了突破性的发现。但在一个由专有软件主导的世界里,她能拥有做出改变所需的自由吗?这是为自由软件基金会制作的动画视频。',
      ),
    ],
    year: 2020,
    runtimeMinutes: 2,
    director: 'Brad Burkhart',
    genres: ['animation', 'science-fiction'],
    licenseId: 'CC-BY-SA-4.0',
    ageRating: '0',
    attribution:
      '"Rewind" by the Free Software Foundation, Copyright © 2020 (https://www.fsf.org/blogs/community/watch-and-share-rewind-to-help-explain-free-software). Licensed under CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/). No changes made.',
    rights: {
      sourceUrl:
        'https://www.fsf.org/blogs/community/watch-and-share-rewind-to-help-explain-free-software',
      licensor: 'Free Software Foundation',
      notes: `CC BY-SA 4.0: its page's video credits read "Copyright © 2020 Free Software Foundation, Inc., licensed under Creative Commons Attribution-ShareAlike 4.0 International license". ${FSF_LICENSE_NOTE} Producer and director Brad Burkhart, story Francesco V. Staluppi, animator Zygis Luksas. File: the FSF's own 720p MP4. Captions: the WebVTT files the FSF publishes in https://static.fsf.org/nosvn/videos/fsf-rewind/captions/ (CC BY-SA 4.0, as the video; its English track is the file named "en_model", its Greek one "gr"). All ages: content-based (Oxy editorial).`,
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://static.fsf.org/nosvn/videos/fsf-rewind/videos/FSF-Rewind-720p.mp4',
      mime: 'video/mp4',
    },
    subtitles: fsfCaptions(
      'https://www.fsf.org/blogs/community/watch-and-share-rewind-to-help-explain-free-software',
      'https://static.fsf.org/nosvn/videos/fsf-rewind/captions/',
      'en:fsfrewind_en_model de:fsfrewind_de el:fsfrewind_gr es:fsfrewind_es eu:fsfrewind_eu fa:fsfrewind_fa it:fsfrewind_it tr:fsfrewind_tr',
    ),
    backdrop: { at: 20 },
    poster: { at: 6, centerX: 0.72 },
    trailer: { at: 3, seconds: 9 },
    spokenAudioLanguages: ['en'],
  },
  {
    slug: 'the-university-of-costumed-heroes',
    // No title logo: No title card of its own: the film opens on a newspaper insert ('The Defender' front page, CHURCHES SCHOOLS CLOSED) and the title is only seen as the in-world building sign 'UNIVERSITY OF COSTUMED HEROES' at ~8 s on a busy shot (not a title card); end cards are FSF logo and URL.
    kind: 'short',
    title: 'The University of Costumed Heroes',
    synopsis: [
      en(
        'A group of heroes falls prey to the powers of proprietary software in education: the university board acquires cutting-edge remote learning software to carry on online, but it may sow the seeds of their downfall. An animated video by the Free Software Foundation.',
      ),
      es(
        'Un grupo de héroes cae presa del poder del software privativo en la educación: la junta de la universidad adquiere un software de enseñanza a distancia de última generación para seguir online, pero podría sembrar su perdición. Un vídeo animado de la Free Software Foundation.',
      ),
      ar(
        'مجموعة من الأبطال تقع فريسة لسطوة البرمجيات الاحتكارية في التعليم: يشتري مجلس الجامعة برنامجًا متطورًا للتعلّم عن بُعد ليواصلوا عملهم عبر الإنترنت، لكنه قد يزرع بذور سقوطهم. فيديو رسوم متحركة من مؤسسة البرمجيات الحرة.',
      ),
      bn(
        'একদল নায়ক শিক্ষাক্ষেত্রে মালিকানাধীন সফটওয়্যারের ক্ষমতার শিকার হয়: বিশ্ববিদ্যালয়ের পরিচালনা পর্ষদ অনলাইনে কার্যক্রম চালিয়ে যেতে সর্বাধুনিক দূরশিক্ষণ সফটওয়্যার কেনে, কিন্তু সেটিই হয়তো তাদের পতনের বীজ বুনে দিচ্ছে। ফ্রি সফটওয়্যার ফাউন্ডেশনের একটি অ্যানিমেটেড ভিডিও।',
      ),
      ca(
        "Un grup d'herois cau víctima del poder del programari privatiu a l'educació: la junta de la universitat adquireix un programari d'ensenyament a distància d'última generació per continuar en línia, però podria sembrar la llavor de la seva perdició. Un vídeo animat de la Free Software Foundation.",
      ),
      de(
        'Eine Gruppe von Helden fällt der Macht proprietärer Software im Bildungswesen zum Opfer: Die Universitätsleitung erwirbt hochmoderne Fernlehre-Software, um online weiterzumachen, doch sie könnte den Keim ihres Untergangs säen. Ein animiertes Video der Free Software Foundation.',
      ),
      fr(
        "Un groupe de héros devient la proie du pouvoir des logiciels propriétaires dans l'éducation : le conseil de l'université acquiert un logiciel d'enseignement à distance dernier cri pour poursuivre en ligne, mais il pourrait semer les graines de leur perte. Une vidéo animée de la Free Software Foundation.",
      ),
      hi(
        'नायकों का एक समूह शिक्षा में प्रोप्राइटरी सॉफ़्टवेयर की ताक़त का शिकार बन जाता है: विश्वविद्यालय का बोर्ड ऑनलाइन काम जारी रखने के लिए अत्याधुनिक दूरस्थ शिक्षा सॉफ़्टवेयर ख़रीदता है, लेकिन यही उनके पतन के बीज बो सकता है। फ़्री सॉफ़्टवेयर फ़ाउंडेशन का एक एनिमेटेड वीडियो।',
      ),
      id(
        'Sekelompok pahlawan menjadi korban kekuatan perangkat lunak proprietari di dunia pendidikan: dewan universitas membeli perangkat lunak pembelajaran jarak jauh mutakhir agar tetap berjalan secara daring, tetapi itu bisa menjadi awal kejatuhan mereka. Video animasi dari Free Software Foundation.',
      ),
      it(
        "Un gruppo di eroi cade vittima del potere del software proprietario nell'istruzione: il consiglio dell'università acquista un software di didattica a distanza all'avanguardia per continuare online, ma potrebbe gettare i semi della loro rovina. Un video animato della Free Software Foundation.",
      ),
      ja(
        'ヒーローたちが、教育現場におけるプロプライエタリソフトウェアの力の餌食になる。大学の理事会はオンラインで授業を続けるため最先端の遠隔学習ソフトを導入するが、それが彼らの破滅の種をまくことになるかもしれない。フリーソフトウェア財団のアニメーション動画。',
      ),
      pt(
        'Um grupo de heróis é vítima do poder do software proprietário na educação: o conselho da universidade adquire um software de ensino a distância de última geração para continuar online, mas ele pode plantar as sementes da queda deles. Um vídeo animado da Free Software Foundation.',
      ),
      ru(
        'Группа героев становится жертвой власти проприетарного ПО в образовании: совет университета приобретает новейшую программу для дистанционного обучения, чтобы продолжить работу онлайн, но она может посеять зёрна их гибели. Анимационный ролик Free Software Foundation.',
      ),
      tr(
        "Bir grup kahraman, eğitimdeki tescilli yazılımın gücüne kurban gider: üniversite yönetim kurulu çevrim içi devam edebilmek için son teknoloji bir uzaktan öğrenme yazılımı satın alır, ama bu yazılım onların çöküşünün tohumlarını ekebilir. Free Software Foundation'ın animasyonlu bir videosu.",
      ),
      zh(
        '一群英雄成了教育领域专有软件威力下的猎物:大学董事会为了继续线上授课,采购了最先进的远程教学软件,但它也许会埋下他们覆灭的种子。这是自由软件基金会制作的动画视频。',
      ),
    ],
    year: 2020,
    runtimeMinutes: 3,
    director: 'Brad Burkhart',
    genres: ['animation', 'comedy'],
    licenseId: 'CC-BY-SA-4.0',
    ageRating: '0',
    attribution:
      '"The University of Costumed Heroes" by the Free Software Foundation, Copyright © 2020 (https://www.fsf.org/blogs/community/the-university-of-costumed-heroes-a-video-from-the-fsf). Licensed under CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/). No changes made.',
    rights: {
      sourceUrl:
        'https://www.fsf.org/blogs/community/the-university-of-costumed-heroes-a-video-from-the-fsf',
      licensor: 'Free Software Foundation',
      notes: `CC BY-SA 4.0: its page's video credits read "The University of Costumed Heroes by the Free Software Foundation Copyright © 2020 is licensed under the Creative Commons Attribution-ShareAlike 4.0 International License". ${FSF_LICENSE_NOTE} Producer and director Brad Burkhart, story Douglas J. Eboch, animator Zygis Luksas. File: the FSF's own 720p MP4. Captions: the WebVTT files the FSF publishes in https://static.fsf.org/nosvn/videos/fsf-heroes/captions/ (CC BY-SA 4.0, as the video). All ages: content-based (Oxy editorial).`,
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://static.fsf.org/nosvn/videos/fsf-heroes/videos/The-University-of-Costumed-Heroes-720p.mp4',
      mime: 'video/mp4',
    },
    subtitles: fsfCaptions(
      'https://www.fsf.org/blogs/community/the-university-of-costumed-heroes-a-video-from-the-fsf',
      'https://static.fsf.org/nosvn/videos/fsf-heroes/captions/',
      'en:fsfheroes_en de:fsfheroes_de el:fsfheroes_el es:fsfheroes_es fa:fsfheroes_fa fr:fsfheroes_fr it:fsfheroes_it ru:fsfheroes_ru',
    ),
    backdrop: { at: 88 },
    poster: { at: 126, centerX: 0.42 },
    trailer: { at: 40, seconds: 12 },
    spokenAudioLanguages: ['en'],
  },
  {
    slug: 'shoetool',
    // No title logo: No title card of its own: the film starts on the story (purple town gate, top-hat villain) and 'ShoeTool' only appears as the in-world 'SHOE TOOL' label on the machine; end cards are FSF logo and URL.
    kind: 'short',
    title: 'ShoeTool',
    synopsis: [
      en(
        'An animated fairy tale about an elf shoemaker who thinks he is buying a machine to help him make shoes, only to find that there are strings attached to his purchase. A Free Software Foundation video.',
      ),
      es(
        'Un cuento de hadas animado sobre un zapatero elfo que cree comprar una máquina para ayudarle a hacer zapatos y descubre que su compra viene con condiciones ocultas. Un vídeo de la Free Software Foundation.',
      ),
      ar(
        'حكاية خرافية مصوّرة بالرسوم المتحركة عن إسكافي من الجان يظن أنه يشتري آلة تساعده على صنع الأحذية، ليكتشف أن شراءه يأتي مع شروط خفية. فيديو من مؤسسة البرمجيات الحرة.',
      ),
      bn(
        'এক এলফ মুচিকে নিয়ে অ্যানিমেটেড রূপকথা, যে ভাবে সে জুতো বানানোর কাজে সাহায্য করার একটি যন্ত্র কিনছে, কিন্তু পরে টের পায় তার কেনাকাটার সঙ্গে জুড়ে আছে নানা শর্ত। ফ্রি সফটওয়্যার ফাউন্ডেশনের একটি ভিডিও।',
      ),
      ca(
        'Un conte de fades animat sobre un sabater follet que creu que compra una màquina per ajudar-lo a fer sabates i descobreix que la compra amaga condicions. Un vídeo de la Free Software Foundation.',
      ),
      de(
        'Ein animiertes Märchen über einen Elfen-Schuhmacher, der glaubt, eine Maschine zu kaufen, die ihm beim Schuhemachen hilft, und dann feststellt, dass an seinem Kauf ein Haken hängt. Ein Video der Free Software Foundation.',
      ),
      fr(
        "Un conte de fées animé sur un elfe cordonnier qui croit acheter une machine pour l'aider à fabriquer des chaussures, mais découvre que son achat est assorti de conditions cachées. Une vidéo de la Free Software Foundation.",
      ),
      hi(
        'एक एल्फ़ मोची की एनिमेटेड परी-कथा, जो सोचता है कि वह जूते बनाने में मदद करने वाली मशीन ख़रीद रहा है, पर पाता है कि उसकी ख़रीद के साथ कई शर्तें बंधी हैं। फ़्री सॉफ़्टवेयर फ़ाउंडेशन का एक वीडियो।',
      ),
      id(
        'Dongeng animasi tentang seorang pembuat sepatu elf yang mengira ia membeli mesin untuk membantunya membuat sepatu, tetapi ternyata ada syarat tersembunyi di balik pembeliannya. Video dari Free Software Foundation.',
      ),
      it(
        'Una fiaba animata su un elfo calzolaio che crede di comprare una macchina per aiutarlo a fare le scarpe e scopre che il suo acquisto nasconde dei vincoli. Un video della Free Software Foundation.',
      ),
      ja(
        '靴づくりを助ける機械を買ったつもりのエルフの靴職人が、その購入には裏があったと知る、アニメーションのおとぎ話。フリーソフトウェア財団の動画。',
      ),
      pt(
        'Um conto de fadas animado sobre um elfo sapateiro que acha que está comprando uma máquina para ajudá-lo a fazer sapatos, mas descobre que sua compra vem com condições escondidas. Um vídeo da Free Software Foundation.',
      ),
      ru(
        'Анимационная сказка об эльфе-сапожнике, который думает, что покупает машину, помогающую ему шить обувь, и обнаруживает, что у его покупки есть подвох. Ролик Free Software Foundation.',
      ),
      tr(
        'Ayakkabı yapmasına yardımcı olacak bir makine aldığını sanan ve satın almasının gizli koşullarla geldiğini fark eden bir elf ayakkabıcısı hakkında animasyonlu bir peri masalı. Bir Free Software Foundation videosu.',
      ),
      zh(
        '一则动画童话,讲的是一位精灵鞋匠,他以为自己买下了一台帮他做鞋的机器,却发现这笔买卖附带着种种条件。自由软件基金会制作的视频。',
      ),
    ],
    year: 2019,
    runtimeMinutes: 2,
    director: 'Brad Burkhart',
    genres: ['animation', 'fantasy'],
    licenseId: 'CC-BY-SA-4.0',
    ageRating: '0',
    attribution:
      '"ShoeTool" by the Free Software Foundation, Copyright © 2019 (https://www.fsf.org/blogs/community/presenting-shoetool-happy-holidays-from-the-fsf). Licensed under CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/). No changes made.',
    rights: {
      sourceUrl:
        'https://www.fsf.org/blogs/community/presenting-shoetool-happy-holidays-from-the-fsf',
      licensor: 'Free Software Foundation',
      notes: `CC BY-SA 4.0: its page's video credits read "ShoeTool by the Free Software Foundation Copyright © 2019 is licensed under the Creative Commons Attribution-ShareAlike 4.0 International License". ${FSF_LICENSE_NOTE} Producer and director Brad Burkhart, animator Zygis Luksas, story Douglas J. Eboch. File: the FSF's own 1080p MP4. Captions: the WebVTT files the FSF publishes in https://static.fsf.org/nosvn/videos/fsf-shoetool/captions/ (CC BY-SA 4.0, as the video). All ages: content-based (Oxy editorial).`,
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://static.fsf.org/nosvn/videos/fsf-shoetool/fsf-shoetool-1080p.mp4',
      mime: 'video/mp4',
    },
    subtitles: fsfCaptions(
      'https://www.fsf.org/blogs/community/presenting-shoetool-happy-holidays-from-the-fsf',
      'https://static.fsf.org/nosvn/videos/fsf-shoetool/captions/',
      'en:shoetoolfsf_en ar:shoetoolfsf_ar de:shoetoolfsf_de el:shoetoolfsf_el eo:shoetoolfsf_eo es:shoetoolfsf_es eu:shoetoolfsf_eu fr:shoetoolfsf_fr it:shoetoolfsf_it nl:shoetoolfsf_nl pt-BR:shoetoolfsf_pt-br ro:shoetoolfsf_ro ru:shoetoolfsf_ru ta:shoetoolfsf_ta tr:shoetoolfsf_tr uk:shoetoolfsf_ukr',
    ),
    backdrop: { at: 9 },
    poster: { at: 80, centerX: 0.36 },
    trailer: { at: 0.5, seconds: 12 },
    spokenAudioLanguages: ['en'],
  },
  {
    slug: 'user-liberation',
    // Its title logo: film's own title card at 131.0 s (stable 130.5-132 s), white thin lettering keyed from the dark teal-grey ground (glow removed); the title appears late, after the main story, cut out by Mention to a transparent ink of its own colour (CC BY-SA 4.0, as the film).
    logoInk: 'light',
    titleLogos: titleLogo('user-liberation.png', 'user liberation', 'User Liberation', 'adapted'),
    kind: 'short',
    title: 'User Liberation',
    synopsis: [
      en(
        'An animated introduction to free software that makes it easy for everyone to understand why the programs people use every day should respect their freedom. Made by Urchin for the Free Software Foundation.',
      ),
      es(
        'Una introducción animada al software libre que facilita a todo el mundo entender por qué los programas que usamos cada día deberían respetar nuestra libertad. Realizada por Urchin para la Free Software Foundation.',
      ),
      ar(
        'مقدمة مصوّرة بالرسوم المتحركة عن البرمجيات الحرة تسهّل على الجميع فهم سبب وجوب أن تحترم البرامج التي يستخدمها الناس كل يوم حريتهم. من إنتاج Urchin لصالح مؤسسة البرمجيات الحرة.',
      ),
      bn(
        'ফ্রি সফটওয়্যারের একটি অ্যানিমেটেড পরিচিতি, যা সবার পক্ষে বোঝা সহজ করে দেয় কেন মানুষ প্রতিদিন যেসব প্রোগ্রাম ব্যবহার করে সেগুলোর উচিত তাদের স্বাধীনতাকে সম্মান করা। ফ্রি সফটওয়্যার ফাউন্ডেশনের জন্য Urchin-এর তৈরি।',
      ),
      ca(
        'Una introducció animada al programari lliure que facilita a tothom entendre per què els programes que la gent fa servir cada dia haurien de respectar la seva llibertat. Feta per Urchin per a la Free Software Foundation.',
      ),
      de(
        'Eine animierte Einführung in freie Software, die es allen leicht macht zu verstehen, warum die Programme, die wir jeden Tag benutzen, unsere Freiheit respektieren sollten. Produziert von Urchin für die Free Software Foundation.',
      ),
      fr(
        "Une introduction animée au logiciel libre qui permet à chacun de comprendre facilement pourquoi les programmes que l'on utilise chaque jour devraient respecter notre liberté. Réalisée par Urchin pour la Free Software Foundation.",
      ),
      hi(
        'फ़्री सॉफ़्टवेयर से एक एनिमेटेड परिचय, जो हर किसी के लिए यह समझना आसान बनाता है कि लोग रोज़ जिन प्रोग्रामों का इस्तेमाल करते हैं, उन्हें उनकी आज़ादी का सम्मान क्यों करना चाहिए। Urchin ने इसे फ़्री सॉफ़्टवेयर फ़ाउंडेशन के लिए बनाया है।',
      ),
      id(
        'Pengantar animasi tentang perangkat lunak bebas yang memudahkan siapa saja memahami mengapa program yang dipakai orang setiap hari seharusnya menghormati kebebasan mereka. Dibuat oleh Urchin untuk Free Software Foundation.',
      ),
      it(
        "Un'introduzione animata al software libero che permette a tutti di capire facilmente perché i programmi che usiamo ogni giorno dovrebbero rispettare la nostra libertà. Realizzato da Urchin per la Free Software Foundation.",
      ),
      ja(
        '人々が毎日使うプログラムはなぜ自由を尊重すべきなのかを、誰にでも分かりやすく伝える、フリーソフトウェアのアニメーション入門。Urchinがフリーソフトウェア財団のために制作。',
      ),
      pt(
        'Uma introdução animada ao software livre que facilita para todos entenderem por que os programas que as pessoas usam todos os dias deveriam respeitar a liberdade delas. Feita pela Urchin para a Free Software Foundation.',
      ),
      ru(
        'Анимационное введение в свободное ПО, которое помогает каждому понять, почему программы, которыми мы пользуемся каждый день, должны уважать нашу свободу. Создано Urchin для Free Software Foundation.',
      ),
      tr(
        'Herkesin her gün kullandığı programların neden özgürlüklerine saygı göstermesi gerektiğini herkesin kolayca anlamasını sağlayan, özgür yazılıma animasyonlu bir giriş. Urchin tarafından Free Software Foundation için hazırlandı.',
      ),
      zh(
        '一部自由软件动画入门片,让每个人都能轻松明白,为什么人们每天使用的程序应当尊重他们的自由。由Urchin为自由软件基金会制作。',
      ),
    ],
    year: 2014,
    runtimeMinutes: 3,
    director: 'Bassam Kurdali',
    genres: ['animation'],
    licenseId: 'CC-BY-SA-4.0',
    ageRating: '0',
    attribution:
      '"User Liberation" by the Free Software Foundation and Urchin (https://www.fsf.org/blogs/community/user-liberation-watch-and-share-our-new-video). Script, voice and production: Fateh Slavitskaya; animation and production: Bassam Kurdali. Music: James P. McQuoid (CC BY 3.0). Licensed under CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/). No changes made.',
    rights: {
      sourceUrl:
        'https://www.fsf.org/blogs/community/user-liberation-watch-and-share-our-new-video',
      licensor: 'Free Software Foundation',
      notes: `CC BY-SA 4.0: its page reads "User Liberation by the Free Software Foundation is licensed under the Creative Commons Attribution-ShareAlike 4.0 International License". ${FSF_LICENSE_NOTE} Made with Urchin (script, voice and production Fateh Slavitskaya; animation and production Bassam Kurdali) for the Free Software Foundation (Libby Reinish, John Sullivan, Zak Rogoff); the page credits its sound effects to freesound.org users under CC0 and the music to James P. McQuoid (CC BY 3.0). File: the FSF's own 1080p WebM. Captions: the WebVTT files the FSF publishes in https://static.fsf.org/nosvn/FSF30-video/captions/ (CC BY-SA 4.0, as the video). All ages: content-based (Oxy editorial).`,
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://static.fsf.org/nosvn/FSF30-video/FSF_30_1080p.webm',
      mime: 'video/webm',
    },
    subtitles: fsfCaptions(
      'https://www.fsf.org/blogs/community/user-liberation-watch-and-share-our-new-video',
      'https://static.fsf.org/nosvn/FSF30-video/captions/',
      'en:FSF_30_720p.en de:FSF_30_720p.de es:FSF_30_es fa:FSF_30_720p.fa fr:FSF_30_720p.fr he:FSF_30_720p.he hu:FSF_30_720p.hu it:FSF_30_720p.it lt:FSF_30_720p.lt nl:FSF_30_720p.nl pl:FSF_30_720p.pl pt:FSF_30_720p.pt pt-BR:FSF_30_720p.pt-br ro:FSF_30_720p.ro ru:FSF_30_720p.ru sr:FSF_30_720p.sr sv:FSF_30_720p.se',
    ),
    backdrop: { at: 92 },
    poster: { at: 124, centerX: 0.55 },
    trailer: { at: 88.7, seconds: 12 },
    spokenAudioLanguages: ['en'],
  },
  {
    slug: 'kde-the-documentary',
    // Its title logo: the "KDE / THE DOCUMENTARY" title lockup of the film's official YouTube thumbnail (https://i.ytimg.com/vi/1Vyzla9mx4g/maxresdefault.jpg, CultRepo's upload https://www.youtube.com/watch?v=1Vyzla9mx4g), cut out by Mention to a transparent ink of its own white (CC BY 4.0, as the film). No organisation logo (the KDE gear, the CultRepo ghost) is in it.
    logoInk: 'light',
    titleLogos: titleLogo(
      'kde-the-documentary.png',
      'KDE THE DOCUMENTARY',
      'KDE: The Documentary — The Story of Free Software Underdogs',
      'adapted',
    ),
    kind: 'movie',
    title: 'KDE: The Documentary — The Story of Free Software Underdogs',
    synopsis: [
      en(
        'Thirty years of KDE, the free-software community that built an open desktop for Linux: the Qt license fight, KHTML becoming the base of WebKit and Chrome, and the people who gave their free time to it.',
      ),
      es(
        'Treinta años de KDE, la comunidad de software libre que construyó un escritorio abierto para Linux: la disputa por la licencia de Qt, KHTML convirtiéndose en la base de WebKit y Chrome, y las personas que le dedicaron su tiempo libre.',
      ),
      ar(
        'ثلاثون عامًا من KDE، مجتمع البرمجيات الحرة الذي بنى سطح مكتب مفتوحًا لنظام لينكس: نزاع ترخيص Qt، وتحوّل KHTML إلى أساس WebKit وكروم، والأشخاص الذين منحوه وقتهم الحر.',
      ),
      bn(
        'KDE-র ত্রিশ বছর — যে ফ্রি সফটওয়্যার কমিউনিটি লিনাক্সের জন্য একটি উন্মুক্ত ডেস্কটপ গড়ে তুলেছিল: Qt লাইসেন্স নিয়ে বিরোধ, KHTML-এর WebKit ও ক্রোমের ভিত্তি হয়ে ওঠা, আর যাঁরা এর পেছনে নিজেদের অবসর সময় দিয়েছেন তাঁদের গল্প।',
      ),
      ca(
        'Trenta anys de KDE, la comunitat de programari lliure que va construir un escriptori obert per a Linux: la disputa per la llicència de Qt, KHTML convertint-se en la base de WebKit i Chrome, i les persones que hi van dedicar el seu temps lliure.',
      ),
      de(
        'Dreißig Jahre KDE, die Community für freie Software, die einen offenen Desktop für Linux geschaffen hat: der Streit um die Qt-Lizenz, KHTML als Grundlage von WebKit und Chrome und die Menschen, die ihre Freizeit dafür eingesetzt haben.',
      ),
      fr(
        'Trente ans de KDE, la communauté du logiciel libre qui a construit un environnement de bureau ouvert pour Linux : la bataille autour de la licence de Qt, KHTML devenu la base de WebKit et de Chrome, et les personnes qui y ont consacré leur temps libre.',
      ),
      hi(
        'KDE के तीस साल, उस फ़्री सॉफ़्टवेयर समुदाय की कहानी जिसने लिनक्स के लिए एक खुला डेस्कटॉप बनाया: Qt लाइसेंस की लड़ाई, KHTML का WebKit और क्रोम की बुनियाद बनना, और वे लोग जिन्होंने इसे अपना खाली समय दिया।',
      ),
      id(
        'Tiga puluh tahun KDE, komunitas perangkat lunak bebas yang membangun desktop terbuka untuk Linux: perseteruan soal lisensi Qt, KHTML yang menjadi dasar WebKit dan Chrome, serta orang-orang yang mencurahkan waktu luang mereka untuknya.',
      ),
      it(
        "Trent'anni di KDE, la comunità del software libero che ha costruito un desktop aperto per Linux: la battaglia sulla licenza di Qt, KHTML che diventa la base di WebKit e Chrome, e le persone che vi hanno dedicato il proprio tempo libero.",
      ),
      ja(
        'KDEの30年。Linux向けのオープンなデスクトップを築いたフリーソフトウェアのコミュニティが歩んだ道のりを、Qtのライセンスをめぐる争い、KHTMLがWebKitとChromeの基盤となった経緯、そして自分たちの自由な時間を注いだ人々の姿とともにたどる。',
      ),
      pt(
        'Trinta anos de KDE, a comunidade de software livre que construiu um desktop aberto para Linux: a disputa pela licença do Qt, o KHTML se tornando a base do WebKit e do Chrome, e as pessoas que dedicaram seu tempo livre a ele.',
      ),
      ru(
        'Тридцать лет KDE — сообщества свободного ПО, создавшего открытый рабочий стол для Linux: борьба за лицензию Qt, превращение KHTML в основу WebKit и Chrome и люди, посвятившие этому своё свободное время.',
      ),
      tr(
        "KDE'nin otuz yılı: Linux için açık bir masaüstü kuran özgür yazılım topluluğunun hikâyesi; Qt lisans kavgası, KHTML'nin WebKit ve Chrome'un temeline dönüşmesi ve boş zamanlarını bu işe adayan insanlar.",
      ),
      zh(
        'KDE的三十年。这个自由软件社区为Linux打造了一个开放的桌面环境:Qt的许可证之争,KHTML成为WebKit和Chrome的基础,以及那些把业余时间都奉献给它的人们。',
      ),
    ],
    year: 2026,
    runtimeMinutes: 62,
    director: 'CultRepo',
    genres: ['documentary'],
    licenseId: 'CC-BY-4.0',
    ageRating: '0',
    attribution:
      '"KDE: The Documentary — The Story of Free Software Underdogs" by CultRepo / KDE, CC BY 4.0 (https://creativecommons.org/licenses/by/4.0/). Source: https://www.youtube.com/watch?v=1Vyzla9mx4g. Title logo cut out by Mention from the film\'s official thumbnail (CultRepo / KDE, CC BY 4.0).',
    rights: {
      sourceUrl:
        'https://commons.wikimedia.org/wiki/File:KDE-_The_Documentary_%E2%80%94_The_Story_of_Free_Software_Underdogs.webm',
      licensor: 'CultRepo / KDE',
      notes:
        'CC BY 4.0: the creator\'s YouTube upload (https://www.youtube.com/watch?v=1Vyzla9mx4g, CultRepo, 2026-10-14) shows "Creative Commons Attribution license (reuse allowed)" and KDE\'s PeerTube copy (https://tube.kockatoo.org/videos/watch/76dca815-c72e-49e3-af59-a6c3691865a1) is marked Attribution; validated by Legal on 2026-12-16. The Wikimedia Commons copy was uploaded on 2026-12-16 and its license review is still pending. The video description thanks a channel sponsor (Railway); whether the sponsor appears in the film was not checked. File: the Commons original (3840x1920 AV1). Subtitles: the official ca-valencia and uk captions of KDE\'s PeerTube copy (human captions, CC BY), then the Commons TimedText pages of the file (Wikimedia Commons contributors, CC BY-SA 4.0); the Commons "no" page holds Norwegian Nynorsk, so it is tagged nn. All ages: content-based (Oxy editorial).',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/7/77/KDE-_The_Documentary_%E2%80%94_The_Story_of_Free_Software_Underdogs.webm',
      mime: 'video/webm',
    },
    subtitles: [
      kdeCaptions('ca-ES-valencia', 'Valencià'),
      kdeCaptions('uk', languageName('uk')),
      ...commonsTracks(KDE_COMMONS_FILE, 'en ca it pt-br ru sk sl'),
      commons('nn', languageName('nn'), 'no', KDE_COMMONS_FILE),
    ],
    backdrop: { at: 1915 },
    poster: { at: 1904, centerX: 0.42 },
    trailer: { at: 1903, seconds: 14 },
    spokenAudioLanguages: ['en'],
  },
  {
    slug: 'koji',
    // Its title logo: original 1080p AV1, frame at 10.5 s (title fully in); lettering is saturated red over grey clouds, keyed by redness (R minus max(G,B)) so the grey clouds and shadow drop out; 1318x834 RGBA, cut out by Mention to a transparent ink of its own colour (CC BY 3.0, as the film).
    titleLogos: titleLogo(
      'koji.png',
      'KOJI (red brush-lettering, reads "Koji")',
      'Koji',
      'adapted',
    ),
    kind: 'short',
    title: 'Koji',
    synopsis: [
      en(
        'Koji, the last hope of his late Master, must defeat an ancient evil and restore balance to his world.',
      ),
      es(
        'Koji, la última esperanza de su difunto Maestro, debe derrotar a un mal ancestral y devolver el equilibrio a su mundo.',
      ),
      ar('Koji، آخر أمل لمعلّمه الراحل، عليه أن يهزم شرًّا قديمًا ويعيد التوازن إلى عالمه.'),
      bn(
        'Koji, তার প্রয়াত গুরুর শেষ ভরসা, এক প্রাচীন অশুভ শক্তিকে পরাস্ত করে নিজের জগতে ভারসাম্য ফিরিয়ে আনতে হবে।',
      ),
      ca(
        "Koji, l'última esperança del seu difunt Mestre, ha de derrotar un mal ancestral i retornar l'equilibri al seu món.",
      ),
      de(
        'Koji, die letzte Hoffnung seines verstorbenen Meisters, muss ein uraltes Böses besiegen und das Gleichgewicht in seiner Welt wiederherstellen.',
      ),
      fr(
        "Koji, dernier espoir de son défunt Maître, doit vaincre un mal ancestral et rétablir l'équilibre dans son monde.",
      ),
      hi(
        'Koji, अपने दिवंगत गुरु की आख़िरी उम्मीद, को एक प्राचीन बुराई को हराकर अपनी दुनिया में संतुलन बहाल करना होगा।',
      ),
      id(
        'Koji, harapan terakhir mendiang Gurunya, harus mengalahkan kejahatan kuno dan memulihkan keseimbangan di dunianya.',
      ),
      it(
        "Koji, ultima speranza del suo defunto Maestro, deve sconfiggere un'antica forza del male e ripristinare l'equilibrio nel suo mondo.",
      ),
      ja(
        '亡き師匠の最後の希望であるコウジは、太古の悪を倒し、自らの世界に均衡を取り戻さなければならない。',
      ),
      pt(
        'Koji, a última esperança de seu falecido Mestre, precisa derrotar um mal ancestral e restaurar o equilíbrio de seu mundo.',
      ),
      ru(
        'Кодзи, последняя надежда своего покойного Учителя, должен победить древнее зло и восстановить равновесие в своём мире.',
      ),
      tr(
        "Merhum Üstadı'nın son umudu olan Koji, kadim bir kötülüğü yenmeli ve dünyasının dengesini yeniden kurmalıdır.",
      ),
      zh('作为已故师父最后的希望,Koji 必须击败一股远古邪恶,恢复自己世界的平衡。'),
    ],
    year: 2024,
    runtimeMinutes: 5,
    director: 'Robbie McFadzean & Glen Johnston',
    genres: ['animation', 'fantasy'],
    licenseId: 'CC-BY-3.0',
    ageRating: '8',
    attribution:
      '"Koji" by Ammonite and Zean (Robbie McFadzean, Glen Johnston), CC BY 3.0 (https://creativecommons.org/licenses/by/3.0/). Source: https://www.youtube.com/watch?v=61zI4eE92xM',
    rights: {
      sourceUrl:
        'https://commons.wikimedia.org/wiki/File:Award_Winning_Animated_Short_Film_-_Koji.webm',
      licensor: 'Ammonite and Zean',
      notes:
        'CC BY 3.0: the Commons file page, and the YouTube upload https://www.youtube.com/watch?v=61zI4eE92xM (channel Zean), whose license field reads "Creative Commons Attribution license (reuse allowed)"; validated by Legal on 2026-12-16 (end credits: crew only). Made with Blender by an independent studio: not a Blender Studio open movie. Winner of the Suzanne Award for Best Short at the Blender Conference 2024 Animation Festival. File: the Commons original (1920x1080 AV1). No dialogue, so no subtitles. Age 8+: stylised combat (suggested 7+; 8 is the catalog band; content-based, Oxy editorial).',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/d/dc/Award_Winning_Animated_Short_Film_-_Koji.webm',
      mime: 'video/webm',
    },
    backdrop: { at: 165.5 },
    poster: { at: 33.2, centerX: 0.47 },
    trailer: { at: 25, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  },
  nasa({
    slug: 'x-59-quesst',
    // Its title logo: the film's own title card at about 290 s ("X-59 / NASA'S Quesst for Quiet Supersonic Flight"), cut out by Mention to a transparent ink of its own white (public domain, as the film). The NASA insignia is not in it.
    logoInk: 'light',
    titleLogos: titleLogo(
      'x-59-quesst.png',
      "X-59 NASA'S Quesst for Quiet Supersonic Flight",
      'X-59: NASA’s “Quesst” for Quiet Supersonic Flight',
      'adapted',
    ),
    kind: 'short',
    title: 'X-59: NASA’s “Quesst” for Quiet Supersonic Flight',
    synopsis: [
      en(
        "How NASA and Lockheed Martin designed and built the X-59, the experimental aircraft meant to turn the sonic boom into a quiet 'sonic thump'.",
      ),
      es(
        'Cómo la NASA y Lockheed Martin diseñaron y construyeron el X-59, la aeronave experimental pensada para convertir el estampido sónico en un suave «golpeteo sónico».',
      ),
      ar(
        'كيف صمّمت ناسا ولوكهيد مارتن الطائرة X-59 وبنتاها، وهي الطائرة التجريبية التي يُراد لها أن تحوّل الدوي الصوتي إلى «دقّة صوتية» هادئة.',
      ),
      bn(
        'নাসা ও লকহিড মার্টিন কীভাবে X-59 নকশা ও নির্মাণ করেছিল, সেই পরীক্ষামূলক বিমান, যেটির লক্ষ্য সনিক বুমকে একটি মৃদু ‘সনিক থাম্প’-এ বদলে দেওয়া।',
      ),
      ca(
        "Com la NASA i Lockheed Martin van dissenyar i construir l'X-59, l'aeronau experimental pensada per convertir l'estampit sònic en un suau «copet sònic».",
      ),
      de(
        'Wie die NASA und Lockheed Martin die X-59 entworfen und gebaut haben, das Experimentalflugzeug, das den Überschallknall in ein leises „Überschallpochen“ verwandeln soll.',
      ),
      fr(
        "Comment la NASA et Lockheed Martin ont conçu et construit le X-59, l'avion expérimental destiné à transformer le bang sonique en un doux « thump sonique ».",
      ),
      hi(
        'नासा और लॉकहीड मार्टिन ने X-59 को कैसे डिज़ाइन और तैयार किया, वह प्रायोगिक विमान जिसका मक़सद सोनिक बूम को एक धीमी “सोनिक थंप” में बदलना है।',
      ),
      id(
        'Bagaimana NASA dan Lockheed Martin merancang dan membangun X-59, pesawat eksperimental yang dimaksudkan untuk mengubah dentuman sonik menjadi “ketukan sonik” yang pelan.',
      ),
      it(
        "Come la NASA e Lockheed Martin hanno progettato e costruito l'X-59, l'aereo sperimentale pensato per trasformare il bang sonico in un silenzioso «tonfo sonico».",
      ),
      ja(
        'NASAとロッキード・マーティンは、ソニックブームを静かな「ソニックサンプ(穏やかな衝撃音)」に変えることを目指す実験機X-59を、どのように設計し製造したのか。',
      ),
      pt(
        'Como a NASA e a Lockheed Martin projetaram e construíram o X-59, a aeronave experimental criada para transformar o estrondo sônico em um suave «baque sônico».',
      ),
      ru(
        'Как НАСА и «Локхид Мартин» проектировали и строили X-59 — экспериментальный самолёт, призванный превратить звуковой удар в тихий «звуковой хлопок».',
      ),
      tr(
        "NASA ile Lockheed Martin'in, ses patlamasını sessiz bir “sonik tok ses”e dönüştürmesi amaçlanan deneysel uçak X-59'u nasıl tasarlayıp inşa ettiğinin hikâyesi.",
      ),
      zh(
        'NASA与洛克希德·马丁公司如何设计并制造X-59,这架实验性飞机旨在把音爆变成轻柔的“音爆闷响”。',
      ),
    ],
    year: 2024,
    runtimeMinutes: 24,
    director: 'NASA',
    genres: ['documentary'],
    attribution:
      "\"X-59: NASA's 'Quesst' for Quiet Supersonic Flight\" — NASA (public domain). Title logo cut out by Mention from the film's own title card.",
    sourceUrl:
      'https://commons.wikimedia.org/wiki/File:X-59_-_NASA%E2%80%99s_%E2%80%9CQuesst%E2%80%9D_for_Quiet_Supersonic_Flight.webm',
    notes:
      "Public domain: {{PD-NASA}} on the Wikimedia Commons file page (imported from NASA+; its license review is still pending, NASA's authorship is stated on the page). Legal's end-credits check (2026-12-16): thanks Lockheed Martin and others, graphics by AMA Studios, no third-party music or footage notice. File: the Commons original (1920x1080 VP9). English captions: NASA's manual captions on its YouTube upload https://www.youtube.com/watch?v=R8PydsNn9pE. All ages: content-based (Oxy editorial).",
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/2/28/X-59_-_NASA%E2%80%99s_%E2%80%9CQuesst%E2%80%9D_for_Quiet_Supersonic_Flight.webm',
      mime: 'video/webm',
    },
    subtitles: [nasaCaptions('https://www.youtube.com/watch?v=R8PydsNn9pE')],
    backdrop: { at: 926 },
    poster: { at: 940, centerX: 0.3 },
    trailer: { at: 922, seconds: 12 },
    spokenAudioLanguages: ['en'],
  }),
  {
    slug: 'tag-team',
    // Its title logo: original 1080p vp9, title card frame at 184.5 s (fully in, static ~183-185.5 s) over a plain brown brick wall; keyed by darkness (black plate) and colour (yellow/pink/green), holes filled, largest connected shape kept; 1119x886 RGBA. The lockup includes the black spray plate and its drips (part of the printed title); a few stray 1-px orange fringe pixels on the left spray edge, cut out by Mention to a transparent ink of its own colour (CC BY 3.0, as the film).
    titleLogos: titleLogo(
      'tag-team.png',
      'TAG TEAM (yellow graffiti lettering, black spray plate, pink spray-can/peace/star decorations)',
      'TAG TEAM',
      'adapted',
    ),
    kind: 'short',
    title: 'TAG TEAM',
    synopsis: [
      en(
        'A crew of cartoon kids turns the city into their canvas with graffiti, until the police catch one of them and the Tag Team has to rescue their friend.',
      ),
      es(
        'Una pandilla de niños de dibujos animados convierte la ciudad en su lienzo con grafitis, hasta que la policía atrapa a uno de ellos y el Tag Team tiene que rescatar a su amigo.',
      ),
      ar(
        'مجموعة من الأطفال الكرتونيين تحوّل المدينة إلى لوحتها بالغرافيتي، إلى أن تقبض الشرطة على أحدهم فيتعيّن على Tag Team إنقاذ صديقهم.',
      ),
      bn(
        'কার্টুন চরিত্রের একদল বাচ্চা গ্রাফিতি এঁকে শহরটাকেই নিজেদের ক্যানভাস বানিয়ে ফেলে, যতক্ষণ না পুলিশ তাদের একজনকে ধরে ফেলে এবং Tag Team-কে বন্ধুকে উদ্ধার করতে নামতে হয়।',
      ),
      ca(
        "Una colla de nens de dibuixos animats converteix la ciutat en el seu llenç amb grafits, fins que la policia atrapa un d'ells i el Tag Team ha de rescatar el seu amic.",
      ),
      de(
        'Eine Crew von Cartoon-Kids verwandelt die Stadt mit Graffiti in ihre Leinwand, bis die Polizei eines von ihnen schnappt und das Tag Team seinen Freund retten muss.',
      ),
      fr(
        "Une bande d'enfants de dessin animé fait de la ville sa toile à coups de graffitis, jusqu'à ce que la police attrape l'un d'eux et que la Tag Team doive sauver leur ami.",
      ),
      hi(
        'कार्टून बच्चों की एक टोली ग्रैफ़िटी से शहर को अपना कैनवास बना लेती है, जब तक कि पुलिस उनमें से एक को पकड़ नहीं लेती और Tag Team को अपने दोस्त को छुड़ाना पड़ता है।',
      ),
      id(
        'Sekelompok anak kartun mengubah kota menjadi kanvas mereka lewat grafiti, hingga polisi menangkap salah satunya dan Tag Team harus menyelamatkan teman mereka.',
      ),
      it(
        'Una banda di ragazzini dei cartoni animati trasforma la città nella propria tela con i graffiti, finché la polizia ne cattura uno e la Tag Team deve salvare il proprio amico.',
      ),
      ja(
        '漫画のキャラクターのような子どもたちのグループが、グラフィティで街をキャンバスに変えていく。しかしある日、仲間のひとりが警察に捕まり、Tag Team は友だちを救い出さなければならなくなる。',
      ),
      pt(
        'Uma turma de crianças de desenho animado transforma a cidade em sua tela com grafites, até que a polícia pega uma delas e a Tag Team precisa resgatar o amigo.',
      ),
      ru(
        'Компания мультяшных детей превращает город в свой холст с помощью граффити — пока полиция не ловит одного из них, и команде Tag Team приходится спасать друга.',
      ),
      tr(
        'Çizgi film çocuklarından oluşan bir ekip, graffitiyle şehri tuvaline çevirir; ta ki polis içlerinden birini yakalayana ve Tag Team arkadaşlarını kurtarmak zorunda kalana kadar.',
      ),
      zh(
        '一群卡通小孩用涂鸦把城市变成自己的画布,直到警察抓住了其中一人,Tag Team 不得不去营救他们的朋友。',
      ),
    ],
    year: 2024,
    runtimeMinutes: 7,
    director: 'Joseph Jones',
    genres: ['animation', 'comedy'],
    licenseId: 'CC-BY-3.0',
    ageRating: '8',
    attribution:
      '"TAG TEAM" by Joseph Jones (Hey It\'s Mojo) et al., CC BY 3.0 (https://creativecommons.org/licenses/by/3.0/). Source: https://www.youtube.com/watch?v=B4DxLPyyqBE',
    rights: {
      sourceUrl:
        'https://commons.wikimedia.org/wiki/File:Joseph_Jones_et_al._-_Tag_Team_(2024).webm',
      licensor: "Joseph Jones (Hey It's Mojo)",
      notes:
        'CC BY 3.0: the Commons file page (license reviewed 2024-05-14) and the YouTube upload https://www.youtube.com/watch?v=B4DxLPyyqBE, whose license field still reads "Creative Commons Attribution license (reuse allowed)"; validated by Legal on 2026-12-16 (end credits: crew only). A SCAD student film. File: the Commons original (1920x1080 VP9). Little dialogue and no subtitles found. Age 8+: graffiti and a police chase in a light-hearted cartoon (suggested 7+; 8 is the catalog band; content-based, Oxy editorial).',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/7/7b/Joseph_Jones_et_al._-_Tag_Team_%282024%29.webm',
      mime: 'video/webm',
    },
    backdrop: { at: 292 },
    poster: { at: 48, centerX: 0.78 },
    trailer: { at: 20, seconds: 14 },
    spokenAudioLanguages: ['en'],
  },
  nasa({
    slug: 'apollo-13-home-safe',
    // Its title logo: the "APOLLO 13: HOME SAFE" title of NASA's official YouTube thumbnail/key art (https://i.ytimg.com/vi/WM8kjDF0IJU/maxresdefault.jpg, https://www.youtube.com/watch?v=WM8kjDF0IJU), cut out by Mention to a transparent ink of its own white (public domain, as the film). The NASA insignia is not in it.
    logoInk: 'light',
    titleLogos: titleLogo(
      'apollo-13-home-safe.png',
      'APOLLO 13: HOME SAFE',
      'Apollo 13: Home Safe',
      'adapted',
    ),
    kind: 'short',
    title: 'Apollo 13: Home Safe',
    synopsis: [
      en(
        'Apollo 13 astronauts Jim Lovell and Fred Haise and flight directors Gene Kranz and Glynn Lunney recall the 1970 mission that nearly ended in disaster and the teamwork that brought the crew home.',
      ),
      es(
        'Los astronautas del Apolo 13 Jim Lovell y Fred Haise y los directores de vuelo Gene Kranz y Glynn Lunney recuerdan la misión de 1970 que estuvo a punto de acabar en desastre y el trabajo en equipo que devolvió a la tripulación a casa.',
      ),
      ar(
        'يستعيد رائدا فضاء أبولو 13 جيم لوفل وفريد هيس ومديرا الرحلة جين كرانز وغلين لوني ذكرى مهمة عام 1970 التي كادت تنتهي بكارثة، والعمل الجماعي الذي أعاد الطاقم إلى الديار.',
      ),
      bn(
        'অ্যাপোলো 13-এর নভোচারী জিম লাভেল ও ফ্রেড হেইজ এবং ফ্লাইট ডিরেক্টর জিন ক্রানজ ও গ্লিন লুনি 1970 সালের সেই অভিযানের কথা স্মরণ করেন, যা প্রায় বিপর্যয়ে শেষ হতে চলেছিল, এবং যে দলগত প্রচেষ্টা ক্রুদের নিরাপদে ঘরে ফিরিয়ে এনেছিল।',
      ),
      ca(
        "Els astronautes de l'Apol·lo 13 Jim Lovell i Fred Haise i els directors de vol Gene Kranz i Glynn Lunney recorden la missió de 1970 que va estar a punt d'acabar en desastre i el treball en equip que va tornar la tripulació a casa.",
      ),
      de(
        'Die Apollo-13-Astronauten Jim Lovell und Fred Haise sowie die Flugdirektoren Gene Kranz und Glynn Lunney erinnern sich an die Mission von 1970, die beinahe in einer Katastrophe endete, und an die Teamarbeit, die die Besatzung nach Hause brachte.',
      ),
      fr(
        "Les astronautes d'Apollo 13 Jim Lovell et Fred Haise et les directeurs de vol Gene Kranz et Glynn Lunney se souviennent de la mission de 1970, qui a failli tourner à la catastrophe, et du travail d'équipe qui a ramené l'équipage chez lui.",
      ),
      hi(
        'अपोलो 13 के अंतरिक्ष यात्री जिम लवेल और फ्रेड हेज़ तथा फ़्लाइट डायरेक्टर जीन क्रांज़ और ग्लिन लुनी 1970 के उस अभियान को याद करते हैं जो लगभग तबाही में ख़त्म होने वाला था, और उस टीमवर्क को जिसने पूरे दल को घर लौटाया।',
      ),
      id(
        'Astronaut Apollo 13 Jim Lovell dan Fred Haise serta direktur penerbangan Gene Kranz dan Glynn Lunney mengenang misi tahun 1970 yang nyaris berakhir bencana dan kerja sama tim yang membawa pulang para awak.',
      ),
      it(
        "Gli astronauti dell'Apollo 13 Jim Lovell e Fred Haise e i direttori di volo Gene Kranz e Glynn Lunney ricordano la missione del 1970 che rischiò di finire in tragedia e il lavoro di squadra che riportò a casa l'equipaggio.",
      ),
      ja(
        'アポロ13号の宇宙飛行士ジム・ラベルとフレッド・ヘイズ、そして飛行管制官のジーン・クランツとグリン・ラニーが、あわや大惨事となりかけた1970年のミッションと、乗組員を無事帰還させたチームワークを振り返る。',
      ),
      pt(
        'Os astronautas da Apollo 13 Jim Lovell e Fred Haise e os diretores de voo Gene Kranz e Glynn Lunney relembram a missão de 1970 que quase terminou em desastre e o trabalho em equipe que levou a tripulação de volta para casa.',
      ),
      ru(
        'Астронавты «Аполлона-13» Джим Ловелл и Фред Хейз и руководители полётов Джин Кранц и Глинн Лани вспоминают миссию 1970 года, которая едва не закончилась катастрофой, и командную работу, благодаря которой экипаж вернулся домой.',
      ),
      tr(
        'Apollo 13 astronotları Jim Lovell ve Fred Haise ile uçuş direktörleri Gene Kranz ve Glynn Lunney, neredeyse felaketle sonuçlanan 1970 görevini ve mürettebatı eve getiren ekip çalışmasını anlatıyor.',
      ),
      zh(
        '阿波罗13号宇航员吉姆·洛弗尔和弗雷德·海斯,以及飞行指挥官吉恩·克兰茨和格林·伦尼,回顾了1970年那次险些以灾难收场的任务,以及将机组人员平安带回家的团队协作。',
      ),
    ],
    year: 2020,
    runtimeMinutes: 30,
    director: 'David Anderson',
    genres: ['documentary'],
    attribution:
      '"Apollo 13: Home Safe" — NASA (public domain). Title logo cut out by Mention from NASA\'s official key art for the film.',
    sourceUrl: 'https://commons.wikimedia.org/wiki/File:Apollo_13_-_Home_Safe.webm',
    notes:
      "Public domain: {{PD-NASA}} on the Wikimedia Commons file page (its license review is still pending, NASA's authorship is stated on the page), produced and edited by David Anderson; NASA's YouTube upload of 2020-04-11 is https://www.youtube.com/watch?v=WM8kjDF0IJU. Legal's ending check (2026-12-16): NASA archive photos and footage, no third-party credit. File: the Commons original (1920x1080 VP9). English captions: NASA's manual captions on that upload. All ages: content-based (Oxy editorial).",
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/1/19/Apollo_13_-_Home_Safe.webm',
      mime: 'video/webm',
    },
    subtitles: [nasaCaptions('https://www.youtube.com/watch?v=WM8kjDF0IJU')],
    backdrop: { at: 1337 },
    poster: { at: 447, centerX: 0.3 },
    trailer: { at: 1327, seconds: 12 },
    spokenAudioLanguages: ['en'],
  }),
  {
    slug: '096-scp-short-film',
    // Its title logo: the film's title card at 88 s (the digits 096 over the dark lit corridor), white lettering keyed by luminance, cut out by Mention to a transparent ink of its own colour (CC BY-SA 3.0, as the film).
    logoInk: 'light',
    titleLogos: titleLogo('096-scp-short-film.png', '096', '096 – SCP Short Film', 'adapted'),
    kind: 'short',
    title: '096 – SCP Short Film',
    synopsis: [
      en(
        'After a deadly creature escapes from the SCP Foundation, an inspector interviews the doctor responsible for containing it, and the interview turns into a fight over who is to blame.',
      ),
      es(
        'Tras la fuga de una criatura mortal de la Fundación SCP, un inspector interroga a la doctora responsable de contenerla, y el interrogatorio se convierte en una disputa sobre quién tiene la culpa.',
      ),
      ar(
        'بعد هروب مخلوق قاتل من مؤسسة SCP، يستجوب مفتش الطبيبة المسؤولة عن احتوائه، ويتحوّل الاستجواب إلى صراع حول من يتحمّل اللوم.',
      ),
      bn(
        'SCP ফাউন্ডেশন থেকে এক প্রাণঘাতী প্রাণী পালিয়ে যাওয়ার পর একজন পরিদর্শক সেটিকে আটকে রাখার দায়িত্বে থাকা চিকিৎসকের জিজ্ঞাসাবাদ করেন, আর সেই জিজ্ঞাসাবাদ রূপ নেয় কে দায়ী তা নিয়ে এক লড়াইয়ে।',
      ),
      ca(
        "Després de la fugida d'una criatura mortal de la Fundació SCP, un inspector interroga la doctora responsable de contenir-la, i l'interrogatori es converteix en una disputa sobre de qui és la culpa.",
      ),
      de(
        'Nachdem ein tödliches Wesen aus der SCP Foundation entkommen ist, befragt ein Inspektor die Ärztin, die für seine Eindämmung verantwortlich war, und das Verhör wird zu einem Streit darüber, wer die Schuld trägt.',
      ),
      fr(
        "Après l'évasion d'une créature mortelle de la Fondation SCP, un inspecteur interroge la docteure chargée de la confiner, et l'entretien tourne à l'affrontement sur la question de savoir qui est responsable.",
      ),
      hi(
        'SCP फ़ाउंडेशन से एक जानलेवा जीव के भाग निकलने के बाद एक इंस्पेक्टर उस डॉक्टर से पूछताछ करता है जिस पर उसे क़ाबू में रखने की ज़िम्मेदारी थी, और यह पूछताछ इस झगड़े में बदल जाती है कि दोष किसका है।',
      ),
      id(
        'Setelah makhluk mematikan lolos dari SCP Foundation, seorang inspektur mewawancarai dokter yang bertanggung jawab menahannya, dan wawancara itu berubah menjadi pertengkaran soal siapa yang harus disalahkan.',
      ),
      it(
        "Dopo la fuga di una creatura mortale dalla Fondazione SCP, un ispettore interroga la dottoressa responsabile del suo contenimento, e l'interrogatorio si trasforma in una lite su chi abbia la colpa.",
      ),
      ja(
        'SCP財団から致命的な生物が脱走した後、調査官が収容の責任者である博士に事情聴取を行うが、その聴取は誰に責任があるのかをめぐる争いへと変わっていく。',
      ),
      pt(
        'Depois que uma criatura mortal escapa da Fundação SCP, um inspetor interroga a médica responsável por contê-la, e o interrogatório se transforma em uma briga sobre quem tem a culpa.',
      ),
      ru(
        'После побега смертельно опасного существа из Фонда SCP инспектор допрашивает ответственную за его содержание женщину-врача, и допрос превращается в спор о том, кто виноват.',
      ),
      tr(
        "Ölümcül bir yaratık SCP Vakfı'ndan kaçtıktan sonra bir müfettiş, onu tutmaktan sorumlu doktoru sorguya çeker ve görüşme, kabahatin kimde olduğu konusunda bir kavgaya dönüşür.",
      ),
      zh(
        '一头致命生物从SCP基金会逃脱后,一名调查员询问负责收容它的博士,这场问询逐渐演变成一场关于该由谁担责的争执。',
      ),
    ],
    year: 2020,
    runtimeMinutes: 24,
    director: 'Klay Abele',
    genres: ['horror', 'science-fiction'],
    licenseId: 'CC-BY-SA-3.0',
    ageRating: '16',
    attribution:
      '"096 | SCP Short Film" by Klay Abele (MrKlay), CC BY-SA 3.0 (https://creativecommons.org/licenses/by-sa/3.0/). Based on "SCP-096-1-A" by Dr Dan, SCP Foundation (CC BY-SA 3.0). Source: https://www.youtube.com/watch?v=MEOZkf4imaM',
    rights: {
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:096_-_SCP_Short_Film.webm',
      licensor: 'Klay Abele (MrKlay)',
      notes:
        'CC BY-SA 3.0, by the film\'s own legal notice: "This video, being derived from this content, is hereby also released under Creative Commons Sharealike 3.0." (validated by Legal on 2026-12-16). The Commons file page and the YouTube upload https://www.youtube.com/watch?v=MEOZkf4imaM tag it CC BY 3.0 (Commons license reviewed 2025-02-07); the film is based on SCP Foundation material (CC BY-SA 3.0), so it is treated as CC BY-SA 3.0, and any edit or dub of it must be too. ShareAlike applies to adaptations: the frames, preview and subtitles Mention makes from it stay under the same license. File: the Commons original (3840x1634 VP9). YouTube\'s auto-dubbed audio tracks are machine dubs, not official, and are not used. Subtitles: the creator\'s own es-ES, pt-PT and zh-CN captions on his upload (kept with the code), then the Commons TimedText pages of the file (Wikimedia Commons contributors, CC BY-SA 4.0). Age 16+: horror and violence; the creator labels it "Mature Audiences Only" (Oxy editorial).',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/2/2f/096_-_SCP_Short_Film.webm',
      mime: 'video/webm',
    },
    subtitles: [
      scp096Captions('es-ES'),
      scp096Captions('pt-PT'),
      scp096Captions('zh-CN'),
      ...commonsTracks(
        SCP_096_COMMONS_FILE,
        'en ar cs de es es-419 fa fr hu id it ja ko nl pl pt pt-br ro ru sr sv th tr vi',
      ),
    ],
    backdrop: { at: 200 },
    poster: { at: 1200, centerX: 0.45 },
    trailer: { at: 103, seconds: 14 },
    intro: { startSec: 0, endSec: 96.24 },
    spokenAudioLanguages: ['en'],
  },
  {
    slug: 'meridian',
    // Its title logo: the MERIDIAN title card at 23.5–27 s (cream lettering over the archival street shot), keyed by Mention to a transparent ink of its own colour from a clean plate of the same static shot (CC BY 4.0, as the film). The film's end titles carry a Netflix wordmark, which no cover, preview or logo of Mention's shows.
    logoInk: 'light',
    titleLogos: titleLogo('meridian.png', 'Meridian', 'Meridian', 'adapted'),
    kind: 'short',
    title: 'Meridian',
    synopsis: [
      en(
        'Los Angeles, 1947. Three men have vanished from the same stretch of coast road above El Matador Beach, and two detectives go over the case in the squad room before one of them goes out to see the road for himself. A noir mystery shot in 4K HDR by Virgin Soil Pictures and released by Netflix as open content, with its production materials.',
      ),
      es(
        'Los Ángeles, 1947. Tres hombres han desaparecido del mismo tramo de la carretera de la costa, sobre la playa de El Matador, y dos detectives repasan el caso en la comisaría antes de que uno de ellos salga a ver la carretera con sus propios ojos. Un misterio noir rodado en 4K HDR por Virgin Soil Pictures y publicado por Netflix como contenido abierto, junto con sus materiales de producción.',
      ),
      ar(
        'لوس أنجلوس، 1947. اختفى ثلاثة رجال من المقطع نفسه من طريق الساحل المطلّ على شاطئ إل ماتادور، ويراجع محققان القضية في مركز الشرطة قبل أن يخرج أحدهما ليرى الطريق بنفسه. لغز نوار مصوَّر بتقنية 4K HDR من Virgin Soil Pictures، وأطلقته نتفليكس كمحتوى مفتوح مع مواد إنتاجه.',
      ),
      bn(
        'লস অ্যাঞ্জেলেস, 1947। এল ম্যাটাডোর সৈকতের ওপরের উপকূলীয় সড়কের একই অংশ থেকে তিন ব্যক্তি নিখোঁজ হয়েছেন, আর দুই গোয়েন্দা থানায় বসে মামলাটি খতিয়ে দেখেন, তারপর তাঁদের একজন নিজের চোখে সড়কটি দেখতে বেরিয়ে পড়েন। Virgin Soil Pictures-এর 4K HDR-এ ধারণ করা একটি নোয়ার রহস্য, যা নেটফ্লিক্স তার প্রযোজনা-সামগ্রীসহ উন্মুক্ত কনটেন্ট হিসেবে প্রকাশ করেছে।',
      ),
      ca(
        "Los Angeles, 1947. Tres homes han desaparegut del mateix tram de la carretera de la costa, sobre la platja d'El Matador, i dos detectius repassen el cas a la comissaria abans que un d'ells surti a veure la carretera amb els seus propis ulls. Un misteri noir rodat en 4K HDR per Virgin Soil Pictures i publicat per Netflix com a contingut obert, juntament amb els seus materials de producció.",
      ),
      de(
        'Los Angeles, 1947. Drei Männer sind von demselben Abschnitt der Küstenstraße oberhalb des El Matador Beach verschwunden, und zwei Detectives gehen den Fall im Revier durch, bevor einer von ihnen losfährt, um sich die Straße selbst anzusehen. Ein Noir-Mystery-Film, gedreht in 4K HDR von Virgin Soil Pictures und von Netflix samt seinen Produktionsmaterialien als offener Inhalt veröffentlicht.',
      ),
      fr(
        "Los Angeles, 1947. Trois hommes ont disparu du même tronçon de la route côtière qui surplombe la plage d'El Matador, et deux détectives reprennent l'affaire dans la salle de brigade avant que l'un d'eux n'aille voir la route de ses propres yeux. Un mystère noir tourné en 4K HDR par Virgin Soil Pictures et publié par Netflix en tant que contenu ouvert, avec ses matériaux de production.",
      ),
      hi(
        'लॉस एंजिल्स, 1947। एल मैटाडोर बीच के ऊपर तटीय सड़क के एक ही हिस्से से तीन आदमी लापता हो गए हैं, और दो जासूस थाने में मामले की पड़ताल करते हैं, फिर उनमें से एक सड़क को अपनी आँखों से देखने निकल पड़ता है। Virgin Soil Pictures द्वारा 4K HDR में फ़िल्माया गया एक नॉयर रहस्य, जिसे नेटफ़्लिक्स ने इसकी निर्माण सामग्री के साथ खुली सामग्री के रूप में जारी किया है।',
      ),
      id(
        'Los Angeles, 1947. Tiga pria menghilang dari ruas jalan pesisir yang sama di atas Pantai El Matador, dan dua detektif membahas kasus itu di kantor polisi sebelum salah satunya pergi melihat sendiri jalan tersebut. Misteri noir yang difilmkan dalam 4K HDR oleh Virgin Soil Pictures dan dirilis Netflix sebagai konten terbuka, beserta materi produksinya.',
      ),
      it(
        'Los Angeles, 1947. Tre uomini sono scomparsi dallo stesso tratto della strada costiera sopra la spiaggia di El Matador, e due detective ripassano il caso nella sala della squadra prima che uno dei due esca a vedere la strada con i propri occhi. Un giallo noir girato in 4K HDR da Virgin Soil Pictures e pubblicato da Netflix come contenuto aperto, insieme ai suoi materiali di produzione.',
      ),
      ja(
        '1947年、ロサンゼルス。エル・マタドール・ビーチを見下ろす海岸沿いの道の同じ区間で、三人の男が姿を消した。二人の刑事が署の部屋で事件を検討し、やがてそのうちの一人が自分の目で道を確かめに出かける。ヴァージン・ソイル・ピクチャーズが4K HDRで撮影したノワール・ミステリーで、Netflixが制作素材とともにオープンコンテンツとして公開した。',
      ),
      pt(
        'Los Angeles, 1947. Três homens desapareceram do mesmo trecho da estrada costeira acima da praia de El Matador, e dois detetives analisam o caso na sala da delegacia antes que um deles saia para ver a estrada com os próprios olhos. Um mistério noir filmado em 4K HDR pela Virgin Soil Pictures e lançado pela Netflix como conteúdo aberto, com seus materiais de produção.',
      ),
      ru(
        'Лос-Анджелес, 1947 год. Трое мужчин пропали на одном и том же участке прибрежной дороги над пляжем Эль-Матадор, и двое детективов разбирают дело в полицейском участке, прежде чем один из них отправляется посмотреть на дорогу собственными глазами. Детективная загадка в стиле нуар, снятая в 4K HDR студией Virgin Soil Pictures и выпущенная Netflix как открытый контент вместе с производственными материалами.',
      ),
      tr(
        "Los Angeles, 1947. Üç adam, El Matador Plajı'nın üzerindeki sahil yolunun aynı kesiminden kayboldu; iki dedektif, içlerinden biri yolu kendi gözleriyle görmeye çıkmadan önce davayı karakolda gözden geçirir. Virgin Soil Pictures tarafından 4K HDR olarak çekilen ve Netflix tarafından üretim materyalleriyle birlikte açık içerik olarak yayımlanan bir kara film gizemi.",
      ),
      zh(
        '1947年的洛杉矶。三名男子相继在俯瞰埃尔马塔多海滩的同一段海岸公路上离奇失踪,两名侦探在警局办公室里梳理案情,随后其中一人亲自出门去查看那条公路。这是一部由Virgin Soil Pictures以4K HDR拍摄的黑色悬疑短片,由Netflix连同制作素材一起作为开放内容发布。',
      ),
    ],
    year: 2016,
    runtimeMinutes: 12,
    director: 'Curtis Clark',
    genres: ['mystery', 'drama'],
    licenseId: 'CC-BY-4.0',
    ageRating: '13',
    attribution: `Meridian (2016) © Netflix, Inc., CC BY 4.0. Converted to SDR by Oxy. ${RE_ENCODED}`,
    rights: {
      sourceUrl: 'https://sites.google.com/netflix.com/opencontent',
      licensor: 'Netflix, Inc.',
      notes:
        'CC BY 4.0: Netflix Open Content ("Our open source content is available under the Creative Commons Attribution 4.0 International Public License") and the license file beside the masters (https://s3.amazonaws.com/download.opencontent.netflix.com/Meridian/). Produced by Virgin Soil Pictures, directed by Curtis Clark (end titles; © 2016 Virgin Soil Pictures, Inc.). Attribution: "Meridian (2016) © Netflix, Inc., CC BY 4.0" linked to https://creativecommons.org/licenses/by/4.0/, with the note "Converted to SDR by Oxy". File: the 4K HDR MP4 (https://s3.amazonaws.com/download.opencontent.netflix.com/Meridian/Meridian_UHD4k5994_HDR_P3PQ.mp4: H.264, 3840x2160, 59.94 fps, no audio stream, untagged but PQ / P3), tone mapped by the seed to an SDR BT.709 master at 1920x1080 and the same frame rate (the one-shot seed run is bound to 55 minutes, which a 4K HDR encode cannot keep). Sound: the official English stereo (Lt/Rt) mix of the DCP, 24-bit 48 kHz PCM, 718.94 s as the picture (MER_SHR_C_EN-XX_US-NR_51_LTRT_UHD_20160913_OV_01_EN_20_B.mxf); no other language is published as a separate track. Subtitles: Netflix\'s EBU STL files (https://s3.amazonaws.com/download.opencontent.netflix.com/Meridian/subtitles/STL/) converted to WebVTT (ISO 6937 text, 25 fps time codes): English SDH (Meridian_en_CC.stl), Danish (Meridian_da_SUBS.stl) and Swahili (Meridian_sv_SUBS.stl: named "sv", its text is Kiswahili). Artwork: frames of the film (backdrop 388 s, poster 448 s, preview 196 s), no AI imagery; its logo is the film\'s own title card, cut out by Mention. The end titles show Netflix, Sony, RED, FotoKem, Dolby and Rohde & Schwarz marks: no frame, preview or logo of Mention\'s shows them, and nothing implies Netflix endorses Mention. Age 13+: a noir mystery with menace, smoking and a drawn gun, no gore (Oxy editorial).',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://s3.amazonaws.com/download.opencontent.netflix.com/Meridian/Meridian_UHD4k5994_HDR_P3PQ.mp4',
      mime: 'video/mp4',
      master: true,
      audioLayout: 'stereo',
      audioUrl:
        'https://s3.amazonaws.com/download.opencontent.netflix.com/Meridian/MER_SHR_C_EN-XX_US-NR_51_LTRT_UHD_20160913_OV/MER_SHR_C_EN-XX_US-NR_51_LTRT_UHD_20160913_OV/MER_SHR_C_EN-XX_US-NR_51_LTRT_UHD_20160913_OV_01_EN_20_B.mxf',
    },
    hdr: {
      transfer: 'smpte2084',
      primaries: 'smpte432',
      matrix: 'bt2020nc',
      height: 1080,
      tonemap: 'hable',
    },
    subtitles: [
      meridianCaptions('en', 'English (SDH)'),
      meridianCaptions('da', languageName('da')),
      meridianCaptions('sw', languageName('sw')),
    ],
    backdrop: { at: 388 },
    poster: { at: 448 },
    trailer: { at: 196, seconds: 14 },
    spokenAudioLanguages: ['en'],
  },
  {
    // Its title logo: the film's own opening title card (0:03.5, white lettering on black, no logo of any organisation), keyed by luminance to a transparent white ink. White ink -> logoInk 'light'.
    slug: 'historias-de-conocimiento-libre',
    logoInk: 'light',
    kind: 'short',
    title: 'Historias de conocimiento libre',
    synopsis: [
      es(
        'Un microdocumental sobre la comunidad de Wikimedia Chile, que celebra sus 15 años junto a los 25 de Wikipedia. Voluntarios, editores y aliados cuentan cómo construyen y comparten el conocimiento libre desde Chile y el resto de Latinoamérica.',
      ),
      en(
        "A short documentary about the Wikimedia Chile community, celebrating its 15 years alongside Wikipedia's 25. Volunteers, editors and partners tell how they build and share free knowledge from Chile and across Latin America.",
      ),
      ca(
        "Un microdocumental sobre la comunitat de Wikimedia Xile, que celebra els seus 15 anys juntament amb els 25 de la Viquipèdia. Voluntaris, editors i aliats expliquen com construeixen i comparteixen el coneixement lliure des de Xile i la resta de l'Amèrica Llatina.",
      ),
      fr(
        "Un court documentaire sur la communauté de Wikimedia Chili, qui fête ses 15 ans en même temps que les 25 ans de Wikipédia. Bénévoles, contributeurs et partenaires racontent comment ils construisent et partagent le savoir libre depuis le Chili et toute l'Amérique latine.",
      ),
      de(
        'Ein kurzer Dokumentarfilm über die Community von Wikimedia Chile, die ihr 15-jähriges Bestehen zusammen mit dem 25. Geburtstag von Wikipedia feiert. Freiwillige, Autorinnen, Autoren und Partner erzählen, wie sie freies Wissen in Chile und ganz Lateinamerika aufbauen und teilen.',
      ),
      it(
        "Un breve documentario sulla comunità di Wikimedia Cile, che festeggia i suoi 15 anni insieme ai 25 di Wikipedia. Volontari, contributori e partner raccontano come costruiscono e condividono la conoscenza libera dal Cile e da tutta l'America Latina.",
      ),
      pt(
        'Um microdocumentário sobre a comunidade da Wikimedia Chile, que celebra os seus 15 anos junto com os 25 da Wikipédia. Voluntários, editores e parceiros contam como constroem e partilham o conhecimento livre a partir do Chile e de toda a América Latina.',
      ),
      id(
        'Film dokumenter pendek tentang komunitas Wikimedia Chile, yang merayakan ulang tahunnya ke-15 bersamaan dengan ulang tahun ke-25 Wikipedia. Para relawan, penyunting, dan mitra bercerita bagaimana mereka membangun dan berbagi pengetahuan bebas dari Chile dan seluruh Amerika Latin.',
      ),
      tr(
        "Wikimedia Şili topluluğunu anlatan kısa bir belgesel: topluluk, Wikipedia'nın 25. yılıyla birlikte kendi 15. yılını kutluyor. Gönüllüler, editörler ve paydaşlar, Şili'den ve tüm Latin Amerika'dan özgür bilgiyi nasıl inşa edip paylaştıklarını anlatıyor.",
      ),
      ru(
        'Короткий документальный фильм о сообществе «Викимедиа Чили», которое отмечает своё 15-летие вместе с 25-летием Википедии. Волонтёры, редакторы и партнёры рассказывают, как они создают и распространяют свободные знания в Чили и по всей Латинской Америке.',
      ),
      ar(
        'فيلم وثائقي قصير عن مجتمع ويكيميديا تشيلي، الذي يحتفل بمرور 15 عامًا على تأسيسه بالتزامن مع مرور 25 عامًا على ويكيبيديا. يروي المتطوعون والمحررون والشركاء كيف يبنون المعرفة الحرة ويتشاركونها من تشيلي وسائر أنحاء أمريكا اللاتينية.',
      ),
      hi(
        'विकिमीडियಾ चिली समुदाय पर एक लघु वृत्तचित्र, जो विकिपीडिया के 25 साल के साथ अपनी 15वीं वर्षगांठ मन रहा है। स्वयंसेवक, संपादक और सहयोगी बताते हैं कि वे चिली और पूरे लैटिन अमेरिका से मुक्त ज्ञान को कैसे बनाते और साझा करते हैं।',
      ),
      bn(
        'উইকিমিডিয়া চিলি সম্প্রদায় নিয়ে একটি স্বল্পদৈর্ঘ্য তথ্যচিত্র, যারা উইকিপিডিয়ার ২৫ বছরের সঙ্গে নিজেদের ১৫ বছর পূর্তি উদ্‌যাপন করছে। স্বেচ্ছাসেবক, সম্পাদক ও সহযোগীরা বলেন, চিলি ও গোটা লাতিন আমেরিকা থেকে তাঁরা কীভাবে মুক্ত জ্ঞান গড়ে তোলেন ও ছড়িয়ে দেন।',
      ),
      ja(
        'ウィキペディアの25周年とともに設立15周年を迎えるウィキメディア・チリのコミュニティを描いた短編ドキュメンタリー。ボランティアや編集者、協力団体が、チリとラテンアメリカ各地から自由な知識を育て、分かち合ってきた歩みを語る。',
      ),
      zh(
        '一部关于维基媒体智利社群的微型纪录片,在维基百科25周年之际庆祝该社群成立15周年。志愿者、编辑和合作伙伴讲述他们如何从智利乃至整个拉丁美洲建设并分享自由知识。',
      ),
    ],
    year: 2026,
    runtimeMinutes: 13,
    director: 'Carlos Valdés, Michelle Collipal y Katherine Bahamondes',
    genres: ['documentary'],
    licenseId: 'CC-BY-SA-4.0',
    attribution:
      'Historias de conocimiento libre (2026), Carlos Valdés, Michelle Collipal y Katherine Bahamondes para Wikimedia Chile, CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/). Re-encoded for streaming, with frames and a preview cut by Mention.',
    rights: {
      sourceUrl:
        'https://commons.wikimedia.org/wiki/File:Historias_de_conocimiento_libre_(sin_m%C3%BAsica_ni_subt%C3%ADtulos).webm',
      licensor: 'Wikimedia Chile',
      notes:
        "CC BY-SA 4.0: Wikimedia Commons file https://commons.wikimedia.org/wiki/File:Historias_de_conocimiento_libre_(sin_música_ni_subtítulos).webm (Wikimedia Chile, 2026). Source file: the official Commons version without third-party music or burned-in subtitles. File: Wikimedia's 1080p VP9 transcode (video/webm) as with other catalog films. Audio stream has no language tag; the seed remuxes it losslessly to an MP4 with language=spa. Spoken in Spanish. Artwork: poster at 90 s (man reading a newspaper in a library), backdrop at 52 s (national library reading room), preview from 50 s, 14 s. Legal approved 2026-12-18.",
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: `https://upload.wikimedia.org/wikipedia/commons/transcoded/4/4a/Historias_de_conocimiento_libre_%28sin_m%C3%BAsica_ni_subt%C3%ADtulos%29.webm/Historias_de_conocimiento_libre_%28sin_m%C3%BAsica_ni_subt%C3%ADtulos%29.webm.1080p.vp9.webm`,
      mime: 'video/webm',
      audioLanguage: 'es',
    },
    titleLogos: [
      {
        language: 'es',
        asset: 'historias-de-conocimiento-libre.png',
        title: 'Historias de conocimiento libre',
        alt: 'Historias de conocimiento libre',
        source: 'adapted',
        original: true,
      },
    ],
    backdrop: { at: 52 },
    poster: { at: 90, centerX: 0.35 },
    trailer: { at: 50, seconds: 14 },
    spokenAudioLanguages: ['es'],
  },
  {
    slug: 'atormentados',
    kind: 'short',
    title: 'Atormentados',
    synopsis: [
      es(
        'Tres amigos hambrientos se quedan atrapados en plena tormenta a medianoche. Un corto animado mexicano que combina animación 2D y 3D, con mucho humor y un ambiente de noche lluviosa.',
      ),
      en(
        'Three hungry friends find themselves stranded in the middle of a storm at midnight. A Mexican animated short that mixes 2D and 3D animation, full of humour and rainy-night atmosphere.',
      ),
      ca(
        "Tres amics afamats es queden atrapats en plena tempesta a mitjanit. Un curt animat mexicà que combina animació 2D i 3D, amb molt d'humor i un ambient de nit plujosa.",
      ),
      fr(
        "Trois amis affamés se retrouvent coincés en pleine tempête à minuit. Un court métrage d'animation mexicain mêlant 2D et 3D, plein d'humour et d'une atmosphère de nuit pluvieuse.",
      ),
      de(
        'Drei hungrige Freunde sitzen um Mitternacht mitten in einem Gewitter fest. Ein mexikanischer animierter Kurzfilm, der 2D- und 3D-Animation verbindet, voller Humor und Regen-Nacht-Stimmung.',
      ),
      it(
        "Tre amici affamati restano bloccati in piena tempesta a mezzanotte. Un cortometraggio d'animazione messicano che mescola animazione 2D e 3D, ricco di umorismo e atmosfere di notte piovosa.",
      ),
      pt(
        'Três amigos esfomeados ficam presos no meio de uma tempestade à meia-noite. Uma curta-metragem de animação mexicana que mistura animação 2D e 3D, cheia de humor e com um ambiente de noite chuvosa.',
      ),
      id(
        'Tiga sahabat yang kelaparan terjebak di tengah badai pada tengah malam. Film pendek animasi Meksiko yang memadukan animasi 2D dan 3D, penuh humor dengan suasana malam berhujan.',
      ),
      tr(
        'Karnı aç üç arkadaş, gece yarısı bir fırtınanın ortasında mahsur kalır. 2D ve 3D animasyonu birleştiren, mizah dolu ve yağmurlu gece atmosferine sahip Meksika yapımı bir kısa animasyon filmi.',
      ),
      ru(
        'Трое голодных друзей застревают посреди грозы в полночь. Мексиканский анимационный короткометражный фильм, сочетающий 2D- и 3D-анимацию, полный юмора и атмосферы дождливой ночи.',
      ),
      ar(
        'ثلاثة أصدقاء جائعين يجدون أنفسهم عالقين وسط عاصفة في منتصف الليل. فيلم رسوم متحركة قصير مكسيكي يمزج بين التحريك ثنائي وثلاثي الأبعاد، مليء بالفكاهة وأجواء الليل الماطر.',
      ),
      hi(
        'तीन भूखे दोस्त आधी रात को तूफ़ान के बीच फँस जाते हैं। 2D और 3D एनिमेशन को मिलाने वाली एक मैक्सिकन एनिमेटेड लघु फ़िल्म, जो हास्य और बरसाती रात के माहौल से भरी है।',
      ),
      bn(
        'ক্ষুধার্ত তিন বন্ধু মাঝরাতে ঝড়ের মধ্যে আটকা পড়ে। 2D ও 3D অ্যানিমেশনের মেলবন্ধনে তৈরি একটি মেক্সিকান অ্যানিমেটেড স্বল্পদৈর্ঘ্য চলচ্চিত্র, যা হাস্যরস আর বৃষ্টিভেজা রাতের আবহে ভরপুর।',
      ),
      ja(
        'お腹をすかせた三人の仲間が、真夜中の嵐の中で立ち往生してしまう。2Dと3Dのアニメーションを融合させたメキシコの短編アニメーションで、ユーモアと雨の夜の雰囲気にあふれている。',
      ),
      zh(
        '三个饥肠辘辘的朋友在午夜的暴风雨中被困住。一部融合2D与3D动画的墨西哥动画短片,充满幽默和雨夜氛围。',
      ),
    ],
    year: 2025,
    runtimeMinutes: 4,
    director: 'Renato Rodriguez (Charter)',
    genres: ['animation', 'comedy'],
    licenseId: 'CC-BY-3.0',
    attribution:
      'Atormentados (2025), Renato Rodriguez (Charter), música original de Mario Hernández Elías (Teruteru Soundtrack Studio), CC BY 3.0 (https://creativecommons.org/licenses/by/3.0/). Re-encoded for streaming, with frames and a preview cut by Mention.',
    rights: {
      sourceUrl:
        'https://commons.wikimedia.org/wiki/File:Renato_Rodriguez_-_Atormentados_(2025).ogv',
      licensor: 'Renato Rodriguez (Charter)',
      notes:
        'CC BY 3.0: Wikimedia Commons file https://commons.wikimedia.org/wiki/File:Renato_Rodriguez_-_Atormentados_(2025).ogv (Renato Rodriguez / Charter, 2025). Source: the 1080p VP9/Opus transcode (video/webm, 69 MB); the original .ogv has audio tagged `eng` (wrong) which the seed remuxes losslessly to an MP4 with language=spa. Music: original score by Mario Hernández Elías (Teruteru Soundtrack Studio). Spoken in Spanish. Artwork: poster at 66 s (three friends with umbrellas), backdrop at 150 s (convenience store), preview from 64 s, 14 s. Legal approved 2026-12-18.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: `https://upload.wikimedia.org/wikipedia/commons/transcoded/a/ac/Renato_Rodriguez_-_Atormentados_%282025%29.ogv/Renato_Rodriguez_-_Atormentados_%282025%29.ogv.1080p.vp9.webm`,
      mime: 'video/webm',
      audioLanguage: 'es',
    },
    titleLogos: [
      {
        language: 'es',
        asset: 'atormentados.png',
        title: 'Atormentados',
        alt: 'Atormentados',
        source: 'adapted',
        original: true,
      },
    ],
    backdrop: { at: 150 },
    poster: { at: 66, centerX: 0.5 },
    trailer: { at: 64, seconds: 14 },
    spokenAudioLanguages: ['es'],
  },
  // ─── International batch 1 ───────────────────────────────────────────────
  {
    slug: 'ada-and-zangemann',
    // Its title logo: yellow hand-drawn "ADA & ZANGEMANN" cut from the opening title card at 5.0 s,
    // NO FSFE logo. WCAG contrast on white = 1.32, on dark = 13.26 → light.
    logoInk: 'light',
    titleLogos: [
      {
        language: 'de',
        title: 'Ada & Zangemann',
        alt: 'Ada & Zangemann',
        source: 'adapted',
        original: true,
        asset: 'ada-and-zangemann.png',
      },
    ],
    kind: 'short',
    title: 'Ada & Zangemann',
    synopsis: [
      en(
        'Curious young Ada loves tinkering with gadgets. When famous inventor Zangemann remotely locks down every device he sold — from skateboards to ice cream machines — Ada and her friends team up to learn how software works and reclaim control over their tools.',
      ),
      es(
        'Ada es una niña curiosa a la que le encanta trastear con aparatos. Cuando el famoso inventor Zangemann bloquea a distancia todos los dispositivos que vendió —desde monopatines hasta máquinas de helado—, Ada y sus amigos aprenden cómo funciona el software para recuperar el control de sus herramientas.',
      ),
      ar(
        'تحب الطفلة الفضولية آدا استكشاف الأجهزة وإصلاحها. وعندما يقوم المخترع الشهير زانغمان بقفل جميع الأجهزة التي باعها عن بُعد — من ألواح التزلج إلى آلات المثلجات — تتعاون آدا وأصدقاؤها لتعلّم كيفية عمل البرمجيات واستعادة السيطرة على أدواتهم.',
      ),
      bn(
        'কৌতূহলী ছোট্ট আদা নানা যন্ত্রপাতি নিয়ে পরীক্ষা-নিরীক্ষা করতে ভালোবাসে। বিখ্যাত উদ্ভাবক জাঙ্গেমান যখন দূর থেকে তার বিক্রি করা সব যন্ত্র—স্কেটবোর্ড থেকে আইসক্রিম মেশিন পর্যন্ত—বন্ধ করে দেয়, তখন আদা ও তার বন্ধুরা মিলে সফটওয়্যার কীভাবে কাজ করে তা শেখে এবং নিজেদের যন্ত্রের নিয়ন্ত্রণ ফিরিয়ে আনে।',
      ),
      ca(
        "L'Ada és una nena curiosa a qui encanta remenar aparells. Quan el famós inventor Zangemann bloqueja a distància tots els dispositius que va vendre —des de monopatins fins a màquines de gelat—, l'Ada i els seus amics aprenen com funciona el programari per recuperar el control de les seves eines.",
      ),
      de(
        'Die neugierige Ada tüftelt gern an Geräten herum. Als der berühmte Erfinder Zangemann alle verkauften Geräte aus der Ferne sperrt — vom Skateboard bis zur Eismaschine —, lernen Ada und ihre Freunde gemeinsam, wie Software funktioniert, und holen sich die Kontrolle über ihre Technik zurück.',
      ),
      fr(
        "Ada, une petite fille curieuse, adore bricoler des appareils. Lorsque le célèbre inventeur Zangemann verrouille à distance tous les objets qu'il a vendus — des skateboards aux machines à glace —, Ada et ses amis apprennent comment fonctionnent les logiciels pour reprendre le contrôle de leurs outils.",
      ),
      hi(
        'जिज्ञासु नन्ही एडा को तरह-तरह के उपकरणों से प्रयोग करना पसंद है। जब मशहूर आविष्कारक ज़ांगेमान दूर से अपने बेचे हुए हर उपकरण—स्केटबोर्ड से लेकर आइसक्रीम मशीन तक—को बंद कर देता है, तो एडा और उसके दोस्त मिलकर सॉफ्टवेयर की कार्यप्रणाली सीखते हैं और अपने उपकरणों पर नियंत्रण वापस पाते हैं।',
      ),
      id(
        'Ada yang penuh rasa ingin tahu gemar mengutak-atik berbagai perangkat. Ketika penemu terkenal Zangemann mengunci dari jarak jauh semua benda yang ia jual — mulai dari papan luncur hingga mesin es krim — Ada dan teman-temannya bekerja sama mempelajari cara kerja perangkat lunak untuk merebut kembali kendali atas alat mereka.',
      ),
      it(
        'La curiosa Ada ama smontare e riparare ogni genere di apparecchi. Quando il celebre inventore Zangemann blocca a distanza tutti i dispositivi che ha venduto — dagli skateboard alle macchine per il gelato —, Ada e i suoi amici imparano come funziona il software per riprendere il controllo dei propri strumenti.',
      ),
      ja(
        '好奇心旺盛な少女アダは、機械をいじるのが大好き。有名な発明家ツァンゲマンが、スケートボードからアイスクリーム製造機まで自分の売った機器をすべて遠隔ロックしてしまったとき、アダと仲間たちはソフトウェアの仕組みを学び、自分たちの道具の自由を取り戻そうと立ち上がる。',
      ),
      pt(
        'A curiosa Ada adora mexer e consertar aparelhos. Quando o famoso inventor Zangemann bloqueia à distância todos os dispositivos que vendeu — de skates a máquinas de sorvete —, Ada e seus amigos se unem para aprender como o software funciona e retomar o controle de suas ferramentas.',
      ),
      ru(
        'Любознательная девочка Ада обожает разбираться в устройствах. Когда знаменитый изобретатель Цангеманн удалённо блокирует всё, что продал — от скейтбордов до автоматов с мороженым, — Ада и её друзья вместе изучают, как устроены программы, чтобы вернуть контроль над своими вещами.',
      ),
      tr(
        'Meraklı küçük Ada, aletlerle uğraşmayı çok sever. Ünlü mucit Zangemann sattığı her cihazı — kaykaylardan dondurma makinelerine kadar — uzaktan kilitlediğinde, Ada ve arkadaşları yazılımların nasıl çalıştığını öğrenip kendi eşyalarının kontrolünü geri almak için bir araya gelir.',
      ),
      zh(
        '充满好奇心的女孩阿达热爱摆弄各种机器。当著名发明家赞格曼远程锁死他售出的所有设备——从滑板到冰淇淋机——阿达和朋友们团结起来学习软件的工作原理，重新夺回对自己工具的掌控权。',
      ),
    ],
    year: 2024,
    runtimeMinutes: 32,
    director: 'Matthias Kirschner, Studio monströös',
    genres: ['animation', 'fantasy'],
    licenseId: 'CC-BY-SA-4.0',
    ageRating: '0',
    attribution:
      '«Ada & Zangemann» © Free Software Foundation Europe (FSFE), Matthias Kirschner, Sandra Brandstätter and Studio monströös, CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/).',
    rights: {
      sourceUrl: 'https://fsfe.org/activities/ada-zangemann/movie.en.html',
      licensor: 'Free Software Foundation Europe (FSFE)',
      notes:
        'Official German original and French dub uploaded by FSFE to Wikimedia Commons under CC BY-SA 4.0; official Italian dub (Dec 2025) published by FSFE on media.fsfe.org under CC BY-SA 4.0. Spanish and Danish dubs are strictly excluded due to conflicting BY-NC-SA tags on FSFE PeerTube.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/2/26/Ada-zangemann-ein-maerchen-ueber-software-skateboards-und-himbeereis.webm',
      mime: 'video/webm',
    },
    // The film's own sound, then the FSFE's official French and Italian dubs.
    // Scene cuts at 77.85 s and 933.21 s match within 14 ms across all 3 tracks (no offset).
    // ada-it.mp4 has 4.74 s of extra end-credit tail past the feature, which ffmpeg trims automatically.
    audioTracks: [
      { language: 'de', label: 'Deutsch', kind: 'original' },
      {
        language: 'fr',
        label: 'Français',
        kind: 'dub',
        url: 'https://upload.wikimedia.org/wikipedia/commons/0/00/Ada-zangemann-un-conte-sur-les-logiciels-le-skateboard-et-la-glace-%C3%A0-la-framboise.webm',
        official: true,
        credit: 'French dub: official, Free Software Foundation Europe (FSFE)',
        creditUrl:
          'https://commons.wikimedia.org/wiki/File:Ada-zangemann-un-conte-sur-les-logiciels-le-skateboard-et-la-glace-%C3%A0-la-framboise.webm',
        license: CC_BY_SA_4_0,
      },
      {
        language: 'it',
        label: 'Italiano',
        kind: 'dub',
        url: 'https://media.fsfe.org/static/streaming-playlists/hls/de35f573-7628-4cbd-8031-c09d2dc5155d/ef157caa-aae0-42cd-a7e0-ab4980087166-1080-fragmented.mp4',
        official: true,
        credit: 'Italian dub (Dec 2025): official, Free Software Foundation Europe (FSFE)',
        creditUrl: 'https://media.fsfe.org/w/truAn16kstE9qiv6sKJGDt',
        license: CC_BY_SA_4_0,
      },
    ],
    subtitles: [
      // 25 clean WebVTT tracks from official FSFE PeerTube DE upload, CC BY-SA 4.0.
      // tr and hu excluded ( >50% untranslated English).
      {
        language: 'de',
        label: 'Deutsch',
        source: 'url',
        url: 'https://media.fsfe.org/lazy-static/video-captions/aec83750-a354-41a3-8b74-44781e64152c-de.vtt',
        credit: 'Free Software Foundation Europe (FSFE) translators',
        creditUrl: 'https://media.fsfe.org/w/aw4EHJYVBSQGHPS22xXBG2',
        license: CC_BY_SA_4_0,
      },
      {
        language: 'fr',
        label: 'Français',
        source: 'url',
        url: 'https://media.fsfe.org/lazy-static/video-captions/19245bfa-d6f6-4919-95f6-a3461cde3bd6-fr.vtt',
        credit: 'Free Software Foundation Europe (FSFE) translators',
        creditUrl: 'https://media.fsfe.org/w/aw4EHJYVBSQGHPS22xXBG2',
        license: CC_BY_SA_4_0,
      },
      {
        language: 'it',
        label: 'Italiano',
        source: 'url',
        url: 'https://media.fsfe.org/lazy-static/video-captions/cbe1a1e6-4eb1-41f6-bc9c-638cfbacb651-it.vtt',
        credit: 'Free Software Foundation Europe (FSFE) translators',
        creditUrl: 'https://media.fsfe.org/w/aw4EHJYVBSQGHPS22xXBG2',
        license: CC_BY_SA_4_0,
      },
      {
        language: 'en',
        label: 'English',
        source: 'url',
        url: 'https://media.fsfe.org/lazy-static/video-captions/95b7a711-f937-4e4e-978e-e9b1ba7c41d6-en.vtt',
        credit: 'Free Software Foundation Europe (FSFE) translators',
        creditUrl: 'https://media.fsfe.org/w/aw4EHJYVBSQGHPS22xXBG2',
        license: CC_BY_SA_4_0,
      },
      {
        language: 'es',
        label: 'Español',
        source: 'url',
        url: 'https://media.fsfe.org/lazy-static/video-captions/d19b9d8b-3afc-488b-91e6-09d99f209e80-es.vtt',
        credit: 'Free Software Foundation Europe (FSFE) translators',
        creditUrl: 'https://media.fsfe.org/w/aw4EHJYVBSQGHPS22xXBG2',
        license: CC_BY_SA_4_0,
      },
      {
        language: 'ca',
        label: 'Català',
        source: 'url',
        url: 'https://media.fsfe.org/lazy-static/video-captions/c69a16e1-626a-461e-977c-544f518a6166-ca.vtt',
        credit: 'Free Software Foundation Europe (FSFE) translators',
        creditUrl: 'https://media.fsfe.org/w/aw4EHJYVBSQGHPS22xXBG2',
        license: CC_BY_SA_4_0,
      },
      {
        language: 'pt',
        label: 'Português',
        source: 'url',
        url: 'https://media.fsfe.org/lazy-static/video-captions/01f687e3-a543-4953-9458-26a3021a1c1a-pt.vtt',
        credit: 'Free Software Foundation Europe (FSFE) translators',
        creditUrl: 'https://media.fsfe.org/w/aw4EHJYVBSQGHPS22xXBG2',
        license: CC_BY_SA_4_0,
      },
      {
        language: 'ar',
        label: 'العربية',
        source: 'url',
        url: 'https://media.fsfe.org/lazy-static/video-captions/742b3fe3-2bff-4336-bb39-e4ede2e0fbac-ar.vtt',
        credit: 'Free Software Foundation Europe (FSFE) translators',
        creditUrl: 'https://media.fsfe.org/w/aw4EHJYVBSQGHPS22xXBG2',
        license: CC_BY_SA_4_0,
      },
      {
        language: 'hi',
        label: 'हिनदी',
        source: 'url',
        url: 'https://media.fsfe.org/lazy-static/video-captions/656d7325-9dc5-4bf6-8095-1396e9ca1e97-hi.vtt',
        credit: 'Free Software Foundation Europe (FSFE) translators',
        creditUrl: 'https://media.fsfe.org/w/aw4EHJYVBSQGHPS22xXBG2',
        license: CC_BY_SA_4_0,
      },
      {
        language: 'id',
        label: 'Bahasa Indonesia',
        source: 'url',
        url: 'https://media.fsfe.org/lazy-static/video-captions/792f50ab-73c8-47be-b8c0-931ab7078d36-id.vtt',
        credit: 'Free Software Foundation Europe (FSFE) translators',
        creditUrl: 'https://media.fsfe.org/w/aw4EHJYVBSQGHPS22xXBG2',
        license: CC_BY_SA_4_0,
      },
      {
        language: 'ja',
        label: '日本語',
        source: 'url',
        url: 'https://media.fsfe.org/lazy-static/video-captions/2703d7a5-626f-451a-9505-f1d8c3f5b848-ja.vtt',
        credit: 'Free Software Foundation Europe (FSFE) translators',
        creditUrl: 'https://media.fsfe.org/w/aw4EHJYVBSQGHPS22xXBG2',
        license: CC_BY_SA_4_0,
      },
      {
        language: 'ru',
        label: 'Русский',
        source: 'url',
        url: 'https://media.fsfe.org/lazy-static/video-captions/8ce43f69-56d5-4603-a32c-e7a4f75a47df-ru.vtt',
        credit: 'Free Software Foundation Europe (FSFE) translators',
        creditUrl: 'https://media.fsfe.org/w/aw4EHJYVBSQGHPS22xXBG2',
        license: CC_BY_SA_4_0,
      },
      {
        language: 'zh-Hans',
        label: '简体中文',
        source: 'url',
        url: 'https://media.fsfe.org/lazy-static/video-captions/45960054-61e0-4b1c-aeeb-84ddc7b402f1-zh-Hans.vtt',
        credit: 'Free Software Foundation Europe (FSFE) translators',
        creditUrl: 'https://media.fsfe.org/w/aw4EHJYVBSQGHPS22xXBG2',
        license: CC_BY_SA_4_0,
      },
      {
        language: 'nl',
        label: 'Nederlands',
        source: 'url',
        url: 'https://media.fsfe.org/lazy-static/video-captions/15be338c-8773-4ca3-a070-3b055e25bfdb-nl.vtt',
        credit: 'Free Software Foundation Europe (FSFE) translators',
        creditUrl: 'https://media.fsfe.org/w/aw4EHJYVBSQGHPS22xXBG2',
        license: CC_BY_SA_4_0,
      },
      {
        language: 'pl',
        label: 'Polski',
        source: 'url',
        url: 'https://media.fsfe.org/lazy-static/video-captions/ab438780-7aa6-43a4-8fab-14e59b97a98b-pl.vtt',
        credit: 'Free Software Foundation Europe (FSFE) translators',
        creditUrl: 'https://media.fsfe.org/w/aw4EHJYVBSQGHPS22xXBG2',
        license: CC_BY_SA_4_0,
      },
      {
        language: 'uk',
        label: 'Українська',
        source: 'url',
        url: 'https://media.fsfe.org/lazy-static/video-captions/3760a780-218a-4d8f-a07c-2f076089f863-uk.vtt',
        credit: 'Free Software Foundation Europe (FSFE) translators',
        creditUrl: 'https://media.fsfe.org/w/aw4EHJYVBSQGHPS22xXBG2',
        license: CC_BY_SA_4_0,
      },
      {
        language: 'ko',
        label: '한국어',
        source: 'url',
        url: 'https://media.fsfe.org/lazy-static/video-captions/b2a1b7db-6c73-4f18-9c0c-27d46b2eb348-ko.vtt',
        credit: 'Free Software Foundation Europe (FSFE) translators',
        creditUrl: 'https://media.fsfe.org/w/aw4EHJYVBSQGHPS22xXBG2',
        license: CC_BY_SA_4_0,
      },
      {
        language: 'sv',
        label: 'Svenska',
        source: 'url',
        url: 'https://media.fsfe.org/lazy-static/video-captions/cfb339e5-c7ff-4792-a2dc-2c1251779534-sv.vtt',
        credit: 'Free Software Foundation Europe (FSFE) translators',
        creditUrl: 'https://media.fsfe.org/w/aw4EHJYVBSQGHPS22xXBG2',
        license: CC_BY_SA_4_0,
      },
      {
        language: 'el',
        label: 'Ελληνικά',
        source: 'url',
        url: 'https://media.fsfe.org/lazy-static/video-captions/8d9b3044-7fe2-4228-bad8-ba4de82e807f-el.vtt',
        credit: 'Free Software Foundation Europe (FSFE) translators',
        creditUrl: 'https://media.fsfe.org/w/aw4EHJYVBSQGHPS22xXBG2',
        license: CC_BY_SA_4_0,
      },
      {
        language: 'cs',
        label: 'Čeština',
        source: 'url',
        url: 'https://media.fsfe.org/lazy-static/video-captions/1e3e1e07-b480-4053-8535-7e5da6bb903b-cs.vtt',
        credit: 'Free Software Foundation Europe (FSFE) translators',
        creditUrl: 'https://media.fsfe.org/w/aw4EHJYVBSQGHPS22xXBG2',
        license: CC_BY_SA_4_0,
      },
      {
        language: 'da',
        label: 'Dansk',
        source: 'url',
        url: 'https://media.fsfe.org/lazy-static/video-captions/3304eb8c-a5a4-44e2-a8bd-58056ba2d061-da.vtt',
        credit: 'Free Software Foundation Europe (FSFE) translators',
        creditUrl: 'https://media.fsfe.org/w/aw4EHJYVBSQGHPS22xXBG2',
        license: CC_BY_SA_4_0,
      },
      {
        language: 'fi',
        label: 'Suomi',
        source: 'url',
        url: 'https://media.fsfe.org/lazy-static/video-captions/d165159a-fd20-4f63-a3e0-7b21b62790fb-fi.vtt',
        credit: 'Free Software Foundation Europe (FSFE) translators',
        creditUrl: 'https://media.fsfe.org/w/aw4EHJYVBSQGHPS22xXBG2',
        license: CC_BY_SA_4_0,
      },
      {
        language: 'ro',
        label: 'Română',
        source: 'url',
        url: 'https://media.fsfe.org/lazy-static/video-captions/77ac9937-6878-401c-adce-75c8e8d80009-ro.vtt',
        credit: 'Free Software Foundation Europe (FSFE) translators',
        creditUrl: 'https://media.fsfe.org/w/aw4EHJYVBSQGHPS22xXBG2',
        license: CC_BY_SA_4_0,
      },
      {
        language: 'fa',
        label: 'فارسی',
        source: 'url',
        url: 'https://media.fsfe.org/lazy-static/video-captions/b09bab29-ec74-45e1-b269-9fa1ab138e40-fa.vtt',
        credit: 'Free Software Foundation Europe (FSFE) translators',
        creditUrl: 'https://media.fsfe.org/w/aw4EHJYVBSQGHPS22xXBG2',
        license: CC_BY_SA_4_0,
      },
      {
        language: 'he',
        label: 'עברית',
        source: 'url',
        url: 'https://media.fsfe.org/lazy-static/video-captions/cac53cda-c1c6-455c-bfb6-6272e51c94ad-he.vtt',
        credit: 'Free Software Foundation Europe (FSFE) translators',
        creditUrl: 'https://media.fsfe.org/w/aw4EHJYVBSQGHPS22xXBG2',
        license: CC_BY_SA_4_0,
      },
    ],
    backdrop: { at: 1210 },
    poster: { at: 860, centerX: 0.5 },
    trailer: { at: 26, seconds: 14 },
    spokenAudioLanguages: ['de', 'fr', 'it'],
  },
  {
    slug: 'because-of-him',
    // Title logos: crisp white Arabic "بسببه" from 20.0 s title card, and white "Because of him"
    // from the same card. light ink.
    logoInk: 'light',
    titleLogos: [
      {
        language: 'ar',
        title: 'بسببه',
        alt: 'Because of Him',
        source: 'adapted',
        original: true,
        asset: 'because-of-him-ar.png',
      },
      {
        language: 'en',
        title: 'Because of Him',
        alt: 'Because of Him',
        source: 'adapted',
        asset: 'because-of-him-en.png',
      },
    ],
    kind: 'short',
    title: 'Because of Him',
    synopsis: [
      en(
        "During a group therapy session, twenty-two-year-old Omar reads aloud a letter addressed to his father, confronting the lasting emotional scars left by discovering his father's betrayal as a child.",
      ),
      es(
        'Durante una sesión de terapia de grupo, Omar, de veintidós años, lee en voz alta una carta dirigida a su padre y se enfrenta a las heridas emocionales que le dejó descubrir su infidelidad de niño.',
      ),
      ar(
        'خلال جلسة علاج جماعي، يقرأ عمر البالغ من العمر اثنتين وعشرين سنة رسالة موجّهة إلى والده بصوت عالٍ، مواجهاً الجراح النفسية العميقة التي خلّفها اكتشافه لخيانة أبيه في طفولته.',
      ),
      bn(
        'একটি দলগত থেরাপি সেশনে বাইশ বছর বয়সী ওমর তার বাবাকে লেখা একটি চিঠি উচ্চৈঃস্বরে পড়ে এবং শৈশবে বাবার বিশ্বাসঘাতকতা জানার পর থেকে বয়ে চলা গভীর মানসিক ক্ষতের মুখোমুখি হয়।',
      ),
      ca(
        "Durant una sessió de teràpia de grup, l'Omar, de vint-i-dos anys, llegeix en veu alta una carta adreçada al seu pare i s'enfronta a les ferides emocionals que li va deixar descobrir la seva infidelitat de petit.",
      ),
      de(
        'In einer Gruppentherapie liest der zweiundzwanzigjährige Omar einen Brief an seinen Vater vor und stellt sich den tiefen seelischen Wunden, die ihm die Entdeckung von dessen Untreue in seiner Kindheit hinterließ.',
      ),
      fr(
        "Lors d'une séance de thérapie de groupe, Omar, vingt-deux ans, lit à voix haute une lettre adressée à son père et affronte les blessures profondes laissées par la découverte de son infidélité dans son enfance.",
      ),
      hi(
        'एक समूह थेरेपी सत्र के दौरान, बाईस वर्षीय उमर अपने पिता को लिखा एक पत्र ज़ोर से पढ़ता है और बचपन में पिता के विश्वासघात का पता चलने से मिले गहरे भावनात्मक घावों का सामना करता है।',
      ),
      id(
        'Dalam sesi terapi kelompok, Omar yang berusia dua puluh dua tahun membacakan surat yang ditujukan kepada ayahnya, menghadapi luka batin mendalam yang tersisa sejak ia mengetahui pengkhianatan sang ayah saat kecil.',
      ),
      it(
        'Durante una seduta di terapia di gruppo, il ventiduenne Omar legge ad alta voce una lettera indirizzata al padre, affrontando le ferite emotive rimaste dalla scoperta del suo tradimento da bambino.',
      ),
      ja(
        'グループセラピーの場で、22歳のオマルは父に宛てた手紙を声に出して読み上げ、幼い頃に父の裏切りを知って以来抱え続けてきた心の傷と向き合う。',
      ),
      pt(
        'Durante uma sessão de terapia em grupo, Omar, de vinte e dois anos, lê em voz alta uma carta dirigida ao pai e enfrenta as marcas emocionais deixadas ao descobrir a traição dele na infância.',
      ),
      ru(
        'Во время сеанса групповой терапии двадцатидвухлетний Омар вслух читает письмо, адресованное отцу, и лицом к лицу сталкивается с душевными ранами, оставшимися после того, как в детстве он узнал о его предательстве.',
      ),
      tr(
        'Bir grup terapisi seansında yirmi iki yaşındaki Ömer, babasına yazdığı mektubu yüksek sesle okuyarak çocukken babasının ihanetini öğrendiğinde ruhunda açılan derin yaralarla yüzleşir.',
      ),
      zh(
        '在一次团体心理治疗中，二十二岁的奥马尔大声朗读了一封写给父亲的信，直面童年时发现父亲背叛后留下的深重情感创伤。',
      ),
    ],
    year: 2021,
    runtimeMinutes: 6,
    director: 'Ali Ayman',
    genres: ['drama'],
    licenseId: 'CC-BY-3.0',
    attribution:
      'Because of Him (2021), Ali Ayman, CC BY 3.0 (https://creativecommons.org/licenses/by/3.0/).',
    rights: {
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:Ali_Ayman_-_Because_of_Him_(2021).webm',
      licensor: 'Ali Ayman',
      notes:
        'Published by author Ali Ayman on Vimeo (https://vimeo.com/581170953) under CC BY 3.0; Wikimedia Commons LicenceReview approved 2022-07-08. End credits verified: original cast and crew only, no third-party music or archival footage.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/0/0a/Ali_Ayman_-_Because_of_Him_%282021%29.webm',
      mime: 'video/webm',
      audioLanguage: 'ar',
    },
    backdrop: { at: 63 },
    poster: { at: 273, centerX: 0.5 },
    trailer: { at: 58, seconds: 12 },
    spokenAudioLanguages: ['ar'],
  },
  {
    slug: 'memoires',
    // Its title logo: hand-drawn white "Memoires" from the opening card at 3.0 s. light ink.
    logoInk: 'light',
    titleLogos: [
      {
        language: 'fr',
        title: 'Mémoires',
        alt: 'Mémoires',
        source: 'adapted',
        original: true,
        asset: 'memoires.png',
      },
    ],
    kind: 'short',
    title: 'Mémoires',
    synopsis: [
      en(
        'Aboard a cramped submarine filled with vintage gauges and keepsakes, a young captain surfaces above a flooded ocean to photograph submerged world landmarks with an instant camera and pin each memory to a wall map.',
      ),
      es(
        'A bordo de un pequeño submarino lleno de viejos manómetros y recuerdos, una joven capitana sale a la superficie de un océano inundado para fotografiar monumentos sumergidos con una cámara instantánea y clavar cada memoria en un mapa.',
      ),
      ar(
        'على متن غواصة ضيقة مليئة بالعدادات القديمة والتذكارات، تصعد قبطانة شابة إلى سطح محيط غارق لتصوير معالم العالم المغمورة بكاميرا فورية وتثبيت كل ذكرى على خريطة معلّقة.',
      ),
      bn(
        'পুরোনো যন্ত্রপাতি ও স্মৃতিচিহ্নে ভরা এক ছোট্ট ডুবোজাহাজে চড়ে এক তরুণী ক্যাপ্টেন ডুবে যাওয়া সাগরের বুকে ভেসে ওঠে, ইনস্ট্যান্ট ক্যামেরায় জলমগ্ন বিখ্যাত স্থাপনার ছবি তোলে এবং প্রতিটি স্মৃতি দেয়ালের মানচিত্রে গেঁথে রাখে।',
      ),
      ca(
        "A bord d'un petit submarí ple de vells manòmetres i records, una jove capitana surt a la superfície d'un oceà inundat per fotografiar monuments submergits amb una càmera instantània i clavar cada memòria en un mapa.",
      ),
      de(
        'An Bord eines engen U-Boots voller alter Messgeräte und Andenken taucht eine junge Kapitänin über einem überfluteten Ozean auf, fotografiert versunkene Wahrzeichen mit einer Sofortbildkamera und heftet jede Erinnerung an eine Weltkarte.',
      ),
      fr(
        "À bord d'un sous-marin exigu rempli de vieux cadrans et de souvenirs, une jeune capitaine fait surface sur un océan englouti pour photographier des monuments submergés à l'appareil instantané et épingler chaque cliché sur une carte du monde.",
      ),
      hi(
        'पुराने मीटरों और यादगार चीज़ों से भरी एक छोटी पनडुब्बी में सवार एक युवा कप्तान जलमग्न महासागर की सतह पर आती है, इंस्टेंट कैमरे से डूबे हुए विश्व स्मारकों की तस्वीरें खींचती है और हर याद को दीवार के नक्शे पर पिन करती है।',
      ),
      id(
        'Di dalam kapal selam sempit yang dipenuhi pengukur tua dan kenang-kenangan, seorang kapten muda muncul ke permukaan samudra yang tenggelam untuk memotret monumen dunia di bawah air dengan kamera instan lalu menempelkan tiap kenangan di peta dinding.',
      ),
      it(
        'A bordo di un angusto sottomarino pieno di vecchi quadranti e ricordi, una giovane capitana riemerge su un oceano sommerso per fotografare monumenti affondati con una fotocamera istantanea e appuntare ogni scatto su una mappa del mondo.',
      ),
      ja(
        '古い計器と思い出の品が詰まった小さな潜水艦に乗る若き船長が、水没した海面へと浮上し、沈んだ世界の建造物をインスタントカメラで撮影して壁の地図に一枚ずつ留めていく。',
      ),
      pt(
        'A bordo de um pequeno submarino repleto de antigos medidores e lembranças, uma jovem capitã emerge sobre um oceano inundado para fotografar monumentos submersos com uma câmera instantânea e fixar cada recordação em um mapa-múndi.',
      ),
      ru(
        'На борту тесной подводной лодки, полной старинных приборов и памятных вещей, юная капитан всплывает над затопленным океаном, снимает на моментальную камеру ушедшие под воду памятники мира и прикалывает каждый снимок к карте на стене.',
      ),
      tr(
        'Eski göstergeler ve hatıralarla dolu dar bir denizaltıda yaşayan genç bir kaptan, sular altında kalmış bir okyanusun yüzeyine çıkar; batık dünya anıtlarını şipşak kamerayla fotoğraflayıp her anıyı duvar haritasına iğneler.',
      ),
      zh(
        '在一艘装满老式仪表和旧物纪念品的狭小潜艇里，年轻的船长浮出被洪水淹没的海面，用拍立得相机拍下沉入水底的世界地标，并将每一张记忆钉在墙上的地图上。',
      ),
    ],
    year: 2019,
    runtimeMinutes: 2,
    director: 'Solal Girardin',
    genres: ['animation', 'science-fiction'],
    licenseId: 'CC-BY-3.0',
    attribution:
      'Mémoires (2019), Solal Girardin (sound: Adrien Gaudin; voice: Aliénor Doublet), CC BY 3.0 (https://creativecommons.org/licenses/by/3.0/).',
    rights: {
      sourceUrl:
        'https://commons.wikimedia.org/wiki/File:Solal_Girardin_-_Memories_%282019%29.webm',
      licensor: 'Solal Girardin',
      notes:
        'DMA Animation graduation short (Lycée René Descartes), published by Solal Girardin on YouTube under CC BY 3.0; Wikimedia Commons LicenceReview approved 2022-04-29. End credits verified: original student crew including Adrien Gaudin (sound) and Aliénor Doublet (voice), no third-party stock music. Dialogue-free.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/5/5f/Solal_Girardin_-_Memories_%282019%29.webm',
      mime: 'video/webm',
      audioLanguage: 'zxx',
    },
    backdrop: { at: 68 },
    poster: { at: 59.5, centerX: 0.55 },
    trailer: { at: 56, seconds: 14 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'jol',
    // No title logo: end card is the L'Art Libre collective logo, which must never be used.
    kind: 'short',
    title: 'JOL',
    synopsis: [
      en(
        'A tiny alien probe pieced together from everyday recycled objects lands on Earth and sets out across sunlit rocks, grass, and tree branches to observe life on our planet in a dialogue-free stop-motion sci-fi short.',
      ),
      es(
        'Una diminuta sonda extraterrestre construida con objetos reciclados aterriza en la Tierra y recorre rocas, hierba y ramas al sol para observar la vida en nuestro planeta en este corto de ciencia ficción en stop-motion sin diálogos.',
      ),
      ar(
        'تهبط مسبار فضائي صغير مصنوع من أغراض مُعاد تدويرها على كوكب الأرض، وينطلق بين الصخور والعشب وأغصان الأشجار المشمسة لمراقبة الحياة على كوكبنا في فيلم خيال علمي قصير بتقنية إيقاف الحركة دون حوار.',
      ),
      bn(
        'পুনর্ব্যবহৃত দৈনন্দিন জিনিস দিয়ে তৈরি এক ক্ষুদ্র ভিনগ্রহী অনুসন্ধানী যন্ত্র পৃথিবীতে নেমে আসে এবং রৌদ্রোজ্জ্বল পাথর, ঘাস ও গাছের ডাল পেরিয়ে আমাদের গ্রহের প্রাণ পর্যবেক্ষণ করে—সংলাপহীন এক স্টপ-মোশন কল্পবিজ্ঞান স্বল্পদৈর্ঘ্য চলচ্চিত্রে।',
      ),
      ca(
        'Una diminuta sonda extraterrestre construïda amb objectes reciclats aterra a la Terra i recorre roques, herba i branques al sol per observar la vida al nostre planeta en aquest curt de ciència-ficció en stop-motion sense diàlegs.',
      ),
      de(
        'Eine winzige außerirdische Sonde aus recycelten Alltagsgegenständen landet auf der Erde und erkundet sonnige Felsen, Gras und Äste, um das Leben auf unserem Planeten zu beobachten — ein dialogfreier Stop-Motion-Science-Fiction-Kurzfilm.',
      ),
      fr(
        "Une minuscule sonde extraterrestre assemblée à partir d'objets recyclés atterrit sur Terre et explore rochers, herbes et branches ensoleillées pour observer la vie sur notre planète dans ce court-métrage de science-fiction en stop-motion sans dialogue.",
      ),
      hi(
        'पुनर्चक्रित रोज़मर्रा की चीज़ों से बना एक नन्हा परग्रही यान पृथ्वी पर उतरता है और धूप से भरी चट्टानों, घास और पेड़ों की शाखाओं के बीच हमारे ग्रह के जीवन का अवलोकन करता है—एक संवाद-रहित स्टॉप-मोशन साइंस-फिक्शन लघु फिल्म।',
      ),
      id(
        'Sebuah wahana antariksa mini yang dirakit dari benda-benda daur ulang mendarat di Bumi lalu menjelajahi bebatuan, rerumputan, dan dahan pohon yang bermandikan cahaya matahari untuk mengamati kehidupan di planet kita dalam film pendek fiksi ilmiah stop-motion tanpa dialog.',
      ),
      it(
        'Una minuscola sonda extraterrestre assemblata con oggetti riciclati atterra sulla Terra e si avventura tra rocce, erba e rami soleggiati per osservare la vita sul nostro pianeta in un cortometraggio di fantascienza in stop-motion senza dialoghi.',
      ),
      ja(
        '身近なリサイクル素材で組み立てられた小さな宇宙探査機が地球に降り立ち、陽の差す岩場や草むら、木の枝を巡ってこの星の生命を観察する、セリフのないストップモーションSF短編。',
      ),
      pt(
        'Uma minúscula sonda extraterrestre montada com objetos reciclados pousa na Terra e percorre rochas, grama e galhos sob o sol para observar a vida em nosso planeta neste curta de ficção científica em stop-motion sem diálogos.',
      ),
      ru(
        'Крошечный инопланетный зонд, собранный из переработанных предметов, приземляется на Землю и отправляется по залитым солнцем камням, траве и ветвям наблюдать за жизнью на нашей планете — научно-фантастическая кукольная короткометражка без диалогов.',
      ),
      tr(
        "Geri dönüştürülmüş gündelik nesnelerden yapılmış minik bir uzay sondası Dünya'ya iner ve güneşli kayalar, otlar ve ağaç dalları arasında gezegenimizdeki yaşamı gözlemler; diyalogsuz bir stop-motion bilim kurgu kısa filmi.",
      ),
      zh(
        '一艘由回收日常物品拼装而成的微型外星探测器降落在地球上，穿越阳光照耀的岩石、草丛与树枝，观察这颗星球上的生命——一部无对白的定格动画科幻短片。',
      ),
    ],
    year: 2018,
    runtimeMinutes: 13,
    director: 'Xénoïde',
    genres: ['animation', 'science-fiction'],
    licenseId: 'CC-BY-3.0',
    attribution:
      "JOL (2018), Xénoïde / L'Atelier L'Art Libre (music: Thomas Weirich), CC BY 3.0 (https://creativecommons.org/licenses/by/3.0/).",
    rights: {
      sourceUrl:
        'https://commons.wikimedia.org/wiki/File:JOL_(animation_stop-motion_par_X%C3%A9no%C3%AFde).webm',
      licensor: "Xénoïde / L'Atelier L'Art Libre",
      notes:
        'Published by author on YouTube (https://www.youtube.com/watch?v=CmWOSaJOHHw) under CC BY 3.0; Wikimedia Commons LicenceReview approved 2019-01-22. Original collective work with original score by collaborator Thomas Weirich covered under the CC BY 3.0 release. Dialogue-free.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/a/a3/JOL_%28animation_stop-motion_par_X%C3%A9no%C3%AFde%29.webm',
      mime: 'video/webm',
      audioLanguage: 'zxx',
    },
    backdrop: { at: 340 },
    poster: { at: 195, centerX: 0.45 },
    trailer: { at: 190, seconds: 14 },
    spokenAudioLanguages: ['zxx'],
  },

  {
    slug: 'semafors-acustics',
    // Its title logo: the opening title card at 3.0 s (white lettering on a lime-green background, no institutional logos),
    // cut out by Mention to a transparent ink of its own dark charcoal (CC BY-SA 4.0, as the film).
    logoInk: 'dark',
    titleLogos: [
      {
        language: 'ca',
        asset: 'semafors-acustics.png',
        title: 'Semàfors Acústics – El reportatge',
        alt: 'Semàfors Acústics – El reportatge',
        source: 'adapted',
        original: true,
      },
    ],
    kind: 'short',
    title: 'Semàfors Acústics – El reportatge',
    synopsis: [
      en(
        "Residents of Barcelona's Trinitat Vella neighborhood team up with acoustics researchers to build a citizen-run network of noise sensors and acoustic traffic lights, turning daily sound measurements into collective action for healthier streets.",
      ),
      es(
        'Vecinos y vecinas de Trinitat Vella, en Barcelona, colaboran con investigadores en acústica para desplegar una red ciudadana de sensores de ruido y semáforos acústicos, convirtiendo la medición del sonido urbano en acción colectiva.',
      ),
      ca(
        'Veïns i veïnes de Trinitat Vella, a Barcelona, col·laboren amb investigadors en acústica per desplegar una xarxa ciutadana de sensors de soroll i semàfors acústics, transformant la mesura del so urbà en acció col·lectiva.',
      ),
      fr(
        "Des habitants du quartier de Trinitat Vella à Barcelone s'associent à des chercheurs en acoustique pour créer un réseau citoyen de capteurs de bruit et de feux acoustiques, transformant la mesure sonore en action collective.",
      ),
      de(
        'Bewohnerinnen und Bewohner des Viertels Trinitat Vella in Barcelona entwickeln gemeinsam mit Akustikforschenden ein bürgergetragenes Netz aus Lärmsensoren und akustischen Ampeln, um urbanen Lärm messbar und verhandelbar zu machen.',
      ),
      it(
        'Gli abitanti del quartiere Trinitat Vella di Barcellona collaborano con ricercatori in acustica per creare una rete civica di sensori di rumore e semafori acustici, trasformando i dati sul suono urbano in azione collettiva.',
      ),
      pt(
        'Moradores do bairro de Trinitat Vella, em Barcelona, unem-se a pesquisadores de acústica para criar uma rede cidadã de sensores de ruído e semáforos acústicos, transformando a medição do som urbano em ação coletiva.',
      ),
      ar(
        'يتعاون سكان حي ترينيتات فيلا في برشلونة مع باحثين في علم الصوتيات لبناء شبكة مجتمعية من مستشعرات الضوضاء والإشارات الصوتية، محوّلين قياس الضجيج اليومي إلى عمل جماعي من أجل شوارع أكثر صحة.',
      ),
      hi(
        'बार्सिलोना के त्रिनितात वेला मोहल्ले के निवासी ध्वनि शोधकर्ताओं के साथ मिलकर शोर सेंसर और ध्वनि ट्रैफिक लाइट का नागरिक नेटवर्क बनाते हैं, ताकि शहरी शोर के आंकड़ों से बेहतर सामुदायिक जीवन गढ़ा जा सके।',
      ),
      bn(
        'বার্সেলোনার ত্রিনিতাত ভেলা পাড়ার বাসিন্দারা শব্দবিজ্ঞান গবেষকদের সঙ্গে মিলে শব্দ সেন্সর ও অ্যাকুস্টিক ট্রাফিক লাইটের এক নাগরিক নেটওয়ার্ক গড়ে তোলেন, যা শহরের শব্দদূষণ মোকাবিলায় সম্মিলিত উদ্যোগে পরিণত হয়।',
      ),
      ja(
        'バルセロナのトリニタット・ベリャ地区の住民が音響研究者と協力し、市民主体の騒音センサーと音響信号機ネットワークを構築。街の音を可視化し、暮らしやすい環境づくりへつなげる記録。',
      ),
      zh(
        '巴塞罗那特里尼塔特维拉社区的居民与声学研究者携手搭建市民噪声传感器和声学信号灯网络，将日常城市噪声监测转化为改善社区环境的集体行动。',
      ),
      id(
        'Warga lingkungan Trinitat Vella di Barcelona bekerja sama dengan peneliti akustik membangun jaringan sensor kebisingan dan lampu lalu lintas akustik berbasis warga untuk mendorong aksi bersama menghadapi polusi suara kota.',
      ),
      ru(
        'Жители барселонского района Тринитат-Велья вместе с исследователями акустики создают гражданскую сеть датчиков шума и акустических светофоров, превращая замеры городского шума в коллективные действия.',
      ),
      tr(
        "Barselona'nın Trinitat Vella mahallesi sakinleri, akustik araştırmacılarıyla bir araya gelerek yurttaş odaklı bir gürültü sensörü ve akustik trafik ışığı ağı kuruyor; kentsel ses verilerini ortak eyleme dönüştürüyor.",
      ),
    ],
    year: 2025,
    runtimeMinutes: 18,
    director: 'Bit Lab Cultural SCCL',
    genres: ['documentary'],
    licenseId: 'CC-BY-SA-4.0',
    ageRating: '0',
    attribution:
      'Semàfors Acústics – El reportatge (2025), Bit Lab Cultural SCCL y UPF Music Technology Group, CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/). Re-encoded for streaming, with frames and a preview cut by Mention.',
    rights: {
      sourceUrl:
        'https://peertube.plataformess.org/videos/watch/686e5852-89f8-4f99-aa94-d3cc3e8af745',
      licensor: 'Bit Lab Cultural SCCL',
      notes:
        'CC BY-SA 4.0: uploaded directly by producer bit_lab_cooperativa on PeerTube under CC BY-SA 4.0. End credits inspected by Legan: community acknowledgements + Bit Lab / UPF Music Technology Group / Ajuntament de Barcelona, no third-party stock music or broadcast footage. No institutional logos (Ajuntament/UPF/Bit Lab) used as titleLogo. Bilingual Catalan and Spanish spoken audio verified by faster-whisper (5 Catalan segments, 2 Spanish segments). File: the PeerTube HLS download (1920x1080 H.264/AAC MP4). Audio remux: untagged → cat. Artwork: poster at 42 s (resident with headphones), backdrop at 620 s (acoustic traffic-light installation), preview from 35 s, 10 s. Legal approved 2026-12-18.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://peertube.plataformess.org/download/streaming-playlists/hls/videos/686e5852-89f8-4f99-aa94-d3cc3e8af745-1080-fragmented.mp4',
      mime: 'video/mp4',
      audioLanguage: 'ca',
    },
    backdrop: { at: 620 },
    poster: { at: 42, centerX: 0.55 },
    trailer: { at: 35, seconds: 10 },
    spokenAudioLanguages: ['ca', 'es'],
  },
  {
    slug: 'nuestras-maestras',
    // Its title logo: the opening title card (white lettering on its black title card, zero institutional logos),
    // cut out by Mention to a transparent ink of its own light (CC BY-SA 4.0, as the film).
    logoInk: 'light',
    titleLogos: [
      {
        language: 'es',
        asset: 'nuestras-maestras.png',
        title: 'Nuestras maestras',
        alt: 'Nuestras maestras',
        source: 'adapted',
        original: true,
      },
    ],
    kind: 'short',
    title: 'Nuestras maestras',
    synopsis: [
      en(
        'Weaving street scenes, archival fragments and intimate portraits, this film essay pays tribute to the women teachers defending public education and community dignity across Mexico.',
      ),
      es(
        'Entrelazando escenas callejeras, fragmentos de archivo y retratos cotidianos, este ensayo fílmico rinde homenaje a las maestras que defienden la educación pública y la dignidad comunitaria en México.',
      ),
      ca(
        "Entrellaçant escenes de carrer, fragments d'arxiu i retrats quotidians, aquest assaig fílmic ret homenatge a les mestres que defensen l'educació pública i la dignitat comunitària a Mèxic.",
      ),
      fr(
        "Mêlant scènes de rue, fragments d'archives et portraits intimes, cet essai filmique rend hommage aux enseignantes qui défendent l'éducation publique et la dignité des communautés au Mexique.",
      ),
      de(
        'Aus Straßenszenen, Archivfragmenten und nahen Porträts webt dieser Filmessay eine Hommage an die Lehrerinnen, die in Mexiko die öffentliche Bildung und den Zusammenhalt ihrer Gemeinden verteidigen.',
      ),
      it(
        "Intrecciando scene di strada, frammenti d'archivio e ritratti intimi, questo saggio cinematografico rende omaggio alle insegnanti che difendono l'istruzione pubblica e la dignità delle comunità in Messico.",
      ),
      pt(
        'Entrelaçando cenas de rua, fragmentos de arquivo e retratos íntimos, este ensaio fílmico presta homenagem às professoras que defendem a educação pública e a dignidade comunitária no México.',
      ),
      ar(
        'عبر مزج مشاهد الشارع ومقتطفات الأرشيف والصور الحميمة، يوجّه هذا المقال السينمائي تحية إلى المعلمات اللواتي يدافعن عن التعليم العام وكرامة المجتمع في المكسيك.',
      ),
      hi(
        'सड़कों के दृश्यों, अभिलेखीय अंशों और आत्मीय चित्रों को पिरोते हुए यह फिल्म निबंध मेक्सिको भर में सार्वजनिक शिक्षा और सामुदायिक सम्मान की रक्षा करने वाली महिला शिक्षिकाओं को श्रद्धांजलि देता है।',
      ),
      bn(
        'পথের দৃশ্য, আর্কাইভের টুকরো আর অন্তরঙ্গ প্রতিকৃতির বুননে এই প্রামাণ্যচিত্রটি মেক্সিকোজুড়ে সরকারি শিক্ষা ও সমাজের মর্যাদা রক্ষায় নিয়োজিত নারী শিক্ষকদের প্রতি শ্রদ্ধা জানায়।',
      ),
      ja(
        '街角の風景やアーカイブ映像、親密な肖像を織り交ぜながら、メキシコ各地で公教育と地域の尊厳を守り続ける女性教師たちに敬意を捧げるフィルム・エッセイ。',
      ),
      zh(
        '这部影像随笔交织街头实景、历史档案片段与细腻肖像，向在墨西哥各地捍卫公共教育与社区尊严的女教师们致敬。',
      ),
      id(
        'Memadukan potret jalanan, potongan arsip, dan gambaran keseharian yang hangat, esai film ini memberi penghormatan kepada para guru perempuan yang membela pendidikan publik dan martabat komunitas di Meksiko.',
      ),
      ru(
        'Соединяя уличные сцены, архивные фрагменты и живые портреты, это киноэссе отдаёт дань уважения учительницам, отстаивающим государственное образование и достоинство общин в Мексике.',
      ),
      tr(
        'Sokak sahnelerini, arşiv parçalarını ve samimi portreleri bir araya getiren bu film denemesi, Meksika genelinde kamusal eğitimi ve toplumsal onuru savunan kadın öğretmenlere saygı duruşunda bulunuyor.',
      ),
    ],
    year: 2018,
    runtimeMinutes: 20,
    director: 'Ehécatl Cabrera',
    genres: ['documentary'],
    licenseId: 'CC-BY-SA-4.0',
    ageRating: '0',
    attribution:
      'Nuestras maestras (2018), Ehécatl Cabrera, CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/). Re-encoded for streaming, with frames and a preview cut by Mention.',
    rights: {
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:Nuestras_maestras.webm',
      licensor: 'Ehécatl Cabrera',
      notes:
        'CC BY-SA 4.0: uploaded directly by author Ehecatl-c on Wikimedia Commons under CC BY-SA 4.0. Approved by Legan. File: the Commons original (640x360 VP9/Opus). Audio remux: untagged → spa. Artwork: poster at 42 s (cobblestone alley), backdrop at 835 s (pink-tinted horizon), preview from 40 s, 10 s. Legal approved 2026-12-18.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/c/cb/Nuestras_maestras.webm',
      mime: 'video/webm',
      audioLanguage: 'es',
    },
    backdrop: { at: 835 },
    poster: { at: 42, centerX: 0.68 },
    trailer: { at: 40, seconds: 10 },
    spokenAudioLanguages: ['es'],
  },
  {
    slug: 'pasion-oriental',
    // Its title logo: the film's own title graphic, cut out by Mention to a transparent PNG (background removed, lettering unchanged).
    // Its title logo is a light ink (under 3:1 on the light page): a dark ground there.
    logoInk: 'light',
    titleLogos: titleLogo('pasion-oriental.png', 'Pasión Oriental', 'Pasión Oriental', 'adapted'),
    kind: 'short',
    title: 'Pasión Oriental',
    synopsis: [
      en(
        'A couple checks into an Asian-themed love hotel in Buenos Aires for a passionate night, only for awkward missteps, clashing expectations and stubborn pride to turn intimacy into a sharp comedy of errors.',
      ),
      es(
        'Una pareja llega a un hotel alojamiento de temática oriental en Buenos Aires buscando una noche apasionada, pero los malentendidos, las expectativas cruzadas y el orgullo convierten el encuentro en una afilada comedia de enredos.',
      ),
      ca(
        "Una parella arriba a un hotel per hores de temàtica oriental a Buenos Aires buscant una nit apassionada, però els malentesos, les expectatives creuades i l'orgull converteixen la trobada en una comèdia d'embolics.",
      ),
      fr(
        "Un couple s'installe dans un hôtel de charme à thème asiatique à Buenos Aires pour une nuit passionnée, mais maladresses, attentes contrariées et fierté transforment l'intimité en une comédie de quiproquos.",
      ),
      de(
        'Ein Paar checkt für eine leidenschaftliche Nacht in ein asiatisch eingerichtetes Stundenhotel in Buenos Aires ein, doch Missverständnisse, falsche Erwartungen und verletzter Stolz machen den Abend zur bissigen Komödie.',
      ),
      it(
        "Una coppia entra in un motel a tema orientale a Buenos Aires per una notte di passione, ma goffaggini, aspettative diverse e orgoglio trasformano l'incontro in una brillante commedia degli equivoci.",
      ),
      pt(
        'Um casal chega a um motel de temática oriental em Buenos Aires em busca de uma noite apaixonada, mas desencontros, expectativas trocadas e orgulho transformam o encontro numa afiada comédia de erros.',
      ),
      ar(
        'يصل ثنائي إلى فندق ذي طابع آسيوي في بوينس آيرس لقضاء ليلة رومانسية، لكن سوء الفهم وتباين التوقعات والعناد يحوّل اللحظة الحميمة إلى كوميديا ساخرة مليئة بالمفارقات.',
      ),
      hi(
        'ब्यूनस आयर्स के एक एशियाई थीम वाले होटल में एक जोड़ा रोमांटिक रात बिताने पहुंचता है, लेकिन गलतफहमियां, अलग उम्मीदें और अहंकार इस मुलाकात को एक तीखी कॉमेडी में बदल देते हैं।',
      ),
      bn(
        'বুয়েনস আইরেসের এক এশীয় থিমের হোটেলে আবেগঘন রাত কাটাতে আসে এক যুগল, কিন্তু ভুল বোঝাবুঝি, ভিন্ন প্রত্যাশা আর অহংকার সেই সন্ধ্যাকে এক তীক্ষ্ণ হাস্যরসের গল্পে পরিণত করে।',
      ),
      ja(
        '情熱的な夜を過ごすためブエノスアイレスのアジア風ラブホテルを訪れたカップル。しかしぎこちなさやすれ違い、意地の張り合いが重なり、二人の夜は辛辣なコメディへと転じていく。',
      ),
      zh(
        '一对情侣入住布宜诺斯艾利斯一家亚洲主题情趣酒店，期待度过激情之夜，却因尴尬失误、期待落差与固执自尊，让这场约会演变成一出犀利的误会喜剧。',
      ),
      id(
        'Sepasang kekasih mendatangi hotel bertema Asia di Buenos Aires untuk malam yang romantis, tetapi kecanggungan, harapan yang bertolak belakang, dan gengsi mengubah pertemuan itu menjadi komedi salah paham yang tajam.',
      ),
      ru(
        'Пара приезжает в тематический отель в Буэнос-Айресе ради страстной ночи, но неловкость, разные ожидания и уязвлённая гордость превращают свидание в остроумную комедию положений.',
      ),
      tr(
        "Buenos Aires'te Asya temalı bir otele tutkulu bir gece için gelen bir çiftin buluşması, sakarlıklar, çatışan beklentiler ve inat yüzünden keskin bir yanlış anlamalar komedisine dönüşür.",
      ),
    ],
    year: 2017,
    runtimeMinutes: 13,
    director: 'Santiago Korovsky',
    genres: ['comedy', 'drama'],
    licenseId: 'CC-BY-3.0',
    ageRating: '13',
    attribution:
      '«Pasión Oriental» (2017), Santiago Korovsky, CC BY 3.0 (https://creativecommons.org/licenses/by/3.0/). Re-encoded for streaming, with frames and a preview cut by Mention.',
    rights: {
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:Pasi%C3%B3n_Oriental.webm',
      licensor: 'Santiago Korovsky',
      notes:
        'CC BY 3.0: verified on Santiago Korovsky official YouTube channel (8dKAOpqSDJ0) and Wikimedia Commons. End credits inspected by Legan: cast and crew only, no third-party stock music or archival footage. Age rating 13: romantic comedy themes. File: the Commons original (3840x2160 VP9/Opus). Audio remux: tagged eng → spa. Artwork: poster at 654 s (couple in white robes), backdrop at 8 s (red-lit hotel room), preview from 22 s, 10 s. Legal approved 2026-12-18.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/d/da/Pasi%C3%B3n_Oriental.webm',
      mime: 'video/webm',
      audioLanguage: 'es',
    },
    backdrop: { at: 8 },
    poster: { at: 654, centerX: 0.52 },
    trailer: { at: 22, seconds: 10 },
    spokenAudioLanguages: ['es'],
  },
  {
    slug: 'inundados',
    // Its title logo: the film's own title graphic, cut out by Mention to a transparent PNG (background removed, lettering unchanged).
    // Its title logo is a light ink (under 3:1 on the light page): a dark ground there.
    logoInk: 'light',
    titleLogos: titleLogo(
      'inundados.png',
      'inundados: identidad que emerge con el agua',
      'Inundados – Identidad que emerge con el agua',
      'adapted',
    ),
    kind: 'short',
    title: 'Inundados – Identidad que emerge con el agua',
    synopsis: [
      en(
        'Following the devastating 2003 flood of the Salado River in Santa Fe, Argentina, survivors recount how disaster gave rise to the March of the Torches, forging a lasting civic identity grounded in memory and the demand for justice.',
      ),
      es(
        'Tras la devastadora inundación del río Salado en Santa Fe en 2003, sobrevivientes relatan cómo la tragedia dio origen a la Marcha de las Antorchas y forjó una identidad colectiva basada en la memoria y el reclamo de justicia.',
      ),
      ca(
        'Després de la devastadora inundació del riu Salado a Santa Fe el 2003, supervivents relaten com la tragèdia va originar la Marxa de les Torxes i va forjar una identitat col·lectiva arrelada en la memòria i el reclam de justícia.',
      ),
      fr(
        "Après l'inondation dévastatrice du río Salado à Santa Fe en 2003, des survivants racontent comment la catastrophe a donné naissance à la Marche des flambeaux, forgeant une identité citoyenne fondée sur la mémoire et la justice.",
      ),
      de(
        'Nach der verheerenden Überschwemmung des Río Salado in Santa Fe im Jahr 2003 schildern Überlebende, wie aus der Katastrophe der Fackelmarsch entstand und eine kollektive Identität für Erinnerung und Gerechtigkeit formte.',
      ),
      it(
        "Dopo la devastante alluvione del fiume Salado a Santa Fe nel 2003, i sopravvissuti raccontano come la tragedia abbia dato vita alla Marcia delle Torce, forgiando un'identità civica fondata sulla memoria e sulla richiesta di giustizia.",
      ),
      pt(
        'Após a devastadora enchente do rio Salado em Santa Fe, em 2003, sobreviventes relatam como a tragédia deu origem à Marcha das Tochas, forjando uma identidade coletiva baseada na memória e na busca por justiça.',
      ),
      ar(
        'عقب الفيضان المدمر لنهر سالادو في سانتا في بالأرجنتين عام 2003، يروي الناجون كيف ولدت «مسيرة المشاعل» من رحم الكارثة لتصنع هوية مدنية راسخة قائمة على الذاكرة والمطالبة بالعدالة.',
      ),
      hi(
        '2003 में अर्जेंटीना के सांता फे में सालादो नदी की विनाशकारी बाढ़ के बाद बचे लोग बताते हैं कि कैसे इस त्रासदी ने ‘मशाल मार्च’ को जन्म दिया और स्मृति व न्याय की मांग पर आधारित एक सामूहिक पहचान गढ़ी।',
      ),
      bn(
        '২০০৩ সালে আর্জেন্টিনার সান্তা ফে শহরে সালাদো নদীর ভয়াবহ বন্যার পর বেঁচে থাকা মানুষেরা জানান কীভাবে সেই বিপর্যয় থেকে ‘মার্চ অব দ্য টর্চেস’ আন্দোলনের জন্ম হয় এবং স্মৃতি ও ন্যায়বিচারের দাবিতে নতুন নাগরিক পরিচয় গড়ে ওঠে।',
      ),
      ja(
        '2003年にアルゼンチンのサンタフェを襲ったサラド川の大洪水。被災者たちは、惨事の中から生まれた「たいまつ行進」がいかにして記憶と正義を求める市民の連帯を築いたかを証言する。',
      ),
      zh(
        '2003年阿根廷圣菲省萨拉多河发生毁灭性洪灾后，幸存者讲述了灾难如何催生“火炬游行”，并凝聚起植根于记忆与正义诉求的公民认同。',
      ),
      id(
        'Menyusul banjir dahsyat Sungai Salado di Santa Fe, Argentina pada 2003, para penyintas menuturkan bagaimana tragedi itu melahirkan Pawai Obor dan membentuk identitas warga yang berakar pada ingatan serta tuntutan keadilan.',
      ),
      ru(
        'После разрушительного наводнения реки Саладо в аргентинском Санта-Фе в 2003 году пережившие трагедию рассказывают, как из беды родился Марш факелов, сплотивший горожан вокруг памяти и требования справедливости.',
      ),
      tr(
        "2003'te Arjantin'in Santa Fe kentindeki yıkıcı Salado Nehri selinin ardından hayatta kalanlar, felaketin Meşale Yürüyüşü'nü nasıl doğurduğunu ve hafıza ile adalet talebine dayanan bir kent kimliğini nasıl kurduğunu anlatıyor.",
      ),
    ],
    year: 2005,
    runtimeMinutes: 14,
    director: 'Pilar Guala',
    genres: ['documentary'],
    licenseId: 'CC-BY-SA-4.0',
    ageRating: '0',
    attribution:
      '«Inundados – Identidad que emerge con el agua» (2005), Pilar Guala (música: The Marian Circle Drum Brigade, CC BY; Nuno Adelaida y Jean Toba, CC BY-SA), CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/). Re-encoded for streaming, with frames and a preview cut by Mention.',
    rights: {
      sourceUrl:
        'https://commons.wikimedia.org/wiki/File:Inundados_-_Identidad_que_emerge_con_el_agua_%28documental%29.webm',
      licensor: 'Pilar Guala',
      notes:
        'CC BY-SA 4.0: Wikimedia Commons lists CC BY 4.0, but per legal review two credited music tracks (Nuno Adelaida and Jean Toba) are CC BY-SA, so ShareAlike applies to the derivative film and Mention Watch publishes under CC BY-SA 4.0 with full music credits (The Marian Circle Drum Brigade, CC BY; Nuno Adelaida y Jean Toba, CC BY-SA). File: the Commons original (1816x1080 VP9/Vorbis). Audio remux: tagged eng → spa. Artwork: poster at 505 s (woman at vigil), backdrop at 747 s (flooded pier), preview from 550 s, 10 s. Legal approved 2026-12-18.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/3/38/Inundados_-_Identidad_que_emerge_con_el_agua_%28documental%29.webm',
      mime: 'video/webm',
      audioLanguage: 'es',
    },
    backdrop: { at: 747 },
    poster: { at: 505, centerX: 0.52 },
    trailer: { at: 550, seconds: 10 },
    spokenAudioLanguages: ['es'],
  },
  {
    slug: 'la-joven-tierra',
    kind: 'short',
    title: 'La joven tierra',
    synopsis: [
      en(
        "In the wake of Mexico's turbulent 2012 election, this documentary essay follows a young teacher in the Sierra Norte of Puebla, contrasting urban unrest with rural rhythms of collective labor and quiet resilience.",
      ),
      es(
        'Tras las convulsas elecciones mexicanas de 2012, este ensayo documental acompaña a una joven maestra en la Sierra Norte de Puebla, contrastando el bullicio urbano con la cultura del trabajo colectivo y la resistencia cotidiana en el campo.',
      ),
      ca(
        'Després de les convulses eleccions mexicanes del 2012, aquest assaig documental acompanya una jove mestra a la Sierra Norte de Puebla, contrastant el neguit urbà amb la cultura del treball col·lectiu i la resistència quotidiana al camp.',
      ),
      fr(
        'Au lendemain des élections mexicaines agitées de 2012, cet essai documentaire suit une jeune enseignante dans la Sierra Norte de Puebla, opposant la tension urbaine aux rythmes ruraux du travail collectif.',
      ),
      de(
        'Nach den unruhigen mexikanischen Wahlen von 2012 begleitet dieser dokumentarische Essay eine junge Lehrerin in der Sierra Norte von Puebla und stellt städtische Unruhe der ländlichen Kultur gemeinsamer Arbeit gegenüber.',
      ),
      it(
        "All'indomani delle turbolente elezioni messicane del 2012, questo saggio documentario segue una giovane insegnante nella Sierra Norte di Puebla, mettendo a confronto la tensione urbana con i ritmi rurali del lavoro collettivo.",
      ),
      pt(
        'Após as conturbadas eleições mexicanas de 2012, este ensaio documental acompanha uma jovem professora na Sierra Norte de Puebla, contrastando a agitação urbana com a cultura do trabalho coletivo no campo.',
      ),
      ar(
        'في أعقاب الانتخابات المكسيكية المضطربة عام 2012، يرافق هذا المقال الوثائقي معلمة شابة في مرتفعات سييرا نورتي بولاية بويبلا، مقارناً بين صخب المدن وإيقاع العمل الجماعي والصمود اليومي في الريف.',
      ),
      hi(
        '2012 के उथल-पुथल भरे मैक्सिकन चुनावों के बाद यह वृत्तचित्र निबंध पुएब्ला की सिएरा नोर्ते में एक युवा शिक्षिका के जीवन को दर्शाता है, जहां शहरी बेचैनी के सामने ग्रामीण सामूहिक श्रम और शांत जीवट उभरता है।',
      ),
      bn(
        '২০১২ সালের উত্তাল মেক্সিকান নির্বাচনের পর এই প্রামাণ্যচিত্রটি পুয়েবলার সিয়েরা নর্তের এক তরুণী শিক্ষিকার জীবন অনুসরণ করে, যেখানে শহরের অস্থিরতার বিপরীতে গ্রামীণ সমবেত শ্রম ও নীরব দৃঢ়তার ছবি ফুটে ওঠে।',
      ),
      ja(
        '2012年の波乱のメキシコ大統領選の直後、プエブラ州シエラ・ノルテに暮らす若い女性教師を追ったドキュメンタリー・エッセイ。都市の喧騒と農村の共同労働、静かな強さを対比して描く。',
      ),
      zh(
        '在2012年动荡的墨西哥大选之后，这部纪录片随笔跟随普埃布拉州北部山区的年轻女教师，将城市的躁动与乡村集体劳作及沉静韧性并置呈现。',
      ),
      id(
        'Usai pemilu Meksiko yang bergejolak pada 2012, esai dokumenter ini mengikuti seorang guru muda di Sierra Norte, Puebla, membandingkan kegelisahan kota dengan ritme kerja kolektif dan ketangguhan masyarakat desa.',
      ),
      ru(
        'После бурных выборов 2012 года в Мексике этот документальный очерк следует за молодой учительницей в горах Сьерра-Норте в Пуэбле, сопоставляя городскую тревогу с сельским укладом коллективного труда.',
      ),
      tr(
        "Meksika'nın çalkantılı 2012 seçimlerinin ardından bu belgesel deneme, Puebla'daki Sierra Norte'de yaşayan genç bir öğretmeni izleyerek kentteki huzursuzluğu kırsaldaki imece kültürü ve sessiz dirençle karşılaştırıyor.",
      ),
    ],
    year: 2012,
    runtimeMinutes: 12,
    director: 'Ehécatl Cabrera',
    genres: ['documentary'],
    licenseId: 'CC-BY-SA-4.0',
    ageRating: '0',
    attribution:
      '«La joven tierra» (2012), Ehécatl Cabrera, CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/). Re-encoded for streaming, with frames and a preview cut by Mention.',
    rights: {
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:La_joven_tierra.webm',
      licensor: 'Ehécatl Cabrera',
      notes:
        'CC BY-SA 4.0: self-published work uploaded by author Ehécatl Cabrera on Wikimedia Commons under CC BY-SA 4.0 ({{self|cc-by-sa-4.0}}). Source WebM includes an embedded English WebVTT subtitle track. File: the Commons original (1920x1080 VP9/Opus). Audio remux: untagged → spa. Artwork: poster at 446 s (tall green cornstalks), backdrop at 407 s (misty green valley), preview from 405 s, 10 s. Legal approved 2026-12-18.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/5/5e/La_joven_tierra.webm',
      mime: 'video/webm',
      audioLanguage: 'es',
    },
    backdrop: { at: 407 },
    poster: { at: 446, centerX: 0.65 },
    trailer: { at: 405, seconds: 10 },
    spokenAudioLanguages: ['es'],
    subtitles: [
      {
        language: 'en',
        label: 'English',
        source: 'producer',
        credit: 'Ehécatl Cabrera',
        creditUrl: 'https://commons.wikimedia.org/wiki/File:La_joven_tierra.webm',
        license: { name: 'CC BY-SA 4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0/' },
      },
    ],
  },
  {
    slug: 'wayuu-sol-sal-sed',
    // Its title logo: the film's own title graphic, cut out by Mention to a transparent PNG (background removed, lettering unchanged).
    // Its title logo is a light ink (under 3:1 on the light page): a dark ground there.
    logoInk: 'light',
    titleLogos: titleLogo(
      'wayuu-sol-sal-sed.png',
      'WAYUU SOL SAL SED',
      'WAYUU – Sol Sal Sed',
      'adapted',
    ),
    kind: 'short',
    title: 'WAYUU – Sol Sal Sed',
    synopsis: [
      en(
        "In Colombia's arid La Guajira peninsula, Wayuu families share firsthand testimonies of chronic water scarcity, food insecurity and child malnutrition, while defending their ancestral territory and dignity.",
      ),
      es(
        'En la árida península de La Guajira, en Colombia, familias wayuu relatan en primera persona la falta crónica de agua, el hambre y la desnutrición infantil mientras defienden su territorio ancestral y su dignidad.',
      ),
      ca(
        "A l'àrida península de La Guajira, a Colòmbia, famílies wayuu relaten en primera persona la manca crònica d'aigua, la fam i la desnutrició infantil mentre defensen el seu territori ancestral i la seva dignitat.",
      ),
      fr(
        "Dans la péninsule aride de La Guajira, en Colombie, des familles wayuu témoignent du manque chronique d'eau, de la faim et de la malnutrition infantile tout en défendant leur territoire ancestral et leur dignité.",
      ),
      de(
        'Auf der trockenen Halbinsel La Guajira in Kolumbien berichten Wayuu-Familien aus erster Hand von chronischem Wassermangel, Hunger und Kinderunterernährung, während sie ihr angestammtes Land und ihre Würde verteidigen.',
      ),
      it(
        "Nell'arida penisola de La Guajira, in Colombia, le famiglie wayuu raccontano in prima persona la cronica scarsità d'acqua, la fame e la malnutrizione infantile mentre difendono il proprio territorio ancestrale e la propria dignità.",
      ),
      pt(
        'Na árida península de La Guajira, na Colômbia, famílias wayuu relatam em primeira pessoa a falta crônica de água, a fome e a desnutrição infantil enquanto defendem seu território ancestral e sua dignidade.',
      ),
      ar(
        'في شبه جزيرة لا غواخيرا القاحلة في كولومبيا، تروي عائلات الوايو شهاداتها المباشرة حول شح المياه المزمن والجوع وسوء تغذية الأطفال، بينما تدافع عن أرضها التاريخية وكرامتها.',
      ),
      hi(
        'कोलंबिया के शुष्क ला गुआजिरा प्रायद्वीप में वायू परिवार पानी की भारी कमी, भुखमरी और बाल कुपोषण की आपबीती साझा करते हैं, साथ ही अपनी पैतृक भूमि और सम्मान की रक्षा की आवाज उठाते हैं।',
      ),
      bn(
        'কলম্বিয়ার শুষ্ক লা গুয়াজিরা উপদ্বীপে ওয়াইউ পরিবারগুলো তীব্র পানিসংকট, ক্ষুধা ও শিশু অপুষ্টির প্রত্যক্ষ অভিজ্ঞতা তুলে ধরে এবং তাদের পৈতৃক ভূমি ও মর্যাদা রক্ষার সংগ্রাম জানায়।',
      ),
      ja(
        'コロンビアの乾燥地帯ラ・グアヒラ半島で、ワユー族の家族が深刻な水不足や飢え、子どもの栄養失調を自らの言葉で語り、先祖伝来の土地と尊厳を守る闘いを伝える短編ドキュメンタリー。',
      ),
      zh(
        '在哥伦比亚干旱的拉瓜希拉半岛，瓦尤族家庭亲口讲述长期缺水、饥饿与儿童营养不良的困境，同时坚守祖先的土地与尊严。',
      ),
      id(
        'Di semenanjung kering La Guajira, Kolombia, keluarga-keluarga Wayuu menuturkan langsung krisis air berkepanjangan, kelaparan, dan gizi buruk anak sambil mempertahankan tanah leluhur serta martabat mereka.',
      ),
      ru(
        'На засушливом полуострове Ла-Гуахира в Колумбии семьи народа вайю рассказывают о хронической нехватке воды, голоде и недоедании детей, отстаивая свои исконные земли и человеческое достоинство.',
      ),
      tr(
        "Kolombiya'nın kurak La Guajira yarımadasında Wayuu aileleri, kronik su kıtlığı, açlık ve çocuklarda yetersiz beslenmeye dair tanıklıklarını paylaşırken atalarının topraklarını ve onurlarını savunuyor.",
      ),
    ],
    year: 2020,
    runtimeMinutes: 7,
    director: 'Comisión Interamericana de Derechos Humanos (CIDH)',
    genres: ['documentary'],
    licenseId: 'CC-BY-3.0',
    ageRating: '0',
    attribution:
      '«WAYUU – Sol Sal Sed» (2020), Comisión Interamericana de Derechos Humanos (CIDH), CC BY 3.0 (https://creativecommons.org/licenses/by/3.0/). Re-encoded for streaming, with frames and a preview cut by Mention.',
    rights: {
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:WAYUU_-_Sol_Sal_Sed.webm',
      licensor: 'Comisión Interamericana de Derechos Humanos (CIDH)',
      notes:
        'CC BY 3.0: verified on CIDH official YouTube channel and Wikimedia Commons. End credits inspected by Legan: CIDH end card only, no third-party music or archival footage. No institutional CIDH/OEA logo used as titleLogo. Spanish narration with Wayuunaiki testimonies (burned-in Spanish subtitles in film). File: the Commons original (1920x1080 VP9/Opus). Audio remux: tagged eng → spa. Artwork: poster at 30 s (Wayuu elder and child), backdrop at 206 s (salt flats), preview from 10 s, 10 s. Legal approved 2026-12-18.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/1/16/WAYUU_-_Sol_Sal_Sed.webm',
      mime: 'video/webm',
      audioLanguage: 'es',
    },
    backdrop: { at: 206 },
    poster: { at: 30, centerX: 0.62 },
    trailer: { at: 10, seconds: 10 },
    spokenAudioLanguages: ['es'],
  },
  {
    slug: 'buscando-lugar',
    kind: 'short',
    title: 'Buscando lugar',
    synopsis: [
      en(
        'In the sugarcane town of Atencingo, Puebla, three rural theater performers reflect on work, land and survival as they search for a place of their own in an unequal world.',
      ),
      es(
        'En el pueblo cañero de Atencingo, en Puebla, tres actores rurales reflexionan sobre el trabajo, la tierra y la supervivencia mientras buscan su propio lugar en un mundo desigual.',
      ),
      ca(
        "Al poble canyer d'Atencingo, a Puebla, tres actors rurals reflexionen sobre la feina, la terra i la supervivència mentre busquen el seu propi lloc en un món desigual.",
      ),
      fr(
        "Dans la ville sucrière d'Atencingo, dans l'État de Puebla, trois comédiens ruraux s'interrogent sur le travail, la terre et la survie en cherchant leur place dans un monde inégal.",
      ),
      de(
        'In der Zuckerrohrstadt Atencingo im mexikanischen Bundesstaat Puebla denken drei ländliche Schauspieler über Arbeit, Land und Überleben nach, auf der Suche nach einem eigenen Platz in einer ungleichen Welt.',
      ),
      it(
        'Nella cittadina della canna da zucchero di Atencingo, a Puebla, tre attori rurali riflettono sul lavoro, sulla terra e sulla sopravvivenza mentre cercano il proprio posto in un mondo diseguale.',
      ),
      pt(
        'Na cidade canavieira de Atencingo, em Puebla, três atores rurais refletem sobre o trabalho, a terra e a sobrevivência enquanto buscam seu próprio lugar em um mundo desigual.',
      ),
      ar(
        'في بلدة أتينسينغو الزراعية بولاية بويبلا المكسيكية، يتأمل ثلاثة ممثلين ريفيين في العمل والأرض والبقاء بينما يبحثون عن مكان لهم في عالم غير متكافئ.',
      ),
      hi(
        'पुएब्ला के गन्ना उत्पादक कस्बे अतेंसिंगो में तीन ग्रामीण रंगकर्मी काम, जमीन और जीवन संघर्ष पर विचार करते हैं, जब वे एक असमान दुनिया में अपनी जगह तलाशते हैं।',
      ),
      bn(
        'মেক্সিকোর পুয়েবলার আখচাষি শহর আতেনসিঙ্গোতে তিনজন গ্রামীণ মঞ্চশিল্পী শ্রম, জমি ও টিকে থাকার সংগ্রাম নিয়ে ভাবেন এবং এক অসম পৃথিবীতে নিজেদের স্থান খুঁজে ফেরেন।',
      ),
      ja(
        'メキシコ・プエブラ州のサトウキビの町アテンシンゴで、農村の3人の劇団員が労働と土地、暮らしを見つめながら、不平等な社会の中で自分たちの居場所を探し求める記録。',
      ),
      zh(
        '在墨西哥普埃布拉州的甘蔗小镇阿滕辛戈，三位乡村戏剧演员在思考劳动、土地与生计的同时，在一个不平等的世界里寻找属于自己的位置。',
      ),
      id(
        'Di kota perkebunan tebu Atencingo, Puebla, tiga pemain teater pedesaan merenungkan kerja, tanah, dan perjuangan bertahan hidup saat mereka mencari tempat sendiri di dunia yang timpang.',
      ),
      ru(
        'В сахарном посёлке Атенсинго в штате Пуэбла трое сельских актёров размышляют о труде, земле и выживании, пытаясь найти своё место в несправедливом мире.',
      ),
      tr(
        "Puebla'nın şeker kamışı kasabası Atencingo'da üç kırsal tiyatro oyuncusu, eşitsiz bir dünyada kendilerine ait bir yer ararken emek, toprak ve hayatta kalma üzerine düşünüyor.",
      ),
    ],
    year: 2010,
    runtimeMinutes: 16,
    director: 'Ehécatl Cabrera',
    genres: ['documentary'],
    licenseId: 'CC-BY-SA-4.0',
    ageRating: '0',
    attribution:
      '«Buscando lugar» (2010), Ehécatl Cabrera, CC BY-SA 4.0 (https://creativecommons.org/licenses/by-sa/4.0/). Re-encoded for streaming, with frames and a preview cut by Mention.',
    rights: {
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:Buscando_lugar.webm',
      licensor: 'Ehécatl Cabrera',
      notes:
        'CC BY-SA 4.0: uploaded directly by author Ehecatl-c on Wikimedia Commons under CC BY-SA 4.0. Approved by Legan. Film carries burned-in English subtitles on dialogue segments. File: the Commons original (640x360 VP9/Opus). Audio remux: untagged → spa. Artwork: poster at 402 s (campesino in hat), backdrop at 42 s (sugarcane field sunset), preview from 42 s, 10 s. Legal approved 2026-12-18.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/e/e5/Buscando_lugar.webm',
      mime: 'video/webm',
      audioLanguage: 'es',
    },
    backdrop: { at: 42 },
    poster: { at: 402, centerX: 0.36 },
    trailer: { at: 42, seconds: 10 },
    spokenAudioLanguages: ['es'],
  },
  // ─── Public domain batch PD-A1 (silent films) ────────────────────────────
  {
    slug: 'le-voyage-dans-la-lune',
    // Its title logo: white "LE VOYAGE DANS LA LUNE" cut from the film's own title card; the Star Film line is excluded.
    logoInk: 'light',
    titleLogos: [
      {
        language: 'fr',
        title: 'Le Voyage dans la Lune',
        alt: 'Le Voyage dans la Lune',
        source: 'adapted',
        original: true,
        asset: 'le-voyage-dans-la-lune.png',
      },
    ],
    kind: 'short',
    title: 'Le Voyage dans la Lune',
    synopsis: [
      en(
        "Professor Barbenfouillis and his fellow astronomers build a cannon and a capsule to travel to the Moon. On arrival they meet the strange Selenites, are captured and manage to escape, falling back to Earth and splashing down in the ocean. Georges Méliès's 1902 silent fantasy, a landmark of early cinema famous for its hand-painted sets and camera tricks.",
      ),
      es(
        'El profesor Barbenfouillis y sus colegas astrónomos construyen un cañón y una cápsula para viajar a la Luna. Al llegar conocen a los extraños selenitas, son capturados y logran escapar, cayendo de vuelta a la Tierra y amerizando en el océano. La fantasía muda de Georges Méliès de 1902, un hito del primer cine, famosa por sus decorados pintados a mano y sus trucos de cámara.',
      ),
      ar(
        'يبني البروفيسور باربنفوي وزملاؤه الفلكيون مدفعًا وكبسولة للسفر إلى القمر. وعند وصولهم يلتقون بالسيلينيت الغريبين، فيُؤسرون ثم ينجحون في الفرار، ويسقطون عائدين إلى الأرض ويهبطون في المحيط. فيلم الخيال الصامت لجورج ميلييس عام 1902، وهو علامة فارقة في بدايات السينما، اشتهر بديكوراته المرسومة يدويًا وحيله السينمائية.',
      ),
      bn(
        'অধ্যাপক বারবেনফুই ও তাঁর জ্যোতির্বিজ্ঞানী সহকর্মীরা চাঁদে যাওয়ার জন্য একটি কামান ও একটি ক্যাপসুল তৈরি করেন। সেখানে পৌঁছে তাঁরা অদ্ভুত সেলেনীয়দের দেখা পান, বন্দি হন এবং পালাতে সক্ষম হন; তারপর পৃথিবীতে ফিরে এসে মহাসাগরে নামেন। জর্জ মেলিয়েসের ১৯০২ সালের নির্বাক কল্পকাহিনি, প্রারম্ভিক চলচ্চিত্রের এক মাইলফলক, যা হাতে আঁকা সেট ও ক্যামেরার কৌশলের জন্য বিখ্যাত।',
      ),
      ca(
        "El professor Barbenfouillis i els seus col·legues astrònoms construeixen un canó i una càpsula per viatjar a la Lluna. En arribar coneixen els estranys selenites, són capturats i aconsegueixen escapar, caient de nou a la Terra i ameritzant a l'oceà. La fantasia muda de Georges Méliès de 1902, una fita del primer cinema, famosa pels seus decorats pintats a mà i els seus trucs de càmera.",
      ),
      de(
        "Professor Barbenfouillis und seine Astronomenkollegen bauen eine Kanone und eine Kapsel, um zum Mond zu reisen. Dort begegnen sie den seltsamen Seleniten, werden gefangen genommen und können fliehen; sie fallen zur Erde zurück und landen im Ozean. Georges Méliès' Stummfilm-Fantasie von 1902, ein Meilenstein des frühen Kinos, berühmt für ihre handgemalten Kulissen und Kameratricks.",
      ),
      fr(
        "Le professeur Barbenfouillis et ses collègues astronomes construisent un canon et un obus pour voyager jusqu'à la Lune. À leur arrivée, ils rencontrent les étranges Sélénites, sont capturés et parviennent à s'échapper, retombant sur Terre et amerrissant dans l'océan. La féerie muette de Georges Méliès (1902), un jalon des débuts du cinéma, célèbre pour ses décors peints à la main et ses trucages.",
      ),
      hi(
        'प्रोफ़ेसर बार्बेनफ़ुई और उनके खगोलशास्त्री साथी चाँद तक जाने के लिए एक तोप और एक कैप्सूल बनाते हैं। वहाँ पहुँचकर उनकी मुलाक़ात अजीब सेलेनाइट्स से होती है, वे बंदी बना लिए जाते हैं और भाग निकलते हैं, फिर पृथ्वी पर लौटकर महासागर में उतरते हैं। जॉर्ज मेलिएस की 1902 की मूक फ़ैंटेसी, शुरुआती सिनेमा का एक मील का पत्थर, जो हाथ से रंगे सेट और कैमरा ट्रिक्स के लिए मशहूर है।',
      ),
      id(
        'Profesor Barbenfouillis dan rekan-rekan astronomnya membangun meriam dan kapsul untuk pergi ke Bulan. Setibanya di sana mereka bertemu para Selenite yang aneh, ditawan, lalu berhasil melarikan diri, jatuh kembali ke Bumi dan mendarat di lautan. Film fantasi bisu Georges Méliès tahun 1902, tonggak awal perfilman, yang terkenal karena dekorasi yang dilukis tangan dan trik kameranya.',
      ),
      it(
        "Il professor Barbenfouillis e i suoi colleghi astronomi costruiscono un cannone e una capsula per viaggiare fino alla Luna. All'arrivo incontrano gli strani Seleniti, vengono catturati e riescono a fuggire, ricadendo sulla Terra e ammarando nell'oceano. La fantasia muta di Georges Méliès del 1902, una pietra miliare del primo cinema, celebre per le scenografie dipinte a mano e i trucchi di macchina.",
      ),
      ja(
        'バルベンフーイ教授と天文学者の仲間たちは、月へ行くために大砲とカプセルを作る。月に着いた一行は奇妙な月世界の住人セレナイトたちに出会い、捕らえられるが脱出に成功し、地球へ落ちて海に着水する。手描きのセットとカメラトリックで知られる、ジョルジュ・メリエスによる1902年のサイレント・ファンタジー。映画草創期の画期的な作品。',
      ),
      pt(
        'O professor Barbenfouillis e seus colegas astrônomos constroem um canhão e uma cápsula para viajar até a Lua. Ao chegar, encontram os estranhos selenitas, são capturados e conseguem escapar, caindo de volta à Terra e amerissando no oceano. A fantasia muda de Georges Méliès de 1902, um marco do cinema pioneiro, famosa por seus cenários pintados à mão e seus truques de câmera.',
      ),
      ru(
        'Профессор Барбенфуй и его коллеги-астрономы строят пушку и капсулу, чтобы отправиться на Луну. Там они встречают странных селенитов, попадают в плен, но сбегают, падают обратно на Землю и приводняются в океане. Немая фантазия Жоржа Мельеса 1902 года — веха раннего кино, знаменитая расписанными вручную декорациями и трюками с камерой.',
      ),
      tr(
        "Profesör Barbenfouillis ve astronom arkadaşları Ay'a gitmek için bir top ve bir kapsül yapar. Oraya vardıklarında tuhaf Selenitlerle karşılaşır, esir düşer ve kaçmayı başarırlar; Dünya'ya geri düşüp okyanusa inerler. Georges Méliès'nin 1902 tarihli sessiz fantastik filmi, erken sinemanın dönüm noktalarından biri; elle boyanmış dekorları ve kamera hileleriyle ünlüdür.",
      ),
      zh(
        '巴比弗耶教授和他的天文学家同伴们造了一门大炮和一个太空舱，准备前往月球。到达后，他们遇到了奇异的月球人，被俘后又成功逃脱，最后落回地球并坠入大海。乔治·梅里爱1902年的这部默片幻想片是早期电影的里程碑，以手绘布景和摄影特技闻名。',
      ),
    ],
    year: 1902,
    runtimeMinutes: 13,
    director: 'Georges Méliès',
    genres: ['fantasy', 'science-fiction'],
    licenseId: 'PDM',
    ageRating: '0',
    attribution:
      "Le Voyage dans la Lune (1902), directed by Georges Méliès. Public domain. Title logo cut out by Mention from the film's own title card.",
    rights: {
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:Le_Voyage_dans_la_Lune_(1902).webm',
      licensor: 'Public domain',
      notes:
        'Public domain worldwide: Georges Méliès died in 1938 (more than 80 years p.m.a.; Commons PD-old-80-expired). Approved by Legal for worldwide release (2026-12-18, A1-1). Only the original black-and-white version is used: the 2011 hand-coloured restoration (A1-1b) is excluded because of possible restoration/derivative rights. Silent, no audio stream. Artwork: frames of the film, no AI imagery. All ages: content-based (Oxy editorial).',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/6/6d/Le_Voyage_dans_la_Lune_%281902%29.webm',
      mime: 'video/webm',
    },
    backdrop: { at: 330 },
    poster: { at: 420, centerX: 0.5 },
    trailer: { at: 326, seconds: 12 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'the-great-train-robbery',
    // Its title logo: the film's own title lettering "THE GREAT TRAIN ROBBERY" cut from its title card; the small trade mark above it is excluded.
    logoInk: 'light',
    titleLogos: [
      {
        language: 'en',
        title: 'The Great Train Robbery',
        alt: 'The Great Train Robbery',
        source: 'adapted',
        original: true,
        asset: 'the-great-train-robbery.png',
      },
    ],
    kind: 'short',
    title: 'The Great Train Robbery',
    synopsis: [
      en(
        "A gang of outlaws overpowers a telegraph operator, holds up a train, robs its passengers and escapes with the loot. A posse sets out in pursuit, and the chase ends in a shootout in the woods. Edwin S. Porter's 1903 silent Western, a pioneering narrative film of early American cinema.",
      ),
      es(
        'Una banda de forajidos reduce a un telegrafista, asalta un tren, roba a sus pasajeros y huye con el botín. Un grupo de hombres sale en su persecución y la caza termina en un tiroteo en el bosque. El wéstern mudo de Edwin S. Porter de 1903, una película narrativa pionera del primer cine estadounidense.',
      ),
      ar(
        'تتغلّب عصابة من الخارجين عن القانون على عامل التلغراف، وتسطو على قطار وتسرق ركابه ثم تفر بالغنائم. تنطلق مجموعة من الرجال في مطاردتهم، وينتهي المطارد بإطلاق نار في الغابة. فيلم الغرب الأمريكي الصامت لإدوين بورتر عام 1903، وهو فيلم سردي رائد في بدايات السينما الأمريكية.',
      ),
      bn(
        'একদল দস্যু একজন টেলিগ্রাফ কর্মীকে কাবু করে, একটি ট্রেনে ডাকাতি করে, যাত্রীদের সর্বস্ব লুট করে এবং লুটের মাল নিয়ে পালিয়ে যায়। একদল মানুষ তাদের পিছু ধাওয়া করে, আর সেই ধাওয়া বনের মধ্যে গোলাগুলিতে শেষ হয়। এডউইন এস. পোর্টারের ১৯০৩ সালের নির্বাক ওয়েস্টার্ন, প্রারম্ভিক আমেরিকান চলচ্চিত্রের একটি পথিকৃৎ কাহিনিচিত্র।',
      ),
      ca(
        "Una banda de bandits redueix un telegrafista, assalta un tren, roba els passatgers i fuig amb el botí. Un grup d'homes surt a perseguir-los i la cacera acaba en un tiroteig al bosc. El western mut d'Edwin S. Porter de 1903, una pel·lícula narrativa pionera del primer cinema nord-americà.",
      ),
      de(
        'Eine Bande von Gesetzlosen überwältigt einen Telegrafisten, überfällt einen Zug, beraubt die Fahrgäste und flieht mit der Beute. Ein Aufgebot nimmt die Verfolgung auf, und die Jagd endet in einer Schießerei im Wald. Edwin S. Porters Stummfilm-Western von 1903, ein bahnbrechender Erzählfilm des frühen amerikanischen Kinos.',
      ),
      fr(
        "Une bande de hors-la-loi maîtrise un télégraphiste, attaque un train, dépouille ses passagers et s'enfuit avec le butin. Un groupe d'hommes se lance à leur poursuite, et la chasse s'achève par une fusillade dans les bois. Le western muet d'Edwin S. Porter (1903), un film narratif pionnier des débuts du cinéma américain.",
      ),
      hi(
        'डाकुओं का एक गिरोह एक टेलीग्राफ़ कर्मचारी को काबू करता है, एक ट्रेन को लूटता है, यात्रियों से सामान छीनता है और लूट लेकर भाग जाता है। लोगों का एक दल उनका पीछा करता है और यह पीछा जंगल में गोलीबारी के साथ खत्म होता है। एडविन एस. पोर्टर की 1903 की मूक वेस्टर्न फ़िल्म, शुरुआती अमेरिकी सिनेमा की एक अग्रणी कथा-फ़िल्म।',
      ),
      id(
        'Sekelompok penjahat melumpuhkan seorang petugas telegraf, merampok sebuah kereta, merampas barang para penumpang, dan kabur membawa hasil rampokan. Sekelompok orang mengejar mereka, dan pengejaran itu berakhir dengan baku tembak di hutan. Film koboi bisu Edwin S. Porter tahun 1903, film naratif perintis dari awal perfilman Amerika.',
      ),
      it(
        "Una banda di fuorilegge sopraffà un telegrafista, assalta un treno, rapina i passeggeri e fugge con il bottino. Un gruppo di uomini si lancia all'inseguimento e la caccia si conclude con una sparatoria nel bosco. Il western muto di Edwin S. Porter del 1903, un film narrativo pionieristico del primo cinema americano.",
      ),
      ja(
        'ならず者の一味が電信係を取り押さえ、列車を襲って乗客から金品を奪い、戦利品を持って逃走する。追跡隊が彼らを追い、追撃は森の中の銃撃戦で終わる。エドウィン・S・ポーターによる1903年のサイレント西部劇。初期アメリカ映画を代表する先駆的な物語映画。',
      ),
      pt(
        'Um bando de fora da lei rende um telegrafista, assalta um trem, rouba os passageiros e foge com o produto do roubo. Um grupo de homens sai em perseguição, e a caçada termina em um tiroteio no bosque. O faroeste mudo de Edwin S. Porter de 1903, um filme narrativo pioneiro do cinema americano dos primeiros tempos.',
      ),
      ru(
        'Банда преступников одолевает телеграфиста, нападает на поезд, грабит пассажиров и скрывается с добычей. Отряд мужчин бросается в погоню, и преследование заканчивается перестрелкой в лесу. Немой вестерн Эдвина Портера 1903 года — новаторский сюжетный фильм раннего американского кино.',
      ),
      tr(
        "Bir haydut çetesi telgraf memurunu etkisiz hâle getirir, bir treni basar, yolcuları soyar ve ganimetle kaçar. Bir grup adam peşlerine düşer ve takip ormanda bir silahlı çatışmayla sona erer. Edwin S. Porter'ın 1903 tarihli sessiz western filmi, erken dönem Amerikan sinemasının öncü anlatılı filmlerinden biri.",
      ),
      zh(
        '一伙歹徒制服了电报员，抢劫了一列火车，抢走乘客的财物后带着赃物逃走。一队人马展开追捕，追逐最终在树林中的枪战里结束。埃德温·S·鲍特1903年的这部默片西部片，是美国早期电影中具有开创意义的叙事影片。',
      ),
    ],
    year: 1903,
    runtimeMinutes: 13,
    director: 'Edwin S. Porter',
    genres: ['drama'],
    licenseId: 'PDM',
    ageRating: '0',
    attribution:
      "The Great Train Robbery (1903), directed by Edwin S. Porter. Public domain. Title logo cut out by Mention from the film's own title card.",
    rights: {
      sourceUrl:
        'https://commons.wikimedia.org/wiki/File:The_Great_Train_Robbery_(1903),_Original_version.webm',
      licensor: 'Public domain',
      notes:
        'Public domain worldwide: Edwin S. Porter died in 1941 (more than 80 years p.m.a.; Commons PD-old + PD-US-expired). Approved by Legal for worldwide release (2026-12-18, A1-2). Original version, silent, no audio stream. Artwork: frames of the film, no AI imagery. All ages: a Western shootout without gore, content-based (Oxy editorial).',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/4/49/The_Great_Train_Robbery_%281903%29%2C_Original_version.webm',
      mime: 'video/webm',
    },
    backdrop: { at: 437 },
    poster: { at: 262, centerX: 0.569 },
    trailer: { at: 430, seconds: 12 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'symphonie-bizarre',
    // Its title logo: yellow "SYMPHONIE BIZARRE" cut from the film's own title card.
    logoInk: 'light',
    titleLogos: [
      {
        language: 'fr',
        title: 'Symphonie bizarre',
        alt: 'Symphonie bizarre',
        source: 'adapted',
        original: true,
        asset: 'symphonie-bizarre.png',
      },
    ],
    kind: 'short',
    title: 'Symphonie bizarre',
    synopsis: [
      en(
        "A street band in eccentric costumes marches and plays, then vanishes into the ground one musician at a time. Parasols open and close on their own, and a troupe of costumed performers gathers for a strange musical spectacle. Segundo de Chomón's 1909 silent trick film, full of playful early special effects and colour tinting.",
      ),
      es(
        'Una banda callejera con trajes excéntricos desfila y toca, y luego desaparece bajo tierra músico a músico. Las sombrillas se abren y se cierran solas, y una troupe de artistas disfrazados se reúne para un extraño espectáculo musical. El film de trucos mudo de Segundo de Chomón de 1909, lleno de juguetones efectos especiales primitivos y virajes de color.',
      ),
      ar(
        'تعزف فرقة شارع ترتدي أزياء غريبة الأطوار وتسير في موكب، ثم يختفي موسيقيوها تحت الأرض واحدًا تلو الآخر. تنفتح المظلات وتنغلق من تلقاء نفسها، وتجتمع فرقة من المؤدين بأزياء تنكرية لتقدّم عرضًا موسيقيًا عجيبًا. فيلم الحيل الصامت لسيغوندو دي شومون عام 1909، المليء بالمؤثرات الخاصة المبكرة المرحة وبالتلوين.',
      ),
      bn(
        'উদ্ভট পোশাক পরা একটি পথের বাদকদল বাজাতে বাজাতে এগোয়, তারপর একে একে মাটির নিচে অদৃশ্য হয়ে যায়। ছাতাগুলো নিজে থেকেই খোলে ও বন্ধ হয়, আর ছদ্মবেশী শিল্পীদের একটি দল এক অদ্ভুত সঙ্গীতানুষ্ঠানের জন্য জড়ো হয়। সেগুন্দো দে চোমোনের ১৯০৯ সালের নির্বাক কৌশল-চিত্র, যা কৌতুকপূর্ণ প্রারম্ভিক বিশেষ প্রভাব ও রঙের টোনে ভরা।',
      ),
      ca(
        "Una banda de carrer amb vestits excèntrics desfila i toca, i després desapareix sota terra músic a músic. Les ombrel·les s'obren i es tanquen soles, i una troupe d'artistes disfressats es reuneix per a un estrany espectacle musical. El film de trucs mut de Segundo de Chomón de 1909, ple d'efectes especials primitius juganers i viratges de color.",
      ),
      de(
        'Eine Straßenkapelle in exzentrischen Kostümen marschiert und spielt, dann verschwindet ein Musiker nach dem anderen im Boden. Sonnenschirme öffnen und schließen sich von selbst, und eine Truppe kostümierter Darsteller versammelt sich zu einem seltsamen musikalischen Spektakel. Segundo de Chomóns Stummfilm-Trickfilm von 1909, voller verspielter früher Spezialeffekte und Farbviragen.',
      ),
      fr(
        "Une fanfare de rue aux costumes excentriques défile et joue, puis disparaît sous terre, musicien après musicien. Des ombrelles s'ouvrent et se ferment toutes seules, et une troupe d'artistes costumés se réunit pour un étrange spectacle musical. Le film à trucs muet de Segundo de Chomón (1909), plein d'effets spéciaux primitifs pleins de fantaisie et de virages colorés.",
      ),
      hi(
        'अजीबोगरीब पोशाकें पहने सड़क का एक बैंड बजता हुआ आगे बढ़ता है, फिर एक-एक करके संगीतकार ज़मीन में गायब हो जाते हैं। छाते अपने आप खुलते और बंद होते हैं, और वेशभूषा पहने कलाकारों की एक टोली एक अजीब संगीत तमाशे के लिए इकट्ठा होती है। सेगुंदो दे चोमोन की 1909 की मूक ट्रिक फ़िल्म, जो चंचल शुरुआती विशेष प्रभावों और रंगों की टिंटिंग से भरी है।',
      ),
      id(
        'Sebuah grup musik jalanan dengan kostum nyentrik berbaris sambil bermain musik, lalu lenyap ke dalam tanah satu per satu. Payung-payung terbuka dan tertutup sendiri, dan sekelompok pemain berkostum berkumpul untuk pertunjukan musik yang aneh. Film trik bisu Segundo de Chomón tahun 1909, penuh efek khusus awal yang jenaka dan pewarnaan gambar.',
      ),
      it(
        'Una banda di strada in costumi eccentrici sfila e suona, poi scompare sottoterra un musicista alla volta. Gli ombrellini si aprono e si chiudono da soli, e una troupe di artisti in costume si riunisce per uno strano spettacolo musicale. Il film a trucchi muto di Segundo de Chomón del 1909, ricco di giocosi effetti speciali primitivi e viraggi di colore.',
      ),
      ja(
        '風変わりな衣装の街頭楽団が演奏しながら行進し、やがて楽士が一人ずつ地面の中へ消えていく。日傘はひとりでに開いたり閉じたりし、仮装した芸人たちが奇妙な音楽の見世物のために集まる。遊び心あふれる初期の特殊効果と色調の着色に満ちた、セグンド・デ・チョモンによる1909年のサイレント・トリック映画。',
      ),
      pt(
        'Uma banda de rua com trajes excêntricos desfila e toca, depois desaparece sob o chão, músico por músico. Sombrinhas se abrem e fecham sozinhas, e uma trupe de artistas fantasiados se reúne para um estranho espetáculo musical. O filme de truques mudo de Segundo de Chomón de 1909, cheio de divertidos efeitos especiais primitivos e viragens de cor.',
      ),
      ru(
        'Уличный оркестр в эксцентричных костюмах марширует и играет, а затем музыканты один за другим исчезают под землёй. Зонтики сами раскрываются и закрываются, и труппа ряженых артистов собирается на странное музыкальное представление. Немая трюковая картина Сегундо де Чомона 1909 года, полная игривых ранних спецэффектов и цветного тонирования.',
      ),
      tr(
        "Tuhaf kostümler giymiş bir sokak bandosu çalarak yürür, sonra müzisyenler birer birer yerin altına kaybolur. Şemsiyeler kendiliğinden açılıp kapanır ve kostümlü oyunculardan oluşan bir topluluk tuhaf bir müzik gösterisi için bir araya gelir. Segundo de Chomón'un 1909 tarihli sessiz hile filmi; oyuncu erken dönem özel efektler ve renk tonlamalarıyla doludur.",
      ),
      zh(
        '一支穿着古怪服装的街头乐队边走边演奏，随后乐手们一个接一个地消失在地下。阳伞自己张开又合上，一群装扮奇特的表演者聚在一起，呈现一场奇异的音乐表演。塞贡多·德·乔蒙1909年的这部默片特技片充满了俏皮的早期特效和染色画面。',
      ),
    ],
    year: 1909,
    runtimeMinutes: 4,
    director: 'Segundo de Chomón',
    genres: ['fantasy', 'comedy'],
    licenseId: 'PDM',
    ageRating: '0',
    attribution:
      "Symphonie bizarre (1909), directed by Segundo de Chomón. Public domain. Title logo cut out by Mention from the film's own title card.",
    rights: {
      sourceUrl:
        'https://commons.wikimedia.org/wiki/File:Segundo_de_Chomon-Symphonie_bizarre-1909.webm',
      licensor: 'Public domain',
      notes:
        'Public domain worldwide: Segundo de Chomón died in 1929 (more than 80 years p.m.a.; Commons PD-old-70-1923). Approved by Legal for worldwide release (2026-12-18, A1-5). Silent, no audio stream; hand-tinted print. Artwork: frames of the film, no AI imagery. All ages: content-based (Oxy editorial).',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/2/2e/Segundo_de_Chomon-Symphonie_bizarre-1909.webm',
      mime: 'video/webm',
    },
    backdrop: { at: 252 },
    poster: { at: 166, centerX: 0.5 },
    trailer: { at: 160, seconds: 12 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'valkaama',
    kind: 'movie',
    title: 'Valkaama',
    synopsis: [
      en(
        'Lasse, a wandering Swedish poet, sets out with his friend Ari on a final road trip through northern Finland in search of Valkaama, a half-remembered refuge from his childhood.',
      ),
      es(
        'Lasse, un poeta sueco nómada, emprende junto a su amigo Ari un último viaje por carretera hacia el norte de Finlandia en busca de Valkaama, un refugio casi olvidado de su infancia.',
      ),
      ar(
        'ينطلق لاسه، وهو شاعر سويدي متجوّل، برفقة صديقه آري في رحلة أخيرة عبر شمال فنلندا بحثًا عن «فالكاما»، ملاذ شبه منسي من طفولته.',
      ),
      bn(
        'ভবঘুরে সুইডিশ কবি লাসে তাঁর বন্ধু আরিকে নিয়ে উত্তর ফিনল্যান্ডের পথে শেষ যাত্রায় বের হন, শৈশবের আধো-মনে থাকা আশ্রয়স্থল ভালকামার খোঁজে।',
      ),
      ca(
        'En Lasse, un poeta suec nòmada, emprèn amb el seu amic Ari un últim viatge per carretera cap al nord de Finlàndia a la recerca de Valkaama, un refugi mig recordat de la seva infància.',
      ),
      de(
        'Der ruhelose schwedische Dichter Lasse bricht mit seinem Freund Ari zu einer letzten Reise in den Norden Finnlands auf – auf der Suche nach Valkaama, einem halb vergessenen Zufluchtsort aus seiner Kindheit.',
      ),
      fr(
        'Lasse, un poète suédois nomade, entreprend avec son ami Ari un dernier voyage à travers le nord de la Finlande à la recherche de Valkaama, un refuge presque oublié de son enfance.',
      ),
      hi(
        'भटकता हुआ स्वीडिश कवि लासे अपने दोस्त आरी के साथ उत्तरी फ़िनलैंड की एक आख़िरी सड़क यात्रा पर निकलता है, ताकि अपने बचपन की धुंधली यादों में बसे आश्रयस्थल वाल्कामा को खोज सके।',
      ),
      id(
        'Lasse, seorang penyair pengembara asal Swedia, melakukan perjalanan darat terakhir bersama sahabatnya Ari ke Finlandia utara demi mencari Valkaama, tempat perlindungan yang samar diingatnya dari masa kecil.',
      ),
      it(
        "Lasse, un poeta svedese nomade, parte con l'amico Ari per un ultimo viaggio attraverso il nord della Finlandia alla ricerca di Valkaama, un rifugio quasi dimenticato della sua infanzia.",
      ),
      ja(
        '放浪のスウェーデン人詩人ラッセは、友人アリとともにフィンランド北部への最後の旅に出る。幼少期の記憶の片隅に残る安息の地、ヴァルカーマを探して。',
      ),
      pt(
        'Lasse, um poeta sueco nômade, parte com o amigo Ari em uma última viagem pelo norte da Finlândia em busca de Valkaama, um refúgio quase esquecido de sua infância.',
      ),
      ru(
        'Бродячий шведский поэт Лассе вместе со своим другом Ари отправляется в последнее путешествие по северу Финляндии в поисках Валкаамы — полузабытого убежища из своего детства.',
      ),
      tr(
        "Gezgin İsveçli şair Lasse, çocukluğundan hayal meyal hatırladığı sığınak Valkaama'yı bulmak için arkadaşı Ari ile kuzey Finlandiya'ya doğru son bir yolculuğa çıkar.",
      ),
      zh(
        '漂泊的瑞典诗人拉塞与好友阿里踏上前往芬兰北部的最后旅程，去寻找童年记忆中若隐若现的避风港——瓦尔卡马。',
      ),
    ],
    year: 2010,
    runtimeMinutes: 93,
    director: 'Tim Baumann',
    genres: ['drama'],
    licenseId: 'CC-BY-SA-3.0',
    attribution:
      'Valkaama (2010), Tim Baumann (direction/script) & Hendrik Behnisch (story); music: Michael Georgi, Matthias Blazejak, audioscapist, Abandoned in August, and Lars P. Bordiehn / Meander — CC BY-SA 3.0. ' +
      RE_ENCODED,
    rights: {
      sourceUrl: 'https://www.valkaama.com/index.php?page=about&id=30&l=en',
      licensor: 'Tim Baumann / Valkaama',
      notes:
        'CC BY-SA 3.0 verified on valkaama.com About & Music pages and end-credit card (official Music page requires CC BY or CC BY-SA 3.0 for all soundtrack contributions). Approved by Legal (2026-12-19). File: Archive.org Valkaama_1080p.mp4 (854x480 H.264/AAC, untagged audio remuxed to en). Subtitles (en, es, de, fr, it, pl) converted from Archive.org SRTs to clean UTF-8 WebVTT. Artwork: frames of the film, no AI imagery.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://archive.org/download/valkaama/Valkaama_1080p.mp4',
      mime: 'video/mp4',
      audioLanguage: 'en',
    },
    backdrop: { at: 1500 },
    poster: { at: 3600, centerX: 0.45 },
    trailer: { at: 1495, seconds: 15 },
    subtitles: ['en', 'es', 'de', 'fr', 'it', 'pl'].map((language) => ({
      language,
      label: languageName(language),
      source: 'producer' as const,
      credit: 'Tim Baumann / Valkaama volunteer translators, CC BY-SA 3.0',
      creditUrl: 'https://archive.org/details/valkaama',
      license: { name: 'CC BY-SA 3.0', url: 'https://creativecommons.org/licenses/by-sa/3.0/' },
    })),
    spokenAudioLanguages: ['en'],
  },
  {
    slug: 'caminandes-llama-drama',
    kind: 'short',
    title: 'Caminandes 1: Llama Drama',
    synopsis: [
      en(
        'Koro, a Patagonian llama, tries to cross a lonely desert highway only to discover that the laws of physics and passing traffic are not on his side.',
      ),
      es(
        'Koro, una llama patagónica, intenta cruzar una carretera desierta y descubre que las leyes de la física y el tráfico no están de su lado.',
      ),
      ar(
        'يحاول اللاما الباتاغوني كورو عبور طريق صحراوي مقفر، ليكتشف أن قوانين الفيزياء وحركة المرور ليستا في صفه.',
      ),
      bn(
        'প্যাটাগোনিয়ার লামা কোরো একটি নির্জন মরু-মহাসড়ক পেরোতে গিয়ে বুঝতে পারে, পদার্থবিজ্ঞানের নিয়ম আর রাস্তার গাড়িঘোড়া মোটেও তার পক্ষে নয়।',
      ),
      ca(
        'En Koro, una llama patagona, intenta travessar una carretera deserta i descobreix que les lleis de la física i el trànsit no juguen a favor seu.',
      ),
      de(
        'Das patagonische Lama Koro versucht, eine einsame Wüstenstraße zu überqueren, und muss feststellen, dass weder die Physik noch der Verkehr auf seiner Seite sind.',
      ),
      fr(
        'Koro, un lama de Patagonie, tente de traverser une route déserte et découvre à ses dépens que les lois de la physique et la circulation ne jouent pas en sa faveur.',
      ),
      hi(
        'पैटागोनिया का लामा कोरो एक सुनसान रेगिस्तानी सड़क पार करने की कोशिश करता है, लेकिन जल्द ही समझ जाता है कि भौतिकी के नियम और गुज़रती गाड़ियाँ उसके साथ नहीं हैं।',
      ),
      id(
        'Koro, seekor llama Patagonia, berusaha menyeberangi jalan raya gurun yang sepi dan menyadari bahwa hukum fisika serta lalu lintas sama sekali tidak berpihak padanya.',
      ),
      it(
        'Koro, un lama della Patagonia, tenta di attraversare una strada deserta scoprendo che le leggi della fisica e il traffico non sono affatto dalla sua parte.',
      ),
      ja(
        'パタゴニアのラマ・コロが人気のない砂漠のハイウェイを渡ろうとするが、物理法則も行き交う車も味方してくれない。',
      ),
      pt(
        'Koro, uma lhama patagônica, tenta atravessar uma estrada deserta e descobre que as leis da física e o trânsito não estão do seu lado.',
      ),
      ru(
        'Патагонская лама Коро пытается перейти пустынную дорогу и убеждается, что законы физики и проезжающие машины совсем не на его стороне.',
      ),
      tr(
        'Patagonyalı lama Koro, ıssız bir çöl yolundan karşıya geçmeye çalışır ancak fizik kuralları da trafik de hiç ondan yana değildir.',
      ),
      zh(
        '巴塔哥尼亚的羊驼科罗试图穿过一条荒凉的沙漠公路，却发现物理定律和过往车辆全都不站在他这边。',
      ),
    ],
    year: 2013,
    runtimeMinutes: 2,
    director: 'Pablo Vazquez',
    genres: ['animation', 'comedy'],
    licenseId: 'CC-BY-3.0',
    ageRating: '0',
    attribution:
      '(CC) Blender Foundation | caminandes.com — Caminandes 1: Llama Drama (2013), directed by Pablo Vazquez (music: Jan Morgenstern). Licensed under CC BY 3.0. ' +
      RE_ENCODED,
    rights: {
      sourceUrl:
        'https://commons.wikimedia.org/wiki/File:Caminandes-_Llama_Drama_-_Short_Movie.ogv',
      licensor: 'Blender Foundation',
      notes:
        'CC BY 3.0 (Blender Foundation; original music by Jan Morgenstern). Approved by Legal (2026-12-19). No dialogue; untagged audio remuxed to zxx. All ages: content-based (Oxy editorial). File: Wikimedia 1080p VP9 transcode. ' +
        BLENDER_EXCLUSIONS,
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      ...commons1080p('d/d0', 'Caminandes-_Llama_Drama_-_Short_Movie.ogv'),
      audioLanguage: 'zxx',
    },
    backdrop: { at: 70 },
    poster: { at: 46, centerX: 0.5 },
    trailer: { at: 15, seconds: 12 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'caminandes-gran-dillama',
    // Its title logo: Blender Studio's own (https://studio.blender.org/files/public/logo/fe/da/fedad13fdb4918e53c24922d08f22998.png, published on https://studio.blender.org/projects/caminandes-2/), stored as published. A trademark, outside the film's license.
    logoInk: 'light',
    titleLogos: titleLogo(
      'caminandes-gran-dillama.png',
      'Caminandes',
      'Caminandes 2: Gran Dillama',
      'official',
    ),
    kind: 'short',
    title: 'Caminandes 2: Gran Dillama',
    synopsis: [
      en(
        'Out on the Patagonian steppe, Koro spots a bush of tempting berries just beyond an electric fence and tries every scheme he can think of to reach them.',
      ),
      es(
        'En la estepa patagónica, Koro divisa unas apetitosas bayas al otro lado de una valla electrificada e intenta de todo para alcanzarlas.',
      ),
      ar(
        'في سهوب باتاغونيا، يلمح كورو شجيرة توت شهية خلف سياج كهربائي، فيجرّب كل حيلة تخطر بباله للوصول إليها.',
      ),
      bn(
        'প্যাটাগোনিয়ার প্রান্তরে কোরো একটি বৈদ্যুতিক বেড়ার ওপারে লোভনীয় বেরি দেখতে পায় এবং সেগুলো নাগালে পেতে একের পর এক ফন্দি আঁটে।',
      ),
      ca(
        "A l'estepa patagona, en Koro veu unes baies ben temptadores a l'altra banda d'una tanca electrificada i prova tota mena d'invents per arribar-hi.",
      ),
      de(
        'In der patagonischen Steppe entdeckt Koro verlockende Beeren hinter einem Elektrozaun und lässt nichts unversucht, um an sie heranzukommen.',
      ),
      fr(
        'Dans la steppe patagonienne, Koro aperçoit un buisson de baies appétissantes derrière une clôture électrique et multiplie les ruses pour les atteindre.',
      ),
      hi(
        'पैटागोनिया के मैदान में कोरो को बिजली के बाड़ के उस पार ललचाने वाली बेरियाँ दिखती हैं, और वह उन तक पहुँचने के लिए हर जुगत आज़माता है।',
      ),
      id(
        'Di padang stepa Patagonia, Koro melihat semak buah beri yang menggoda tepat di balik pagar listrik dan mencoba segala akal untuk meraihnya.',
      ),
      it(
        'Nella steppa patagonica, Koro avvista un cespuglio di bacche invitanti oltre una recinzione elettrica e tenta ogni espediente per raggiungerle.',
      ),
      ja(
        'パタゴニアの草原で電気柵の向こうにおいしそうな木の実を見つけたコロは、ありとあらゆる手段で手に入れようと奮闘する。',
      ),
      pt(
        'Na estepe patagônica, Koro avista um arbusto de frutinhas tentadoras além de uma cerca elétrica e tenta de tudo para alcançá-las.',
      ),
      ru(
        'В патагонской степи Коро замечает куст аппетитных ягод за электрической изгородью и пускается на всевозможные ухищрения, чтобы до них добраться.',
      ),
      tr(
        'Patagonya bozkırında elektrikli bir çitin hemen ötesinde iştah açıcı meyveler gören Koro, onlara ulaşmak için aklına gelen her yolu dener.',
      ),
      zh(
        '在巴塔哥尼亚的草原上，科罗发现电网另一边有一丛诱人的浆果，于是绞尽脑汁想尽办法去够到它们。',
      ),
    ],
    year: 2013,
    runtimeMinutes: 2,
    director: 'Pablo Vazquez',
    genres: ['animation', 'comedy'],
    licenseId: 'CC-BY-SA-3.0',
    ageRating: '0',
    attribution:
      '(CC) Blender Institute | caminandes.com — Caminandes 2: Gran Dillama (2013), directed by Pablo Vazquez (music: Jan Morgenstern). Licensed under CC BY-SA 3.0. ' +
      RE_ENCODED +
      ' ' +
      BLENDER_LOGO_CREDIT,
    rights: {
      sourceUrl:
        'https://commons.wikimedia.org/wiki/File:Caminandes,_Gran_Dillama_-_Blender_Foundation.webm',
      licensor: 'Blender Institute',
      notes:
        'CC BY-SA 3.0 (Blender Institute; original music by Jan Morgenstern). Approved by Legal (2026-12-19). No dialogue; untagged audio remuxed to zxx. All ages: content-based (Oxy editorial). File: Commons 1080p WebM. ' +
        BLENDER_EXCLUSIONS,
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/8/8b/Caminandes%2C_Gran_Dillama_-_Blender_Foundation.webm',
      mime: 'video/webm',
      audioLanguage: 'zxx',
    },
    backdrop: { at: 50 },
    poster: { at: 20, centerX: 0.65 },
    trailer: { at: 45, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'big-buck-bunny',
    // Its title logo: Blender Studio's own (https://studio.blender.org/files/public/logo/fe/58/fe5874a710ec08e1cb5fab880cda06a7.png, published on https://studio.blender.org/projects/big-buck-bunny/), stored as published. A trademark, outside the film's license.
    logoInk: 'light',
    titleLogos: titleLogo('big-buck-bunny.png', 'Big Buck Bunny', 'Big Buck Bunny', 'official'),
    kind: 'short',
    title: 'Big Buck Bunny',
    synopsis: [
      en(
        "A gentle giant rabbit's peaceful morning in the forest is ruined by three bullying rodents, prompting him to devise an elaborate woodland comeback.",
      ),
      es(
        'La tranquila mañana en el bosque de un enorme y apacible conejo se ve arruinada por tres roedores abusones, lo que lo lleva a prepararles una elaborada lección.',
      ),
      ar(
        'يفسد ثلاثة قوارض متنمرين صباح أرنب عملاق مسالم في الغابة، فيقرّر إعداد ردّ بارع ومتقن ليلقّنهم درسًا لا يُنسى.',
      ),
      bn(
        'বনের শান্ত সকালটা তিন দুষ্টু তীক্ষ্ণদন্তী প্রাণীর উৎপাতে নষ্ট হয়ে যাওয়ায় এক বিশাল, শান্তস্বভাব খরগোশ তাদের উচিত শিক্ষা দিতে চমৎকার ফন্দি আঁটে।',
      ),
      ca(
        "El matí plàcid al bosc d'un conill gegant i pacífic queda espatllat per tres rosegadors buscabregues, cosa que el porta a preparar-los una lliçó ben enginyosa.",
      ),
      de(
        'Ein riesiger, sanftmütiger Hase lässt sich seinen ruhigen Morgen im Wald von drei fiesen Nagetieren verderben – bis er einen ausgeklügelten Gegenschlag plant.',
      ),
      fr(
        "La matinée paisible d'un énorme lapin débonnaire est gâchée par trois rongeurs malveillants, le poussant à leur préparer une revanche aussi ingénieuse qu'implacable.",
      ),
      hi(
        'जंगल में एक विशाल और शांत खरगोश की सुहानी सुबह तीन शरारती कृंतक बिगाड़ देते हैं, जिसके बाद वह उन्हें सबक़ सिखाने के लिए एक चतुर योजना बनाता है।',
      ),
      id(
        'Pagi damai seekor kelinci raksasa yang lembut di hutan dirusak oleh tiga pengerat pengganggu, membuatnya merancang balasan cerdik di tengah rimba.',
      ),
      it(
        'La tranquilla mattina nel bosco di un gigantesco coniglio pacifico viene rovinata da tre roditori prepotenti, spingendolo a escogitare una rivincita ingegnosa.',
      ),
      ja(
        '森で穏やかな朝を過ごしていた心優しい巨大なウサギが、いじめっ子の3匹の小動物に邪魔をされ、手の込んだ反撃を仕掛ける。',
      ),
      pt(
        'A manhã tranquila de um coelho gigante e pacífico na floresta é estragada por três roedores valentões, levando-o a planejar uma vingança elaborada.',
      ),
      ru(
        'Мирное утро огромного добродушного кролика в лесу портят трое наглых грызунов, и он решает проучить их с помощью хитроумного плана.',
      ),
      tr(
        'Ormanda huzurlu bir sabah geçiren uysal ve dev bir tavşanın keyfi üç zorba kemirgen tarafından kaçırılınca, onlara unutamayacakları akıllıca bir ders hazırlamaya koyulur.',
      ),
      zh(
        '一只性格温和的巨型兔子原本在森林里享受宁静的清晨，却遭到三只霸道啮齿动物的捉弄，于是决定布下巧妙机关反击它们。',
      ),
    ],
    year: 2008,
    runtimeMinutes: 11,
    director: 'Sacha Goedegebure',
    genres: ['animation', 'comedy'],
    licenseId: 'CC-BY-3.0',
    ageRating: '0',
    attribution:
      '(CC) Blender Foundation | peach.blender.org — Big Buck Bunny (2008), directed by Sacha Goedegebure (music: Jan Morgenstern). Licensed under CC BY 3.0. ' +
      RE_ENCODED +
      ' ' +
      BLENDER_LOGO_CREDIT,
    rights: {
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:Big_Buck_Bunny_4K.webm',
      licensor: 'Blender Foundation',
      notes:
        'CC BY 3.0 (Blender Foundation; original music by Jan Morgenstern). Approved by Legal (2026-12-19). No dialogue; untagged audio remuxed to zxx. All ages: content-based (Oxy editorial). File: Wikimedia 1080p VP9 transcode of Big_Buck_Bunny_4K.webm. ' +
        BLENDER_EXCLUSIONS,
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      ...commons1080p('c/c0', 'Big_Buck_Bunny_4K.webm'),
      audioLanguage: 'zxx',
    },
    backdrop: { at: 380 },
    poster: { at: 240, centerX: 0.5 },
    trailer: { at: 105, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'sintel',
    // Its title logo: Blender Studio's own (https://studio.blender.org/files/public/logo/53/cc/53cc6b8be42ff3d41aef6194fabe6f23.png, published on https://studio.blender.org/projects/sintel/), stored as published. A trademark, outside the film's license.
    logoInk: 'light',
    titleLogos: titleLogo('sintel.png', 'SINTEL', 'Sintel', 'official'),
    kind: 'short',
    title: 'Sintel',
    synopsis: [
      en(
        'A lonely young woman journeys across harsh lands in search of Scales, the baby dragon she once rescued and lost, until her quest leads to a devastating truth.',
      ),
      es(
        'Una joven solitaria recorre tierras inhóspitas en busca de Scales, la cría de dragón a la que cuidó y perdió, hasta enfrentarse a una verdad devastadora.',
      ),
      ar(
        'تقطع شابة وحيدة أراضي قاسية بحثًا عن «سكيلز»، التنين الصغير الذي أنقذته ذات يوم ثم فقدته، قبل أن تقودها رحلتها إلى حقيقة مفجعة.',
      ),
      bn(
        'একাকী এক তরুণী তার উদ্ধার করা ও হারিয়ে ফেলা বাচ্চা ড্রাগন স্কেলসের খোঁজে দুর্গম প্রান্তর পাড়ি দেয়, আর সেই যাত্রা তাকে এক মর্মন্তুদ সত্যের মুখোমুখি দাঁড় করায়।',
      ),
      ca(
        'Una jove solitària travessa terres inhòspites a la recerca de Scales, la cria de drac que va rescatar i perdre, fins que el seu viatge la mena a una veritat devastadora.',
      ),
      de(
        'Eine einsame junge Frau durchquert lebensfeindliche Lande auf der Suche nach Scales, dem jungen Drachen, den sie einst rettete und verlor – bis sie einer erschütternden Wahrheit begegnet.',
      ),
      fr(
        "Une jeune femme solitaire parcourt des terres hostiles à la recherche de Scales, le jeune dragon qu'elle avait recueilli puis perdu, jusqu'à affronter une vérité bouleversante.",
      ),
      hi(
        'एक अकेली युवती अपने बचाए और खोए हुए नन्हे ड्रैगन स्केल्स की तलाश में दुर्गम इलाक़ों की यात्रा करती है, जहाँ उसका सफ़र एक दिल दहला देने वाले सच तक पहुँचता है।',
      ),
      id(
        'Seorang perempuan muda yang kesepian melintasi negeri-negeri keras demi mencari Scales, anak naga yang pernah ia selamatkan lalu hilang, hingga perjalanannya mengungkap kebenaran yang memilukan.',
      ),
      it(
        'Una giovane solitaria attraversa terre ostili alla ricerca di Scales, il cucciolo di drago che aveva salvato e perduto, fino a imbattersi in una verità straziante.',
      ),
      ja(
        '孤独な少女が、かつて助けて失った子ドラゴン「スケールズ」を探して過酷な地を旅し、やがて衝撃の真実と向き合うことになる。',
      ),
      pt(
        'Uma jovem solitária atravessa terras inóspitas em busca de Scales, o filhote de dragão que ela resgatou e perdeu, até encarar uma verdade devastadora.',
      ),
      ru(
        'Одинокая девушка странствует по суровым землям в поисках Скейлса — детёныша дракона, которого она когда-то спасла и потеряла, — пока поиски не приводят её к сокрушительной правде.',
      ),
      tr(
        "Yalnız bir genç kadın, bir zamanlar kurtarıp kaybettiği yavru ejderha Scales'i bulmak için çetin diyarları aşar; ancak arayışı onu yıkıcı bir gerçekle yüzleştirir.",
      ),
      zh(
        '一名孤独的少女穿越险恶之地，寻找她曾救下却又失散的幼龙“鳞片”，最终却面对一个令人心碎的真相。',
      ),
    ],
    year: 2010,
    runtimeMinutes: 15,
    director: 'Colin Levy',
    genres: ['animation', 'fantasy'],
    licenseId: 'CC-BY-3.0',
    attribution:
      '(CC) Blender Foundation | durian.blender.org — Sintel (2010), directed by Colin Levy (music: Jan Morgenstern). Licensed under CC BY 3.0. ' +
      RE_ENCODED +
      ' ' +
      BLENDER_LOGO_CREDIT,
    rights: {
      sourceUrl: 'https://archive.org/details/Sintel',
      licensor: 'Blender Foundation',
      notes:
        'CC BY 3.0 (Blender Foundation; original music by Jan Morgenstern). Approved by Legal (2026-12-19). File: Archive.org sintel-2048-stereo.mp4 (2048x872 H.264/AAC, audio tagged eng). Subtitles from Commons TimedText (CC BY-SA 4.0). ' +
        BLENDER_EXCLUSIONS,
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://archive.org/download/Sintel/sintel-2048-stereo.mp4',
      mime: 'video/mp4',
    },
    backdrop: { at: 720 },
    poster: { at: 60, centerX: 0.42 },
    trailer: { at: 325, seconds: 15 },
    subtitles: commonsTracks(
      'Sintel_movie_4K.webm',
      'ar bn cs da de el en es es-419 fi fr gl he hi hr hu id it ja mr nl no pa pl pt ro ru sk sq sv th tr uk zh-hans',
    ),
    spokenAudioLanguages: ['en'],
  },
  {
    slug: 'tears-of-steel',
    // Its title logo: Blender Studio's own (https://studio.blender.org/files/public/logo/d9/10/d910023b9c2157ebcc1416026f2b1a03.png, published on https://studio.blender.org/projects/tears-of-steel/), stored as published. A trademark, outside the film's license.
    logoInk: 'light',
    titleLogos: titleLogo('tears-of-steel.png', 'TEARS OF STEEL', 'Tears of Steel', 'official'),
    kind: 'short',
    title: 'Tears of Steel',
    synopsis: [
      en(
        'In a future Amsterdam besieged by destructive robots, a band of warriors and scientists attempts to recreate a crucial memory from the past to save the world.',
      ),
      es(
        'En una Ámsterdam futurista asediada por robots destructivos, un grupo de guerreros y científicos intenta recrear un recuerdo decisivo del pasado para salvar el mundo.',
      ),
      ar(
        'في أمستردام مستقبلية تحاصرها روبوتات مدمّرة، تحاول مجموعة من المحاربين والعلماء إعادة تمثيل ذكرى حاسمة من الماضي لإنقاذ العالم.',
      ),
      bn(
        'ধ্বংসাত্মক রোবটে ঘেরা ভবিষ্যতের আমস্টারডামে একদল যোদ্ধা ও বিজ্ঞানী পৃথিবীকে বাঁচাতে অতীতের একটি গুরুত্বপূর্ণ স্মৃতি নতুন করে ফিরিয়ে আনার চেষ্টা করে।',
      ),
      ca(
        'En una Amsterdam futurista assetjada per robots destructius, un grup de guerrers i científics intenta recrear un record decisiu del passat per salvar el món.',
      ),
      de(
        'In einem futuristischen Amsterdam, das von zerstörerischen Robotern belagert wird, versucht eine Gruppe aus Kämpfern und Wissenschaftlern, eine entscheidende Erinnerung nachzustellen, um die Welt zu retten.',
      ),
      fr(
        'Dans un Amsterdam futuriste assiégé par des robots destructeurs, un groupe de combattants et de scientifiques tente de recréer un souvenir décisif du passé pour sauver le monde.',
      ),
      hi(
        'विनाशकारी रोबोटों से घिरे भविष्य के एम्स्टर्डम में, योद्धाओं और वैज्ञानिकों का एक दल दुनिया को बचाने के लिए अतीत की एक निर्णायक याद को फिर से जीवंत करने की कोशिश करता है।',
      ),
      id(
        'Di Amsterdam masa depan yang dikepung robot-robot perusak, sekelompok pejuang dan ilmuwan berusaha menciptakan kembali satu kenangan penting dari masa lalu demi menyelamatkan dunia.',
      ),
      it(
        "In un'Amsterdam futuristica assediata da robot distruttivi, un gruppo di guerrieri e scienziati tenta di ricreare un ricordo decisivo del passato per salvare il mondo.",
      ),
      ja(
        '破壊的なロボットに包囲された未来のアムステルダムで、戦士と科学者の一団が世界を救うため、過去の決定的な記憶を再現しようとする。',
      ),
      pt(
        'Em uma Amsterdã futurista cercada por robôs destrutivos, um grupo de guerreiros e cientistas tenta recriar uma lembrança decisiva do passado para salvar o mundo.',
      ),
      ru(
        'В футуристическом Амстердаме, осаждённом разрушительными роботами, группа бойцов и учёных пытается воссоздать решающее воспоминание прошлого, чтобы спасти мир.',
      ),
      tr(
        "Yıkıcı robotların kuşattığı gelecekteki Amsterdam'da bir grup savaşçı ve bilim insanı, dünyayı kurtarmak için geçmişten kritik bir anıyı yeniden canlandırmaya çalışır.",
      ),
      zh(
        '在饱受毁灭性机器人围攻的未来阿姆斯特丹，一群战士和科学家试图重现一段关键的往昔记忆，以拯救世界。',
      ),
    ],
    year: 2012,
    runtimeMinutes: 12,
    director: 'Ian Hubert',
    genres: ['science-fiction'],
    licenseId: 'CC-BY-3.0',
    attribution:
      '(CC) Blender Foundation | mango.blender.org — Tears of Steel (2012), directed by Ian Hubert (music: Joram Letwory). Licensed under CC BY 3.0. ' +
      RE_ENCODED +
      ' ' +
      BLENDER_LOGO_CREDIT,
    rights: {
      sourceUrl:
        'https://commons.wikimedia.org/wiki/File:Tears_of_Steel_in_4k_-_Official_Blender_Foundation_release.webm',
      licensor: 'Blender Foundation',
      notes:
        'CC BY 3.0 (Blender Foundation; original music by Joram Letwory). Approved by Legal (2026-12-19). Untagged audio remuxed to en. File: Wikimedia 1080p VP9 transcode. Subtitles from Commons TimedText (CC BY-SA 4.0). ' +
        BLENDER_EXCLUSIONS,
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      ...commons1080p('1/10', 'Tears_of_Steel_in_4k_-_Official_Blender_Foundation_release.webm'),
      audioLanguage: 'en',
    },
    backdrop: { at: 550 },
    poster: { at: 200, centerX: 0.5 },
    trailer: { at: 195, seconds: 15 },
    subtitles: commonsTracks(
      'Tears_of_Steel_in_4k_-_Official_Blender_Foundation_release.webm',
      'ar de en fr pt-br',
    ),
    spokenAudioLanguages: ['en'],
  },
  {
    slug: 'elephants-dream',
    // Its title logo: Blender Studio's own (https://studio.blender.org/files/public/logo/b0/be/b0bee0f09fac84df04fab4f91b9458cd.png, published on https://studio.blender.org/projects/elephants-dream/), stored as published. A trademark, outside the film's license.
    logoInk: 'light',
    titleLogos: titleLogo('elephants-dream.png', 'elephants dream', 'Elephants Dream', 'official'),
    kind: 'short',
    title: 'Elephants Dream',
    synopsis: [
      en(
        'Proog and Emo journey through the surreal interior of a vast, living machine as their conflicting visions of reality collide.',
      ),
      es(
        'Proog y Emo recorren el interior surrealista de una gigantesca máquina viviente mientras sus percepciones enfrentadas de la realidad chocan sin remedio.',
      ),
      ar(
        'يجوب بروغ وإيمو أعماق آلة عملاقة نابضة بالحياة في عالم سريالي، بينما تتصادم رؤيتاهما المتناقضتان للواقع.',
      ),
      bn(
        'প্রুগ ও ইমো এক বিশাল জীবন্ত যন্ত্রের পরাবাস্তব অন্দরমহল ঘুরে বেড়ায়, আর বাস্তবতা নিয়ে তাদের পরস্পরবিরোধী দৃষ্টিভঙ্গির তীব্র সংঘাত ঘটে।',
      ),
      ca(
        "En Proog i l'Emo recorren l'interior surrealista d'una màquina gegantina i viva mentre les seves visions oposades de la realitat topen frontalment.",
      ),
      de(
        'Proog und Emo durchwandern das surreale Innere einer gewaltigen, lebendigen Maschine, während ihre gegensätzlichen Vorstellungen von der Wirklichkeit aufeinanderprallen.',
      ),
      fr(
        "Proog et Emo arpentent l'intérieur surréaliste d'une gigantesque machine vivante tandis que leurs visions opposées de la réalité entrent en collision.",
      ),
      hi(
        'प्रूग और ईमो एक विशाल, सजीव मशीन के अवास्तविक भीतर घूमते हैं, जहाँ वास्तविकता को लेकर उनके विरोधी दृष्टिकोण आपस में टकरा जाते हैं।',
      ),
      id(
        'Proog dan Emo menyusuri bagian dalam surealis dari sebuah mesin raksasa yang hidup, saat pandangan mereka yang bertolak belakang tentang kenyataan saling berbenturan.',
      ),
      it(
        "Proog ed Emo attraversano l'interno surreale di una gigantesca macchina vivente mentre le loro visioni opposte della realtà si scontrano.",
      ),
      ja(
        'プローグとエモは巨大な生きている機械のシュールな内部を進みながら、食い違う現実認識を激しくぶつけ合う。',
      ),
      pt(
        'Proog e Emo percorrem o interior surreal de uma gigantesca máquina viva enquanto suas visões conflitantes da realidade entram em choque.',
      ),
      ru(
        'Прог и Эмо бродят по сюрреалистическому нутру гигантской живой машины, пока их противоположные представления о реальности не сталкиваются лицом к лицу.',
      ),
      tr(
        'Proog ve Emo, devasa ve canlı bir makinenin gerçeküstü derinliklerinde ilerlerken gerçekliğe dair çatışan algıları karşı karşıya gelir.',
      ),
      zh('普鲁格与埃莫穿行在一台巨大活体机器的超现实内部，他们截然不同的现实认知随之激烈碰撞。'),
    ],
    year: 2006,
    runtimeMinutes: 11,
    director: 'Bassam Kurdali',
    genres: ['animation', 'science-fiction'],
    licenseId: 'CC-BY-2.5',
    attribution:
      '(CC) Blender Foundation | orange.blender.org — Elephants Dream (2006), directed by Bassam Kurdali (music: Jan Morgenstern). Licensed under CC BY 2.5. ' +
      RE_ENCODED +
      ' ' +
      BLENDER_LOGO_CREDIT,
    rights: {
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:Elephants_Dream_(2006)_1080p24.webm',
      licensor: 'Blender Foundation',
      notes:
        'CC BY 2.5 (Blender Foundation; original music by Jan Morgenstern). Approved by Legal (2026-12-19). Audio tagged eng. File: Wikimedia 1080p VP9 transcode. ' +
        BLENDER_EXCLUSIONS,
    },
    allowedCountries: null,
    featuredRank: null,
    download: commons1080p('2/28', 'Elephants_Dream_(2006)_1080p24.webm'),
    backdrop: { at: 45 },
    poster: { at: 495, centerX: 0.48 },
    trailer: { at: 40, seconds: 15 },
    spokenAudioLanguages: ['en'],
  },
  blender({
    slug: 'hero',
    // Its title logo: Blender Studio's own (https://studio.blender.org/files/public/logo/83/5f/835f5a09dffa13f60eb73185703bf29f.png, published on https://studio.blender.org/projects/hero/), stored as published. A trademark, outside the film's license.
    logoInk: 'light',
    titleLogos: titleLogo('hero.png', 'HERO', 'HERO', 'official'),
    title: 'HERO',
    synopsis: [
      en(
        'In a hand-drawn 2D animated adventure, a young pilot confronts a relentless rival and flies into a raging storm to protect his people.',
      ),
      es(
        'En una aventura de animación 2D dibujada a mano, un joven piloto se enfrenta a un rival implacable y se lanza a una tormenta feroz para proteger a los suyos.',
      ),
      ar(
        'في مغامرة رسوم متحركة ثنائية الأبعاد مرسومة يدويًا، يواجه طيّار شاب خصمًا لا يرحم ويقتحم عاصفة عاتية لحماية قومه.',
      ),
      bn(
        'হাতে আঁকা ২ডি অ্যানিমেটেড এই অভিযানে এক তরুণ বৈমানিক এক নাছোড়বান্দা প্রতিদ্বন্দ্বীর মুখোমুখি হয় এবং নিজের মানুষদের বাঁচাতে প্রবল ঝড়ের মধ্যে উড়ে যায়।',
      ),
      ca(
        "En una aventura d'animació 2D dibuixada a mà, un jove pilot s'enfronta a un rival implacable i s'endinsa en una tempesta furiosa per protegir la seva gent.",
      ),
      de(
        'In einem handgezeichneten 2D-Animationsabenteuer stellt sich ein junger Pilot einem gnadenlosen Rivalen und fliegt in einen tobenden Sturm, um sein Volk zu schützen.',
      ),
      fr(
        "Dans une aventure d'animation 2D dessinée à la main, un jeune pilote affronte un rival impitoyable et s'élance dans une tempête déchaînée pour protéger les siens.",
      ),
      hi(
        'हाथ से बने इस 2डी एनिमेटेड रोमांच में एक युवा पायलट एक निर्मम प्रतिद्वंद्वी का सामना करता है और अपने लोगों की रक्षा के लिए भीषण तूफ़ान में उड़ान भरता है।',
      ),
      id(
        'Dalam petualangan animasi 2D gambar tangan ini, seorang pilot muda menghadapi rival yang tak kenal ampun dan terbang menerjang badai dahsyat demi melindungi rakyatnya.',
      ),
      it(
        "In un'avventura d'animazione 2D disegnata a mano, un giovane pilota affronta un rivale spietato e vola nel cuore di una tempesta furiosa per proteggere la sua gente.",
      ),
      ja(
        '手描き2Dアニメーションの冒険活劇。若きパイロットが冷酷なライバルに立ち向かい、仲間を守るため激しい嵐の中へ飛び立つ。',
      ),
      pt(
        'Em uma aventura de animação 2D desenhada à mão, um jovem piloto enfrenta um rival implacável e voa rumo a uma tempestade feroz para proteger seu povo.',
      ),
      ru(
        'В рисованном 2D-приключении юный пилот бросает вызов безжалостному сопернику и устремляется в бушующий шторм, чтобы защитить свой народ.',
      ),
      tr(
        'El çizimi 2B animasyon macerasında genç bir pilot, acımasız bir rakiple yüzleşir ve halkını korumak için şiddetli bir fırtınanın içine uçar.',
      ),
      zh(
        '在这部手绘2D动画冒险短片中，一名年轻飞行员直面冷酷对手，冲入狂风暴雨之中守护自己的族人。',
      ),
    ],
    year: 2018,
    runtimeMinutes: 4,
    director: 'Daniel Martínez Lara',
    genres: ['animation', 'science-fiction'],
    notes:
      'CC BY 4.0 (Daniel Martínez Lara / Blender Studio). Approved by Legal (2026-12-19). No dialogue; audio wrongly tagged eng remuxed to zxx. File: Commons 2K WebM.',
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/a/a9/HERO_-_Blender_Open_Movie-full_movie.webm',
      mime: 'video/webm',
      audioLanguage: 'zxx',
    },
    backdrop: { at: 20 },
    poster: { at: 120, centerX: 0.55 },
    trailer: { at: 18, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  }),
  blender({
    slug: 'glass-half',
    // Its title logo: Blender Studio's own (https://studio.blender.org/files/public/logo/e4/ba/e4ba6b3e42c0904b59a06d20324016bd.png, published on https://studio.blender.org/projects/glass-half/), stored as published. A trademark, outside the film's license.
    logoInk: 'light',
    titleLogos: titleLogo('glass-half.png', 'GLASS HALF', 'Glass Half', 'official'),
    title: 'Glass Half',
    synopsis: [
      en(
        'Two opinionated art critics touring a modern gallery clash over every painting they see, turning a quiet exhibition into a duel of wildly opposite interpretations.',
      ),
      es(
        'Dos críticos de arte muy seguros de sí mismos recorren una galería moderna y chocan ante cada cuadro, convirtiendo una tranquila exposición en un duelo de interpretaciones opuestas.',
      ),
      ar(
        'يتصادم ناقدان فنيان متشبثان برأيهما أثناء تجوّلهما في معرض حديث حول كل لوحة يشاهدانها، فيحوّلان المعرض الهادئ إلى مبارزة من التأويلات المتناقضة.',
      ),
      bn(
        'একটি আধুনিক গ্যালারি ঘুরে দেখার সময় দুজন জেদি শিল্প-সমালোচক প্রতিটি চিত্রকর্ম নিয়ে তর্কে জড়িয়ে পড়েন, আর শান্ত প্রদর্শনীটি রূপ নেয় বিপরীত ব্যাখ্যার মজার দ্বন্দ্বে।',
      ),
      ca(
        "Dos crítics d'art ben tossuts recorren una galeria moderna i xoquen davant de cada quadre, convertint una exposició tranquil·la en un duel d'interpretacions radicalment oposades.",
      ),
      de(
        'Zwei meinungsstarke Kunstkritiker streifen durch eine moderne Galerie und geraten über jedes Gemälde aneinander, sodass die ruhige Ausstellung zu einem Duell gegensätzlicher Deutungen wird.',
      ),
      fr(
        "Deux critiques d'art sûrs d'eux parcourent une galerie moderne et s'opposent devant chaque tableau, transformant une exposition paisible en duel d'interprétations contraires.",
      ),
      hi(
        'आधुनिक कला दीर्घा में घूमते दो अड़ियल कला समीक्षक हर पेंटिंग पर आपस में भिड़ जाते हैं, और शांत प्रदर्शनी बिल्कुल विपरीत व्याख्याओं के मुकाबले में बदल जाती है।',
      ),
      id(
        'Dua kritikus seni yang keras kepala berkeliling galeri modern dan berselisih soal setiap lukisan yang mereka lihat, mengubah pameran tenang menjadi adu tafsir yang bertolak belakang.',
      ),
      it(
        "Due critici d'arte ostinati visitano una galleria moderna e si scontrano su ogni dipinto, trasformando una mostra tranquilla in un duello di interpretazioni opposte.",
      ),
      ja(
        '現代美術館を巡る頑固な2人の美術評論家が、目にする絵画ごとに激しく対立し、静かな展覧会が正反対の解釈合戦へと変わっていく。',
      ),
      pt(
        'Dois críticos de arte cheios de certezas percorrem uma galeria moderna e discordam diante de cada quadro, transformando uma exposição tranquila em um duelo de interpretações opostas.',
      ),
      ru(
        'Два самоуверенных арт-критика прогуливаются по современной галерее и спорят у каждой картины, превращая тихую выставку в поединок противоположных трактовок.',
      ),
      tr(
        'Modern bir galeriyi gezen iddialı iki sanat eleştirmeni, gördükleri her tablo üzerinde çatışarak sakin sergiyi taban tabana zıt yorumların düellosuna çevirir.',
      ),
      zh(
        '两位固执己见的艺术评论家在现代画廊参观时对每幅画都争论不休，将安静的展览变成了一场截然相反的解读对决。',
      ),
    ],
    year: 2015,
    runtimeMinutes: 3,
    director: 'Beorn Leonard',
    genres: ['animation', 'comedy'],
    ageRating: '0',
    notes:
      'CC BY 4.0 (Beorn Leonard / Blender Institute). Approved by Legal (2026-12-19). No dialogue; audio wrongly tagged eng remuxed to zxx. All ages: content-based (Oxy editorial). File: Commons 4K WebM.',
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/0/02/Glass_Half_-_Blender_Open_Movie-full_movie.webm',
      mime: 'video/webm',
      audioLanguage: 'zxx',
    },
    backdrop: { at: 135 },
    poster: { at: 18, centerX: 0.45 },
    trailer: { at: 30, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  }),
  {
    slug: 'wikiemakumeok-donk',
    kind: 'movie',
    title: 'WikiEmakumeOK DOnK',
    synopsis: [
      en(
        'Through a collective song and voices from across the Basque Country, this documentary traces the history and weekly gatherings of WikiEmakumeok, a grassroots group of editors working to close the gender gap on Wikipedia.',
      ),
      es(
        'A través de una canción colectiva y testimonios en distintas localidades de Euskadi, este documental recorre la historia y el trabajo semanal de WikiEmakumeok, el colectivo que lucha por reducir la brecha de género en Wikipedia.',
      ),
      ar(
        'من خلال أغنية جماعية وشهادات من مختلف أنحاء إقليم الباسك، يوثّق هذا الفيلم تاريخ مجموعة ويكي-إماكوميوك واجتماعاتها الأسبوعية لتقليص الفجوة بين الجنسين على ويكيبيديا.',
      ),
      bn(
        'একটি সম্মিলিত গান ও বাস্ক অঞ্চলের নানা প্রান্তের কণ্ঠস্বরের মধ্য দিয়ে এই প্রামাণ্যচিত্রটি উইকিমাকুমেওক দলের ইতিহাস ও উইকিপিডিয়ায় লিঙ্গবৈষম্য কমাতে তাদের সাপ্তাহিক প্রচেষ্টা তুলে ধরে।',
      ),
      ca(
        "A través d'una cançó col·lectiva i testimonis d'arreu d'Euskadi, aquest documental recorre la història i les trobades setmanals de WikiEmakumeok, un col·lectiu d'editores que treballa per reduir la bretxa de gènere a la Viquipèdia.",
      ),
      de(
        'Anhand eines gemeinsamen Liedes und Stimmen aus dem gesamten Baskenland zeichnet dieser Dokumentarfilm die Geschichte und die wöchentlichen Treffen von WikiEmakumeok nach, einem Kollektiv gegen den Gender-Gap in der Wikipedia.',
      ),
      fr(
        "À travers une chanson collective et des témoignages venus de tout le Pays basque, ce documentaire retrace l'histoire et les rencontres hebdomadaires de WikiEmakumeok, un collectif qui œuvre à réduire l'écart entre les genres sur Wikipédia.",
      ),
      hi(
        'एक सामूहिक गीत और बास्क क्षेत्र की विविध आवाज़ों के ज़रिये यह वृत्तचित्र विकीएमाकुमेओक के इतिहास और विकिपीडिया पर लैंगिक अंतर को पाटने के उनके साप्ताहिक अभियान को दर्शाता है।',
      ),
      id(
        'Melalui lagu bersama dan kesaksian dari berbagai penjuru Negeri Basque, dokumenter ini menelusuri sejarah dan pertemuan mingguan WikiEmakumeok dalam upaya menutup kesenjangan gender di Wikipedia.',
      ),
      it(
        'Attraverso una canzone collettiva e testimonianze da tutto il Paese Basco, questo documentario racconta la storia e gli incontri settimanali di WikiEmakumeok, il collettivo impegnato a ridurre il divario di genere su Wikipedia.',
      ),
      ja(
        '共同制作の歌とバスク各地の証言を通して、ウィキペディアのジェンダーギャップ解消に毎週取り組む編集者グループ「WikiEmakumeok」の歩みを追うドキュメンタリー。',
      ),
      pt(
        'Por meio de uma canção coletiva e depoimentos de todo o País Basco, este documentário acompanha a história e os encontros semanais do WikiEmakumeok, coletivo que atua para reduzir a disparidade de gênero na Wikipédia.',
      ),
      ru(
        'Через общую песню и голоса участниц со всей Страны Басков этот документальный фильм рассказывает об истории и еженедельных встречах коллектива WikiEmakumeok, сокращающего гендерный разрыв в Википедии.',
      ),
      tr(
        "Ortak bir şarkı ve Bask Bölgesi'nin dört bir yanından tanıklıklar aracılığıyla bu belgesel, Vikipedi'deki cinsiyet uçurumunu kapatmak için her hafta buluşan WikiEmakumeok topluluğunun hikâyesini anlatıyor.",
      ),
      zh(
        '这部纪录片借由一首集体创作的歌曲与巴斯克各地的访谈，记录了维基编辑团体 WikiEmakumeok 每周相聚、努力缩小维基百科性别差距的历程。',
      ),
    ],
    year: 2023,
    runtimeMinutes: 53,
    director:
      'Mentxu Ramilo Araujo, Marisa Barrena Larruzea, Marta Macho Stadler, Make Irigoyen Perurena, Nerea Uriarte Goitia',
    genres: ['documentary'],
    licenseId: 'CC-BY-SA-4.0',
    ageRating: '0',
    attribution:
      'WikiEmakumeOK DOnK (2023) — Josi Sierra Orrantia (production/editing) & co-directors Mentxu Ramilo Araujo, Marisa Barrena Larruzea, Marta Macho Stadler, Make Irigoyen Perurena, and Nerea Uriarte Goitia; original collaborative music — CC BY-SA 4.0. ' +
      RE_ENCODED,
    rights: {
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:WikiEmakumeOK_DOnK_ZINEBI65.webm',
      licensor: 'Josi Sierra Orrantia / WikiEmakumeok',
      notes:
        'CC BY-SA 4.0 (uploaded directly by producer/editor Josi Sierra Orrantia under {{self|cc-by-sa-4.0}}; original collaborative music and illustrations verified in end credits). Approved by Legal (2026-12-21). Basque and Spanish dialogue; untagged audio remuxed to eu. All ages: content-based (Oxy editorial). File: Wikimedia 1080p VP9 transcode. No Wikipedia/Wikimedia institutional logos used as titleLogo. Artwork: frames of the film, no AI imagery.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      ...commons1080p('7/77', 'WikiEmakumeOK_DOnK_ZINEBI65.webm'),
      audioLanguage: 'eu',
    },
    backdrop: { at: 2900 },
    poster: { at: 2100, centerX: 0.42 },
    trailer: { at: 2895, seconds: 15 },
    spokenAudioLanguages: ['eu', 'es'],
  },
  {
    slug: 'notre-jeu-the-cave-flower',
    kind: 'short',
    title: 'Notre Jeu: The Cave Flower',
    synopsis: [
      en(
        'After tumbling into a glowing underground cavern, Wayfinder teams up with a shy mushroom creature named Mushy to find a clever way back to the surface in this handcrafted stop-motion short.',
      ),
      es(
        'Tras caer por accidente en una cueva subterránea luminosa, Wayfinder se une a Mushy, una tímida criatura seta, para ingeniárselas y encontrar el camino de vuelta a la superficie en este corto artesanal de stop-motion.',
      ),
      ar(
        'بعد سقوطه في كهف جوفي متوهج، يتعاون وايفايندر مع مخلوق فطري خجول يُدعى ماشي لإيجاد طريقة ذكية للعودة إلى السطح في هذا الفيلم القصير المصنوع يدويًا بتقنية إيقاف الحركة.',
      ),
      bn(
        'একটি আলোকিত ভূগর্ভস্থ গুহায় পড়ে যাওয়ার পর ওয়েফাইন্ডার লাজুক মাশরুম প্রাণী মাশির সঙ্গে মিলে ভূপৃষ্ঠে ফেরার বুদ্ধিদীপ্ত উপায় খোঁজে এই হাতে তৈরি স্টপ-মোশন স্বল্পদৈর্ঘ্য চলচ্চিত্রে।',
      ),
      ca(
        "Després de caure per accident en una cova subterrània lluminosa, Wayfinder s'alia amb en Mushy, una tímida criatura bolet, per trobar una manera enginyosa de tornar a la superfície en aquest curt artesanal d'stop-motion.",
      ),
      de(
        'Nachdem Wayfinder in eine leuchtende unterirdische Höhle gestürzt ist, schließt er sich mit dem schüchternen Pilzwesen Mushy zusammen, um in diesem handgefertigten Stop-Motion-Kurzfilm zurück an die Oberfläche zu gelangen.',
      ),
      fr(
        'Après être tombé dans une caverne souterraine lumineuse, Wayfinder fait équipe avec Mushy, une timide créature champignon, pour trouver comment regagner la surface dans ce court-métrage artisanal en stop-motion.',
      ),
      hi(
        'एक चमकती भूमिगत गुफा में गिरने के बाद, वेफाइंडर शर्मीले मशरूम जीव मशी के साथ मिलकर सतह पर लौटने का चतुराई भरा रास्ता खोजता है—हाथ से बनी इस स्टॉप-मोशन लघु फिल्म में।',
      ),
      id(
        'Setelah terjatuh ke dalam gua bawah tanah yang berpendar, Wayfinder bekerja sama dengan makhluk jamur pemalu bernama Mushy untuk mencari cara kembali ke permukaan dalam film pendek stop-motion buatan tangan ini.',
      ),
      it(
        'Dopo essere caduto in una caverna sotterranea luminosa, Wayfinder fa squadra con Mushy, una timida creatura fungo, per trovare un modo ingegnoso di tornare in superficie in questo corto artigianale in stop-motion.',
      ),
      ja(
        '光る地下洞窟へ落ちたウェイファインダーが、内気なキノコの生き物マッシーと力を合わせ、地上へ戻る方法を模索する手作りのストップモーション短編アニメーション。',
      ),
      pt(
        'Depois de cair em uma caverna subterrânea luminosa, Wayfinder se une a Mushy, uma tímida criatura cogumelo, para encontrar uma forma criativa de voltar à superfície neste curta artesanal em stop-motion.',
      ),
      ru(
        'Провалившись в светящуюся подземную пещеру, Уэйфайндер объединяется с застенчивым грибным созданием Маши, чтобы найти остроумный способ вернуться на поверхность в этом рукотворном кукольном мультфильме.',
      ),
      tr(
        'Parıldayan bir yeraltı mağarasına düştükten sonra Wayfinder, utangaç mantar yaratık Mushy ile güçlerini birleştirerek yüzeye dönmenin zekice bir yolunu arıyor; el yapımı bir stop-motion kısa film.',
      ),
      zh(
        '意外坠入发光的地下洞穴后，探路者与害羞的蘑菇生物马西携手合作，在这部手工定格动画短片中想方设法重返地面。',
      ),
    ],
    year: 2024,
    runtimeMinutes: 3,
    director: 'Emma Rose Marshall',
    genres: ['animation', 'fantasy'],
    licenseId: 'CC-BY-3.0',
    ageRating: '0',
    attribution:
      'Notre Jeu: The Cave Flower (2024) — Emma Rose Marshall & Leroux van Diemen (Spunkyrose Studio) — CC BY 3.0. ' +
      RE_ENCODED,
    rights: {
      sourceUrl:
        'https://commons.wikimedia.org/wiki/File:Emma_Rose_Marshall_-_Notre_Jeu_-_Cave_Flower,_The_(2024).webm',
      licensor: 'Emma Rose Marshall & Leroux van Diemen / Spunkyrose Studio',
      notes:
        'CC BY 3.0 (Commons LicenseReview by GRuban on 2024-02-06 from YouTube IAddN9QnjJ4; 100% original Spunkyrose Studio production — Emma Rose Marshall and Leroux van Diemen). Approved by Legal (2026-12-21). All ages: content-based (Oxy editorial). File: Commons 4K UHD WebM (audio tagged eng). Artwork: frames of the film, no AI imagery.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/2/20/Emma_Rose_Marshall_-_Notre_Jeu_-_Cave_Flower%2C_The_%282024%29.webm',
      mime: 'video/webm',
    },
    backdrop: { at: 95 },
    poster: { at: 150, centerX: 0.6 },
    trailer: { at: 90, seconds: 15 },
    spokenAudioLanguages: ['en'],
  },
  {
    slug: 'terrarium',
    // Its title logo: the film's own title graphic, cut out by Mention to a transparent PNG (background removed, lettering unchanged).
    titleLogos: titleLogo('terrarium.png', 'TERRARIUM', 'Terrarium', 'adapted'),
    kind: 'short',
    title: 'Terrarium',
    synopsis: [
      en(
        'Kiwi, a tiny succulent determined to save her kingdom inside an abandoned apartment, braves a perilous journey across the towering kitchen to bring back water from the sink.',
      ),
      es(
        'Kiwi, una pequeña planta suculenta decidida a salvar su reino en un apartamento abandonado, emprende una peligrosa travesía por la inmensa cocina hasta el fregadero para conseguir agua.',
      ),
      ar(
        'كيوي، نبتة عصارية صغيرة عازمة على إنقاذ مملكتها داخل شقة مهجورة، تخوض رحلة محفوفة بالمخاطر عبر المطبخ الشاهق لجلب الماء من الحوض.',
      ),
      bn(
        'পরিত্যক্ত একটি অ্যাপার্টমেন্টের ভেতর নিজের রাজ্য বাঁচাতে দৃঢ়প্রতিজ্ঞ ছোট্ট সাকুলেন্ট গাছ কিউই বিশাল রান্নাঘর পেরিয়ে সিঙ্ক থেকে পানি আনার বিপদসঙ্কুল অভিযানে নামে।',
      ),
      ca(
        "La Kiwi, una petita planta suculenta decidida a salvar el seu regne dins d'un apartament abandonat, emprèn una travessia perillosa per una cuina gegantina fins a l'aigüera per portar-hi aigua.",
      ),
      de(
        'Kiwi, eine winzige Sukkulente, die ihr Königreich in einer verlassenen Wohnung retten will, wagt eine gefährliche Reise durch die riesige Küche bis zur Spüle, um Wasser zu holen.',
      ),
      fr(
        "Kiwi, une minuscule plante succulente déterminée à sauver son royaume dans un appartement abandonné, entreprend une périlleuse expédition à travers la cuisine jusqu'à l'évier pour rapporter de l'eau.",
      ),
      hi(
        'एक वीरान अपार्टमेंट में अपने राज्य को बचाने के लिए दृढ़संकल्प नन्हा सक्यूलेंट पौधा कीवी, सिंक से पानी लाने के लिए विशाल रसोई के पार एक जोखिम भरी यात्रा पर निकल पड़ता है।',
      ),
      id(
        'Kiwi, tanaman sukulen mungil yang bertekad menyelamatkan kerajaannya di dalam apartemen terbengkalai, menempuh perjalanan berbahaya melintasi dapur raksasa demi mengambil air dari wastafel.',
      ),
      it(
        "Kiwi, una minuscola pianta grassa decisa a salvare il suo regno in un appartamento abbandonato, affronta un viaggio pericoloso attraverso la gigantesca cucina fino al lavello per recuperare dell'acqua.",
      ),
      ja(
        '廃墟のアパートにある自分の王国を救うため、小さな多肉植物のキウイが巨大なキッチンを横断し、シンクから水を持ち帰る危険な冒険に挑む2D短編アニメ。',
      ),
      pt(
        'Kiwi, uma pequena suculenta determinada a salvar seu reino em um apartamento abandonado, encara uma jornada perigosa pela cozinha gigantesca até a pia para buscar água.',
      ),
      ru(
        'Крошечный суккулент Киви, решивший спасти своё королевство в заброшенной квартире, отправляется в опасное путешествие через огромную кухню к раковине за водой.',
      ),
      tr(
        'Terk edilmiş bir dairedeki krallığını kurtarmaya kararlı minik sukulent Kiwi, lavabodan su getirmek için dev mutfak boyunca tehlikeli bir yolculuğa çıkar.',
      ),
      zh(
        '为了拯救废弃公寓里的植物王国，小小的多肉植物奇异果踏上穿越巨型厨房的惊险旅程，只为从水槽取回救命之水。',
      ),
    ],
    year: 2023,
    runtimeMinutes: 3,
    director: 'Max Richey',
    genres: ['animation', 'fantasy'],
    licenseId: 'CC-BY-3.0',
    ageRating: '0',
    attribution: `Terrarium (2023) — Max Richey (SCAD) & crew — CC BY 3.0. ${RE_ENCODED}`,
    rights: {
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:Max_Richey_-_Terrarium_(2023).webm',
      licensor: 'Max Richey',
      notes:
        'CC BY 3.0 (Commons LicenseReview by GRuban on 2023-07-16 from YouTube h7s3edIw_Rk; SCAD student production by Max Richey and crew, no third-party commercial music or clips). Approved by Legal (2026-12-21). All ages: content-based (Oxy editorial). File: Commons 1080p WebM (audio tagged eng; artwork frames verified text-free). No SCAD logo used as titleLogo. Artwork: frames of the film, no AI imagery.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/d/d9/Max_Richey_-_Terrarium_%282023%29.webm',
      mime: 'video/webm',
    },
    backdrop: { at: 75 },
    poster: { at: 35, centerX: 0.44 },
    trailer: { at: 70, seconds: 15 },
    spokenAudioLanguages: ['en'],
  },
  {
    slug: 'no-need-to-rush-life',
    kind: 'short',
    title: 'No Need to Rush Life',
    synopsis: [
      en(
        'A reckless driver tears along winding Austrian Alpine roads, ignoring every warning sign along the way until his impatience finally catches up with him in this dialogue-free 3D animated short.',
      ),
      es(
        'Un conductor imprudente acelera sin freno por las sinuosas carreteras alpinas de Austria, ignorando cada señal de advertencia hasta que la prisa le pasa factura en este corto de animación 3D sin diálogos.',
      ),
      ar(
        'ينطلق سائق متهور بسرعة جنونية على طرق جبال الألب النمساوية المتعرجة، متجاهلًا كل إشارات التحذير حتى يدركه ثمن عجلته في هذا الفيلم الكرتوني ثلاثي الأبعاد الصامت.',
      ),
      bn(
        'অস্ট্রিয়ার আল্পস পর্বতমালার আঁকাবাঁকা রাস্তায় বেপরোয়া এক চালক প্রতিটি সতর্কসংকেত উপেক্ষা করে ছুটে চলে, যতক্ষণ না তাড়াহুড়োর চরম মূল্য দিতে হয়—সংলাপহীন এক থ্রিডি অ্যানিমেটেড স্বল্পদৈর্ঘ্য চলচ্চিত্র।',
      ),
      ca(
        "Un conductor temerari corre a tota velocitat per les sinuoses carreteres alpines d'Àustria, ignorant cada senyal d'avís fins que la impaciència li passa factura en aquest curt d'animació 3D sense diàlegs.",
      ),
      de(
        'Ein rücksichtsloser Fahrer rast über kurvenreiche österreichische Alpenstraßen und ignoriert jedes Warnschild, bis ihn seine Ungeduld schließlich einholt – ein dialogfreier 3D-Animationskurzfilm.',
      ),
      fr(
        "Un conducteur imprudent file à toute allure sur les routes sinueuses des Alpes autrichiennes, ignorant chaque panneau d'avertissement jusqu'à ce que sa précipitation le rattrape, dans ce court-métrage d'animation 3D sans dialogues.",
      ),
      hi(
        'एक लापरवाह ड्राइवर ऑस्ट्रिया के आल्प्स की घुमावदार पहाड़ी सड़कों पर हर चेतावनी संकेत को अनदेखा करते हुए तेज़ रफ़्तार से दौड़ता है, जब तक उसकी जल्दबाज़ी उस पर भारी न पड़ जाए—एक संवादरहित 3D एनिमेटेड लघु फिल्म।',
      ),
      id(
        'Seorang pengemudi nekat melaju kencang di jalanan berkelok Pegunungan Alpen Austria, mengabaikan setiap rambu peringatan hingga ketidaksabarannya berujung petaka dalam film animasi 3D tanpa dialog ini.',
      ),
      it(
        "Un automobilista spericolato sfreccia sulle tortuose strade alpine austriache ignorando ogni segnale di pericolo finché la fretta non gli presenta il conto, in questo corto d'animazione 3D senza dialoghi.",
      ),
      ja(
        'オーストリア・アルプスの曲がりくねった山道を猛スピードで飛ばし、すべての標識を無視し続ける無謀なドライバーがやがて報いを受ける、セリフなしの3D短編アニメ。',
      ),
      pt(
        'Um motorista imprudente acelera pelas sinuosas estradas alpinas da Áustria ignorando cada placa de aviso até que a pressa finalmente cobra seu preço neste curta de animação 3D sem diálogos.',
      ),
      ru(
        'Лихой водитель мчится по извилистым дорогам австрийских Альп, игнорируя все предупреждающие знаки, пока спешка не оборачивается расплатой — в этом 3D-мультфильме без диалогов.',
      ),
      tr(
        "Pervasız bir sürücü, Avusturya Alpleri'nin virajlı yollarında her uyarı levhasını hiçe sayarak hızla ilerler; ta ki aceleciliği sonunda bedelini ödetene kadar—diyalogsuz bir 3D animasyon kısa film.",
      ),
      zh(
        '一名鲁莽的司机在蜿蜒的奥地利阿尔卑斯山路上飞驰，无视沿途所有警示标志，最终在这部无对白3D动画短片中为急躁付出代价。',
      ),
    ],
    year: 2022,
    runtimeMinutes: 4,
    director: 'Jona Melvin Grobe',
    genres: ['animation', 'comedy'],
    licenseId: 'CC-BY-3.0',
    ageRating: '0',
    attribution:
      'No Need to Rush Life (2022) — Jona Melvin Grobe; original music & sound design: Kilian Konz — CC BY 3.0. ' +
      RE_ENCODED,
    rights: {
      sourceUrl:
        'https://commons.wikimedia.org/wiki/File:Jona_Melvin_Grobe_-_No_Need_to_Rush_Life_(2022).webm',
      licensor: 'Jona Melvin Grobe',
      notes:
        'CC BY 3.0 (Commons LicenseReview by GRuban on 2022-07-06 from Vimeo 726482334; original music and sound design by Kilian Konz and Jona Melvin Grobe). Approved by Legal (2026-12-21). No dialogue; untagged audio remuxed to zxx. All ages: content-based (Oxy editorial). File: Commons 2K CinemaScope WebM (2048x870). Artwork: frames of the film, no AI imagery.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/2/29/Jona_Melvin_Grobe_-_No_Need_to_Rush_Life_%282022%29.webm',
      mime: 'video/webm',
      audioLanguage: 'zxx',
    },
    backdrop: { at: 108 },
    poster: { at: 100, centerX: 0.72 },
    trailer: { at: 98, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'the-minos-paradox',
    // Its title logo: the film's own title graphic, cut out by Mention to a transparent PNG (background removed, lettering unchanged).
    // Its title logo is a light ink (under 3:1 on the light page): a dark ground there.
    logoInk: 'light',
    titleLogos: titleLogo(
      'the-minos-paradox.png',
      'THE MINOS PARADOX',
      'The Minos Paradox',
      'adapted',
    ),
    kind: 'short',
    title: 'The Minos Paradox',
    synopsis: [
      en(
        'In a sunlit labyrinth spanning dimensions, a lone sci-fi warrior confronts a reimagined Minotaur in this dialogue-free Unreal Engine 5 short.',
      ),
      es(
        'En un laberinto soleado entre dimensiones, un guerrero solitario de ciencia ficción se enfrenta a un Minotauro reinventado en este corto mudo en Unreal Engine 5.',
      ),
      ar(
        'في متاهة مشمسة تمتد عبر الأبعاد، يواجه محارب خيال علمي وحيد مينوتورًا أُعيد تصوره في هذا الفيلم القصير الصامت المصنوع بمحرك Unreal Engine 5.',
      ),
      bn(
        'বিভিন্ন মাত্রাজুড়ে বিস্তৃত এক রৌদ্রোজ্জ্বল গোলকধাঁধায় একাকী কল্পবিজ্ঞান যোদ্ধা নতুন রূপের মিনোটরের মুখোমুখি হয় এই সংলাপহীন আনরিয়েল ইঞ্জিন ৫ স্বল্পদৈর্ঘ্য চলচ্চিত্রে।',
      ),
      ca(
        "En un laberint assolellat entre dimensions, un guerrer solitari de ciència-ficció s'enfronta a un Minotaure reinventat en aquest curt mut en Unreal Engine 5.",
      ),
      de(
        'In einem sonnendurchfluteten Labyrinth zwischen den Dimensionen stellt sich ein einsamer Sci-Fi-Krieger einem neu interpretierten Minotaurus in diesem dialoglosen Unreal-Engine-5-Kurzfilm.',
      ),
      fr(
        'Dans un labyrinthe baigné de soleil entre les dimensions, un guerrier de science-fiction solitaire affronte un Minotaure réinventé dans ce court-métrage muet réalisé sous Unreal Engine 5.',
      ),
      hi(
        'कई आयामों में फैली धूप भरी भूलभुलैया में एक अकेला साइंस-फिक्शन योद्धा नए रूप के मिनोटौर से भिड़ता है—अनरियल इंजन 5 में बनी यह संवादरहित लघु फिल्म है।',
      ),
      id(
        'Di dalam labirin bermandikan cahaya matahari lintas dimensi, seorang prajurit fiksi ilmiah tunggal menghadapi Minotaur versi baru dalam film pendek tanpa dialog berteknologi Unreal Engine 5 ini.',
      ),
      it(
        'In un labirinto assolato sospeso tra le dimensioni, un guerriero fantascientifico solitario affronta un Minotauro reinventato in questo cortometraggio muto realizzato in Unreal Engine 5.',
      ),
      ja(
        '次元をまたぐ陽光の迷宮で、孤独なSF戦士が再構築されたミノタウロスに立ち向かう、Unreal Engine 5制作のセリフなし短編映画。',
      ),
      pt(
        'Em um labirinto ensolarado entre dimensões, um guerreiro solitário de ficção científica enfrenta um Minotauro reinventado neste curta mudo feito na Unreal Engine 5.',
      ),
      ru(
        'В залитом солнцем лабиринте между измерениями одинокий научно-фантастический воин сталкивается с переосмысленным Минотавром в этой короткометражке без диалогов на Unreal Engine 5.',
      ),
      tr(
        'Boyutlar arasında uzanan güneşli bir labirentte, yalnız bir bilimkurgu savaşçısı Unreal Engine 5 ile yapılmış bu diyalogsuz kısa filmde yeniden yorumlanan bir Minotaur ile yüzleşir.',
      ),
      zh(
        '在一座跨越维度的阳光迷宫中，一名孤独的科幻战士与重新构想的牛头怪正面交锋——这是一部采用虚幻引擎5制作的无对白短片。',
      ),
    ],
    year: 2025,
    runtimeMinutes: 5,
    director: 'Bruno Cailloux',
    genres: ['science-fiction', 'fantasy'],
    licenseId: 'CC-BY-3.0',
    ageRating: '13',
    attribution:
      'The Minos Paradox (2025) — Bruno Cailloux; original music & sound design: Tiernan Piroué — CC BY 3.0. ' +
      RE_ENCODED,
    rights: {
      sourceUrl:
        'https://commons.wikimedia.org/wiki/File:The_Minos_Paradox_-_A_Sci-Fi_Mythological_Short_Film,_Cinematic_Unreal_Engine_5.webm',
      licensor: 'Bruno Cailloux',
      notes:
        'CC BY 3.0 (live YouTube OtRCsl2oloo CC BY active; Commons LicenseReview by Dyolf77 on 2025-12-10; original music and sound effects by Tiernan Piroué; standard Unreal Engine / Marketplace licenses permit linear rendered video output). Approved by Legal (2026-12-22). Dialogue-free (verified via Whisper); untagged audio remuxed to zxx. Age 13+: mild sci-fi combat, content-based (Oxy editorial). File: Commons 1080p AV1 WebM (canonical /8/8c/ URL). Artwork: frames of the film, no AI imagery.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/8/8c/The_Minos_Paradox_-_A_Sci-Fi_Mythological_Short_Film%2C_Cinematic_Unreal_Engine_5.webm',
      mime: 'video/webm',
      audioLanguage: 'zxx',
    },
    backdrop: { at: 235 },
    poster: { at: 65, centerX: 0.49 },
    trailer: { at: 60, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'bun-hunting-overture',
    kind: 'short',
    title: 'Bun Hunting: Overture',
    synopsis: [
      en(
        'In peaceful Fudge Forest, boastful wolf Hank Howell sets out to catch the clever rabbit Billy Buns, kicking off a frantic 2D animated slapstick chase.',
      ),
      es(
        'En el apacible bosque Fudge, el fanfarrón lobo Hank Howell intenta atrapar al astuto conejo Billy Buns, desatando una frenética comedia de animación 2D.',
      ),
      ar(
        'في غابة فادج الهادئة، ينطلق الذئب المتباهي هانك هاول لمطاردة الأرنب الذكي بيلي بانز، في مطاردة كرتونية ثنائية الأبعاد حافلة بالكوميديا والحركة.',
      ),
      bn(
        'শান্ত ফাজ অরণ্যে দাম্ভিক নেকড়ে হ্যাঙ্ক হাওয়েল চতুর খরগোশ বিলি বানসকে ধরতে বেরোয়, আর শুরু হয় জমজমাট ২ডি অ্যানিমেটেড হাস্যরসাত্মক ধাওয়া।',
      ),
      ca(
        "Al tranquil bosc Fudge, el llop fanfarró Hank Howell intenta atrapar l'astut conill Billy Buns, desencadenant una frenètica comèdia d'animació 2D.",
      ),
      de(
        'Im friedlichen Fudge-Wald will der prahlerische Wolf Hank Howell den schlauen Hasen Billy Buns fangen und löst eine rasante 2D-Slapstick-Verfolgungsjagd aus.',
      ),
      fr(
        "Dans la paisible forêt de Fudge, le loup vantard Hank Howell tente d'attraper le malicieux lapin Billy Buns, lançant une poursuite burlesque effrénée en animation 2D.",
      ),
      hi(
        'शांत फज जंगल में घमंडी भेड़िया हैंक हॉवेल चतुर खरगोश बिली बन्स को पकड़ने निकलता है, जिससे एक तेज़-तर्रार 2डी एनिमेटेड कॉमेडी पीछा शुरू हो जाता है।',
      ),
      id(
        'Di Hutan Fudge yang damai, serigala sombong Hank Howell berusaha menangkap kelinci cerdik Billy Buns, memicu kejar-kejaran komedi animasi 2D yang penuh aksi.',
      ),
      it(
        "Nella pacifica Foresta di Fudge, il lupo spaccone Hank Howell cerca di catturare l'astuto coniglio Billy Buns, dando il via a un frenetico inseguimento comico in animazione 2D.",
      ),
      ja(
        '穏やかなファッジの森で、自慢屋のオオカミ・ハンク・ハウエルが賢いウサギのビリー・バンズを捕まえようとし、ドタバタ2Dアニメの追いかけっこが始まる。',
      ),
      pt(
        'Na pacata Floresta Fudge, o lobo exibido Hank Howell tenta capturar o esperto coelho Billy Buns, dando início a uma frenética comédia de animação 2D.',
      ),
      ru(
        'В тихом лесу Фадж хвастливый волк Хэнк Хауэлл пытается поймать хитрого кролика Билли Банса, начиная стремительную комедийную погоню в 2D-анимации.',
      ),
      tr(
        "Huzurlu Fudge Ormanı'nda böbürlenen kurt Hank Howell, kurnaz tavşan Billy Buns'ı yakalamaya çalışır ve çılgın bir 2D animasyon kovalamaca başlar.",
      ),
      zh(
        '在宁静的软糖森林里，爱吹牛的大灰狼汉克·豪厄尔企图抓住机灵的兔子比利·邦斯，引发了一场节奏飞快的2D滑稽动画追逐战。',
      ),
    ],
    year: 2024,
    runtimeMinutes: 3,
    director: 'Piti Yindee',
    genres: ['animation', 'comedy'],
    licenseId: 'CC0-1.0',
    ageRating: '0',
    attribution:
      'Bun Hunting: Overture (2024) — Piti Yindee; script: Piti Yindee & Leonard Kirke; original music: @JDM_Score (CC0 1.0); Spanish (ES) dub: David Flores Pérez; French dub: Piti Yindee; Thai dub: Maina Studio (dubs CC BY 3.0). ' +
      RE_ENCODED,
    rights: {
      sourceUrl:
        'https://commons.wikimedia.org/wiki/File:Piti_Yindee_-_Hank_Howell_-_Bun_Hunting_-_Overture_(2024).webm',
      licensor: 'Piti Yindee',
      notes:
        "CC0 1.0 (visually confirmed on end card at 2:51; Commons LicenseReview by GRuban on 2024-10-04; YouTube pFHd10nhaLY also carries active CC BY; original music by @JDM_Score). Approved by Legal (2026-12-22). English dialogue (Commons 4K UHD WebM audio tagged eng; the official manual dubs es-ES (David Flores Pérez), fr (Piti Yindee) and th (Maina Studio), CC BY 3.0, are published on YouTube pFHd10nhaLY and stored in the @mention account's Oxy Files for audioTracks). All ages: content-based (Oxy editorial). Artwork: frames of the film, no AI imagery.",
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/c/c8/Piti_Yindee_-_Hank_Howell_-_Bun_Hunting_-_Overture_%282024%29.webm',
      mime: 'video/webm',
    },
    // The film's own sound, then the official manual dubs published with it (CC BY 3.0), stored in @mention's Oxy Files.
    audioTracks: [
      { language: 'en', label: 'English', kind: 'original' },
      {
        language: 'es-ES',
        label: 'Español (España)',
        kind: 'dub',
        url: 'https://cloud.oxy.so/01a2c017-fe40-7372-912f-f9b20b6558ae',
        official: true,
        credit: 'Spanish (ES) dub: official, David Flores Pérez',
        creditUrl: 'https://locutordavid.es/',
        license: CC_BY_3_0,
      },
      {
        language: 'fr',
        label: 'Français',
        kind: 'dub',
        url: 'https://cloud.oxy.so/01a2c018-329f-726b-8f53-5998094f6acb',
        official: true,
        credit: 'French dub: official, Piti Yindee',
        creditUrl: 'https://www.youtube.com/watch?v=pFHd10nhaLY',
        license: CC_BY_3_0,
      },
      {
        language: 'th',
        label: 'ไทย',
        kind: 'dub',
        url: 'https://cloud.oxy.so/01a2c018-324a-77b0-a05d-79bdf80d3d2a',
        official: true,
        credit: 'Thai dub: official, Maina Studio',
        creditUrl: 'https://sites.google.com/view/mainastudio',
        license: CC_BY_3_0,
      },
    ],
    backdrop: { at: 80 },
    poster: { at: 80, centerX: 0.37 },
    trailer: { at: 78, seconds: 15 },
    spokenAudioLanguages: ['en', 'es', 'fr', 'th'],
  },
  {
    slug: 'breakfast-at-the-bodega',
    // Its title logo: the film's own title graphic, cut out by Mention to a transparent PNG (background removed, lettering unchanged).
    titleLogos: titleLogo(
      'breakfast-at-the-bodega.png',
      'Breakfast at the bodega',
      'Breakfast at the Bodega',
      'adapted',
    ),
    kind: 'short',
    title: 'Breakfast at the Bodega',
    synopsis: [
      en(
        "In this Brooklyn fairy tale, a young man working in his family's corner bodega fights to pursue his dream of becoming a French pastry chef against his father's wishes.",
      ),
      es(
        'En este cuento de hadas en Brooklyn, un joven que trabaja en la bodega familiar lucha por cumplir su sueño de ser pastelero francés pese a la oposición de su padre.',
      ),
      ar(
        'في هذه الحكاية الخيالية في بروكلين، يكافح شاب يعمل في بقالة عائلته لتحقيق حلمه في أن يصبح طاهي حلويات فرنسيًا رغم معارضة والده.',
      ),
      bn(
        'ব্রুকলিনের এই রূপকথার গল্পে পারিবারিক দোকানে কাজ করা এক তরুণ তার বাবার আপত্তি সত্ত্বেও ফরাসি পেস্ট্রি শেফ হওয়ার স্বপ্ন পূরণের জন্য লড়াই করে।',
      ),
      ca(
        "En aquest conte de fades a Brooklyn, un jove que treballa a la botiga familiar lluita per complir el somni de ser pastisser francès malgrat l'oposició del seu pare.",
      ),
      de(
        'In diesem Märchen aus Brooklyn kämpft ein junger Mann, der in der Familien-Bodega arbeitet, gegen den Willen seines Vaters für seinen Traum, französischer Konditor zu werden.',
      ),
      fr(
        "Dans ce conte de fées à Brooklyn, un jeune homme travaillant dans l'épicerie familiale se bat pour réaliser son rêve de devenir pâtissier français malgré l'opposition de son père.",
      ),
      hi(
        'ब्रुकलिन की इस आधुनिक परीकथा में परिवार की दुकान में काम करने वाला एक युवक अपने पिता की मर्ज़ी के खिलाफ फ्रेंच पेस्ट्री शेफ बनने के अपने सपने के लिए लड़ता है।',
      ),
      id(
        'Dalam kisah dongeng berlatar Brooklyn ini, seorang pemuda yang bekerja di toko kelontong keluarganya berjuang mengejar mimpinya menjadi koki pastri Prancis meski ditentang sang ayah.',
      ),
      it(
        'In questa fiaba ambientata a Brooklyn, un giovane che lavora nella bodega di famiglia lotta per inseguire il sogno di diventare pasticciere francese contro il volere del padre.',
      ),
      ja(
        'ブルックリンを舞台にした現代のおとぎ話。家業のボデガで働く青年が、父の反対を押し切ってフランス菓子職人になる夢を追いかける。',
      ),
      pt(
        'Neste conto de fadas no Brooklyn, um jovem que trabalha na mercearia da família luta para realizar o sonho de se tornar confeiteiro francês contra a vontade do pai.',
      ),
      ru(
        'В этой бруклинской сказке юноша, работающий в семейной лавке, борется за мечту стать французским кондитером вопреки воле отца.',
      ),
      tr(
        "Brooklyn'de geçen bu modern masalda, ailesinin bakkalında çalışan genç bir adam, babasının itirazlarına rağmen Fransız pasta şefi olma hayalinin peşinden gider.",
      ),
      zh(
        '在这个布鲁克林童话故事中，一名在家族杂货店工作的年轻人顶着父亲的反对，努力追寻成为法国甜点师的梦想。',
      ),
    ],
    year: 2022,
    runtimeMinutes: 14,
    director: 'Marina Elise Barham',
    genres: ['drama', 'comedy'],
    licenseId: 'CC-BY-3.0',
    ageRating: '13',
    attribution:
      'Breakfast at the Bodega (2022) — Marina Elise Barham; script: Cameron Strittmatter & Marina Elise Barham; original music: Bradley Thomas Turner — CC BY 3.0. ' +
      RE_ENCODED,
    rights: {
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:Breakfast_at_the_Bodega.webm',
      licensor: 'Marina Elise Barham',
      notes:
        'CC BY 3.0 (Commons LicenseReview by King of Hearts on 2025-08-09 verifying Vimeo 763150738; original score by Bradley Thomas Turner, no third-party commercial music or archival clips). Approved by Legal (2026-12-22). English dialogue; untagged audio remuxed to en. Age 13+: brief cigarette smoking, content-based (Oxy editorial). File: Wikimedia 1080p VP9 transcode of 4K DCI master. Artwork: frames of the film, no AI imagery.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      ...commons1080p('0/02', 'Breakfast_at_the_Bodega.webm'),
      audioLanguage: 'en',
    },
    backdrop: { at: 760 },
    poster: { at: 180, centerX: 0.58 },
    trailer: { at: 175, seconds: 15 },
    spokenAudioLanguages: ['en'],
  },
  {
    slug: 'afternoon-class',
    kind: 'short',
    title: 'Afternoon Class',
    synopsis: [
      en(
        'A drowsy student wages a surreal, escalating battle against sleep during a languid afternoon lecture as his heavy head takes on a wild life of its own.',
      ),
      es(
        'Un estudiante adormilado libra una batalla surrealista y desternillante contra el sueño en plena clase de tarde mientras el peso de su cabeza cobra vida propia.',
      ),
      ar(
        'يخوض طالب يغلبه النعاس معركة سريالية متصاعدة ضد النوم خلال محاضرة بعد الظهر، بينما يتحول ثقل رأسه إلى كابوس هزلي جامح.',
      ),
      bn(
        'বিকেলের অলস ক্লাসে এক ঘুমকাতুরে ছাত্র ঘুমের বিরুদ্ধে এক অদ্ভুত ও হাস্যকর লড়াই চালায়, যখন তার ভারী মাথা যেন নিজের মতোই আচরণ করতে শুরু করে।',
      ),
      ca(
        'Un estudiant adormit lliura una batalla surrealista i divertidíssima contra la son en plena classe de tarda mentre el pes del cap cobra vida pròpia.',
      ),
      de(
        'Ein schläfriger Student kämpft in einer trägen Nachmittagsvorlesung einen surrealen, eskalierenden Kampf gegen die Müdigkeit, während sein schwerer Kopf ein Eigenleben entwickelt.',
      ),
      fr(
        "Un étudiant assoupi mène un combat surréaliste et hilarant contre le sommeil pendant un cours d'après-midi, alors que sa tête trop lourde semble prendre vie.",
      ),
      hi(
        'दोपहर की सुस्त क्लास में नींद से झूमता एक छात्र जगे रहने की अजीबोगरीब और मज़ेदार जंग लड़ता है, जब उसका भारी सिर मानो अपनी ही मर्ज़ी से चलने लगता है।',
      ),
      id(
        'Seorang siswa yang mengantuk menjalani pertarungan surealis nan kocak melawan kantuk di kelas sore saat kepalanya yang berat seolah hidup sendiri.',
      ),
      it(
        'Uno studente assonnato combatte una battaglia surreale ed esilarante contro il sonno durante una lezione pomeridiana, mentre la sua testa pesante prende vita propria.',
      ),
      ja(
        '午後の退屈な授業中、眠気に襲われた学生が重たい頭と格闘しながら繰り広げる、シュールでユーモラスな睡魔との戦い。',
      ),
      pt(
        'Um estudante sonolento trava uma batalha surreal e hilária contra o sono durante uma aula à tarde, enquanto sua cabeça pesada ganha vida própria.',
      ),
      ru(
        'Сонный студент ведёт сюрреалистическую и уморительную битву со сном на дневной лекции, пока его тяжёлая голова начинает жить собственной жизнью.',
      ),
      tr(
        'Uykulu bir öğrenci, öğleden sonra dersinde ağırlaşan başı adeta kendi hayatını yaşarken uykuya karşı gerçeküstü ve komik bir mücadele verir.',
      ),
      zh(
        '在慵懒的午后课堂上，一名昏昏欲睡的学生与睡意展开了一场荒诞爆笑的拉锯战，沉重的脑袋仿佛有了自己的生命。',
      ),
    ],
    year: 2014,
    runtimeMinutes: 4,
    director: 'Seoro Oh',
    genres: ['animation', 'comedy'],
    licenseId: 'CC-BY-3.0',
    ageRating: '0',
    attribution:
      'Afternoon Class (2014) — Seoro Oh; original music: Hyeji Jung; sound: Bluecap — CC BY 3.0. ' +
      RE_ENCODED,
    rights: {
      sourceUrl:
        'https://commons.wikimedia.org/wiki/File:Afternoon_Class_-_Animation_Short_Film_(2014).webm',
      licensor: 'Seoro Oh',
      notes:
        'CC BY 3.0 (live YouTube CAYDRIbXFAc CC BY active; end credits verified: Seoro Oh, music by Hyeji Jung, sound by Bluecap). Approved by Legal (2026-12-22). Dialogue-free (verified via Whisper); source audio tagged eng remuxed to zxx. All ages: content-based (Oxy editorial). File: Commons 1080p AV1 WebM. No ChungKang College institutional logo used as titleLogo. Artwork: frames of the film, no AI imagery.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/0/08/Afternoon_Class_-_Animation_Short_Film_%282014%29.webm',
      mime: 'video/webm',
      audioLanguage: 'zxx',
    },
    backdrop: { at: 195 },
    poster: { at: 50, centerX: 0.44 },
    trailer: { at: 45, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'oo',
    kind: 'short',
    title: '(OO)',
    synopsis: [
      en(
        "A kinetic, wildly inventive 2D animated fantasy plunging inside a person's nostrils to reveal the chaotic micro-world triggered by every sniff, itch, and sneeze.",
      ),
      es(
        'Una fantasía animada en 2D frenética y rebosante de ingenio que se adentra en las fosas nasales para revelar el caótico micromundo que desatan cada picor y estornudo.',
      ),
      ar(
        'خيال رسوم متحركة ثنائي الأبعاد مفعم بالحيوية والابتكار يغوص داخل فتحتي الأنف ليكشف العالم الصغير الفوضوي الذي يثيره كل عطاس وحكة.',
      ),
      bn(
        'প্রাণবন্ত ও দারুণ কল্পনাপ্রসূত এক ২ডি অ্যানিমেটেড ফ্যান্টাসি, যা মানুষের নাকের ভেতর ঢুকে প্রতিটি হাঁচি ও চুলকানির পেছনের অদ্ভুত জগৎ তুলে ধরে।',
      ),
      ca(
        "Una fantasia animada en 2D frenètica i enginyosa que s'endinsa a les fosses nasals per revelar el caòtic micromón que desfermen cada picor i esternut.",
      ),
      de(
        'Eine rasante, höchst einfallsreiche 2D-Animationsfantasie, die tief in die Nasenlöcher eines Menschen eintaucht und die chaotische Mikrowelt hinter jedem Niesen enthüllt.',
      ),
      fr(
        "Une fantaisie animée en 2D frénétique et pleine d'invention qui plonge dans les narines d'un homme pour révéler le micromonde chaotique déclenché par chaque éternuement.",
      ),
      hi(
        'तेज़ रफ्तार और बेहद कल्पनाशील 2डी एनिमेटेड फैंटेसी, जो इंसान की नाक के भीतर झांककर हर छींक और खुजली से पैदा होने वाली अजीबोगरीब दुनिया दिखाती है।',
      ),
      id(
        'Fantasi animasi 2D yang enerjik dan penuh imajinasi, menyelami lubang hidung seseorang untuk mengungkap dunia mikro kacau di balik setiap rasa gatal dan bersin.',
      ),
      it(
        'Una fantasia animata in 2D frenetica e geniale che si tuffa dentro le narici di una persona per svelare il caotico micromondo scatenato da ogni prurito e starnuto.',
      ),
      ja(
        'くしゃみやむず痒さのたびに引き起こされる混沌としたミクロの世界を描く、人の鼻の穴の中へ飛び込む疾走感あふれる2Dアニメファンタジー。',
      ),
      pt(
        'Uma fantasia de animação 2D frenética e inventiva que mergulha dentro das narinas de uma pessoa para revelar o micromundo caótico provocado por cada espirro e coceira.',
      ),
      ru(
        'Стремительная и невероятно изобретательная 2D-анимационная фантазия, заглядывающая внутрь ноздрей человека, чтобы показать хаотичный микромир каждого чихания.',
      ),
      tr(
        'Her kaşıntı ve hapşırıkla harekete geçen kaotik mikro dünyayı keşfetmek için insanın burun deliklerinin içine dalan tempolu ve yaratıcı bir 2D animasyon fantezisi.',
      ),
      zh(
        '一部节奏飞快、极具创意的2D奇幻动画，深入人的鼻孔内部，展现每一次发痒、吸鼻和打喷嚏背后的疯狂微观世界。',
      ),
    ],
    year: 2017,
    runtimeMinutes: 6,
    director: 'Seoro Oh',
    genres: ['animation', 'comedy'],
    licenseId: 'CC-BY-3.0',
    ageRating: '0',
    attribution: `(OO) (2017) — Seoro Oh — CC BY 3.0. ${RE_ENCODED}`,
    rights: {
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:(OO)_-_Animation_Short_Film_(2017).webm',
      licensor: 'Seoro Oh',
      notes:
        'CC BY 3.0 (live YouTube cHJprFGzH0k CC BY active; end credits and YouTube description verified: by Seoro Oh, no third-party commercial music). Approved by Legal (2026-12-22). Dialogue-free (verified via Whisper); source audio tagged eng remuxed to zxx. All ages: content-based (Oxy editorial). File: Commons 1080p AV1 WebM. Artwork: frames of the film, no AI imagery.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/1/10/%28OO%29_-_Animation_Short_Film_%282017%29.webm',
      mime: 'video/webm',
      audioLanguage: 'zxx',
    },
    backdrop: { at: 275 },
    poster: { at: 75, centerX: 0.52 },
    trailer: { at: 265, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'popo-carnaval',
    kind: 'short',
    title: 'Popo Carnaval, les coulisses de l’héritage',
    synopsis: [
      en(
        "Behind the scenes of the 45th Popo Carnival in Bonoua, Côte d'Ivoire, elders dress the youth in ceremonial cloth and beads, passing down Abouré heritage through quiet gestures before the grand parade.",
      ),
      es(
        'Entre bastidores de la 45.ª edición del Carnaval Popo en Bonoua (Costa de Marfil), los mayores visten a los jóvenes con telas y cuentas ceremoniales, transmitiendo la herencia abouré antes del gran desfile.',
      ),
      ar(
        'خلف كواليس الدورة الخامسة والأربعين لكرنفال بوبو في بونوا بساحل العاج، يزيّن الكبار الشباب بالأقمشة والخرز الاحتفالي لنقل تراث شعب أبوريه عبر إيماءات هادئة قبل العرض الكبير.',
      ),
      bn(
        'কোত দিভোয়ারের বনুয়ায় ৪৫তম পোপো কার্নিভালের নেপথ্যে প্রবীণরা তরুণদের ঐতিহ্যবাহী কাপড় ও পুঁতিতে সাজিয়ে গ্র্যান্ড প্যারেডের আগে আবুরে ঐতিহ্য হস্তান্তর করেন।',
      ),
      ca(
        "Entre bastidors de la 45a edició del Carnaval Popo a Bonoua (Costa d'Ivori), els grans vesteixen els joves amb teles i grans cerimonials, transmetent el llegat abouré abans de la gran desfilada.",
      ),
      de(
        'Hinter den Kulissen des 45. Popo-Karnevals in Bonoua an der Elfenbeinküste kleiden Älteste die Jugend in festliche Stoffe und Perlen und geben das Erbe der Abouré vor der großen Parade weiter.',
      ),
      fr(
        "Dans les coulisses de la 45e édition du Popo Carnaval de Bonoua, en Côte d'Ivoire, les aînés parent les jeunes de tissus et de perles rituels, transmettant l'héritage abouré avant la grande parade.",
      ),
      hi(
        'कोत दिव्वार के बोनौआ में 45वें पोपो कार्निवल के पर्दे के पीछे, बड़े-बुजुर्ग युवाओं को पारंपरिक वस्त्रों और मनकों से सजाकर भव्य परेड से पहले अबौरे विरासत को अगली पीढ़ी तक पहुँचाते हैं।',
      ),
      id(
        'Di balik layar Karnaval Popo ke-45 di Bonoua, Pantai Gading, para tetua memakaikan kain dan manik-manik upacara kepada kaum muda, mewariskan tradisi Abouré sebelum parade akbar dimulai.',
      ),
      it(
        "Dietro le quinte della 45ª edizione del Popo Carnaval a Bonoua, in Costa d'Avorio, gli anziani vestono i giovani con tessuti e perle cerimoniali, tramandando l'eredità abouré prima della grande sfilata.",
      ),
      ja(
        'コートジボワール・ボヌアで開催された第45回ポポ・カーニバルの舞台裏。華やかなパレードを前に、長老たちが若者に伝統衣装とビーズをまとわせ、アブレの文化を静かに受け継いでいく。',
      ),
      pt(
        'Nos bastidores da 45.ª edição do Popo Carnaval em Bonoua, na Costa do Marfim, os mais velhos vestem os jovens com tecidos e contas cerimoniais, transmitindo a herança abouré antes do grande desfile.',
      ),
      ru(
        "За кулисами 45-го Попо-карнавала в Бонуа (Кот-д'Ивуар) старейшины облачают молодежь в обрядовые ткани и бусы, передавая наследие народа абуре перед началом большого шествия.",
      ),
      tr(
        "Fildişi Sahili'nin Bonoua kentindeki 45. Popo Karnavalı'nın perde arkasında büyükler, görkemli geçit öncesinde gençleri törensel kumaşlar ve boncuklarla giydirerek Abouré mirasını aktarıyor.",
      ),
      zh(
        '在科特迪瓦博努阿第45届波波狂欢节的幕后，长辈们为年轻人穿戴上传统织布与珠饰，在盛大游行开始前以静谧的仪式传承阿布雷族的文化遗产。',
      ),
    ],
    year: 2026,
    runtimeMinutes: 4,
    director: "Juste Fabrice N'ZIMA",
    genres: ['documentary'],
    licenseId: 'CC-BY-SA-4.0',
    ageRating: '0',
    attribution:
      "Popo Carnaval, les coulisses de l’héritage (2026) — Juste Fabrice N'ZIMA / Ecran bleu (Wiki Loves Africa 2026) — CC BY-SA 4.0. " +
      RE_ENCODED,
    rights: {
      sourceUrl:
        'https://commons.wikimedia.org/wiki/File:Popo_Carnaval,_les_coulisses_de_l%E2%80%99h%C3%A9ritage.webm',
      licensor: "Juste Fabrice N'ZIMA / Ecran bleu",
      notes:
        "CC BY-SA 4.0 (self-uploaded by Ecran bleu for Wiki Loves Africa 2026; end credits verified: Directed By Juste Fabrice N'ZIMA, no third-party commercial music or broadcast archival footage). Approved by Legal (2026-12-23). French narration verified via Whisper; container audio wrongly tagged eng remuxed to fr. All ages: cultural documentary, content-based (Oxy editorial). File: Commons canonical 1080p VP9 WebM. Artwork: frames of the film, no AI imagery; Wikimedia / Wiki Loves Africa logos excluded.",
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/3/37/Popo_Carnaval%2C_les_coulisses_de_l%E2%80%99h%C3%A9ritage.webm',
      mime: 'video/webm',
      audioLanguage: 'fr',
    },
    backdrop: { at: 218 },
    poster: { at: 135, centerX: 0.44 },
    trailer: { at: 22, seconds: 15 },
    spokenAudioLanguages: ['fr'],
  },
  {
    slug: 'understories',
    kind: 'short',
    title: 'Understories',
    synopsis: [
      en(
        'In a pastel fantasy world, two companions, Kallen and Wulf, journey across mist-filled valleys and ancient stone ruins by lantern light in an intimate, dialogue-free 2D animated tale.',
      ),
      es(
        'En un mundo fantástico de tonos pastel, dos compañeros, Kallen y Wulf, recorren valles brumosos y antiguas ruinas de piedra a la luz de una linterna en un íntimo relato animado en 2D sin diálogos.',
      ),
      ar(
        'في عالم خيالي بألوان الباستيل، يرتحل رفيقان هما كالين وولف عبر وديان ضبابية وأطلال حجرية قديمة على ضوء فانوس في حكاية رسوم متحركة ثنائية الأبعاد حميمة بلا حوار.',
      ),
      bn(
        'প্যাস্টেল রঙের এক কাল্পনিক জগতে ক্যালেন ও উলফ নামের দুই সঙ্গী লণ্ঠনের আলোয় কুয়াশাচ্ছন্ন উপত্যকা ও প্রাচীন পাথরের ধ্বংসাবশেষ পেরিয়ে এগিয়ে যায় সংলাপহীন এই ২ডি অ্যানিমেটেড গল্পে।',
      ),
      ca(
        "En un món fantàstic de tons pastel, dos companys, Kallen i Wulf, recorren valls boiroses i antigues ruïnes de pedra a la llum d'una llanterna en un relat animat en 2D íntim i sense diàlegs.",
      ),
      de(
        'In einer pastellfarbenen Fantasiewelt wandern die beiden Gefährten Kallen und Wulf im Schein einer Laterne durch neblige Täler und alte Steinruinen — eine stille, dialogfreie 2D-Animation.',
      ),
      fr(
        "Dans un monde fantastique aux teintes pastel, deux compagnons, Kallen et Wulf, traversent des vallées brumeuses et d'anciennes ruines de pierre à la lueur d'une lanterne dans un récit animé 2D sans dialogue.",
      ),
      hi(
        'पेस्टल रंगों की एक काल्पनिक दुनिया में दो साथी, कैलेन और वुल्फ, लालटेन की रोशनी में धुंध भरी घाटियों और प्राचीन पत्थर के खंडहरों से गुजरते हैं—यह एक शांत, संवादरहित 2डी एनिमेटेड कहानी है।',
      ),
      id(
        'Di dunia fantasi bernuansa pastel, dua sahabat, Kallen dan Wulf, melintasi lembah berkabut dan reruntuhan batu kuno bermandikan cahaya lentera dalam kisah animasi 2D intim tanpa dialog.',
      ),
      it(
        'In un mondo fantastico dai toni pastello, due compagni, Kallen e Wulf, attraversano valli nebbiose e antiche rovine di pietra alla luce di una lanterna in un intimo racconto animato 2D senza dialoghi.',
      ),
      ja(
        'パステル調の幻想世界を舞台に、カレンとウルフの二人がランタンの灯りを頼りに霧深い谷と古い石の遺跡を旅する、セリフのない静謐な2Dアニメーション短編。',
      ),
      pt(
        'Em um mundo fantástico em tons pastel, dois companheiros, Kallen e Wulf, atravessam vales enevoados e antigas ruínas de pedra à luz de uma lanterna em um conto animado em 2D íntimo e sem diálogos.',
      ),
      ru(
        'В пастельном фэнтезийном мире двое спутников, Каллен и Вульф, идут при свете фонаря через туманные долины и древние каменные руины в камерной 2D-анимации без слов.',
      ),
      tr(
        'Pastel tonlu bir fantastik dünyada Kallen ve Wulf adlı iki yol arkadaşı, fener ışığında sisli vadileri ve kadim taş harabeleri aşan diyalogsuz ve samimi bir 2D animasyon yolculuğuna çıkıyor.',
      ),
      zh(
        '在柔和粉彩色调的奇幻世界中，卡伦与伍尔夫两位同伴提着灯笼穿越迷雾山谷与古老石砌遗迹，展开一段静谧而动人的无对白2D动画旅程。',
      ),
    ],
    year: 2025,
    runtimeMinutes: 4,
    director: 'ravenRugosa',
    genres: ['animation', 'fantasy'],
    licenseId: 'CC-BY-3.0',
    ageRating: '0',
    attribution: `Understories (2025) — ravenRugosa (theCorvidHive) — CC BY 3.0. ${RE_ENCODED}`,
    rights: {
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:RavenRugosa_-_Understories_(2025).ogv',
      licensor: 'ravenRugosa (theCorvidHive)',
      notes:
        'CC BY 3.0 (live YouTube -DO4rtwHBCY CC BY active; Commons LicenseReview by GRuban on 2025-05-22; end card verified: @theCorvidHive only, no third-party music or clips). Approved by Legal (2026-12-23). Dialogue-free (verified via Whisper: 0 segments with no_speech_prob < 0.8); container audio wrongly tagged eng remuxed to zxx. All ages: atmospheric fantasy animation, content-based (Oxy editorial). File: Wikimedia 1080p VP9 WebM transcode of canonical OGV. Artwork: frames of the film, no AI imagery.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      ...commons1080p('a/a9', 'RavenRugosa_-_Understories_%282025%29.ogv'),
      audioLanguage: 'zxx',
    },
    backdrop: { at: 230 },
    poster: { at: 201, centerX: 0.5 },
    trailer: { at: 195, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'the-gem-of-alukar',
    // Its title logo: the film's own title graphic, cut out by Mention to a transparent PNG (background removed, lettering unchanged).
    // Its title logo is a light ink (under 3:1 on the light page): a dark ground there.
    logoInk: 'light',
    titleLogos: titleLogo(
      'the-gem-of-alukar.png',
      'The Gem of Alukar',
      'The Gem of Alukar',
      'adapted',
    ),
    kind: 'short',
    title: 'The Gem of Alukar',
    synopsis: [
      en(
        'Three bickering animal adventurers trek through an enchanted forest to confront a glowing dragon and reclaim a stolen crystal, only to meet an unexpected twist in this widescreen 3D/2D hybrid animated short.',
      ),
      es(
        'Tres animales aventureros que no paran de discutir cruzan un bosque encantado para enfrentarse a un dragón luminoso y recuperar un cristal robado, topándose con un giro inesperado en este corto híbrido 3D y 2D.',
      ),
      ar(
        'يقطع ثلاثة مغامرين من الحيوانات كثيري الجدال غابة مسحورة لمواجهة تنين متوهج واستعادة بلورة مسروقة، ليفاجؤوا بمنعطف غير متوقع في هذا الفيلم القصير الذي يمزج بين الرسوم ثلاثية وثنائية الأبعاد.',
      ),
      bn(
        'তিন ঝগড়াটে পশু অভিযাত্রী এক জাদুকরী বন পেরিয়ে এক উজ্জ্বল ড্রাগনের মুখোমুখি হয় চুরি যাওয়া স্ফটিক উদ্ধারের জন্য, কিন্তু এই ৩ডি/২ডি হাইব্রিড অ্যানিমেটেড শর্টে অপেক্ষা করে এক অপ্রত্যাশিত মোড়।',
      ),
      ca(
        'Tres animals aventurers que no paren de discutir travessen un bosc encantat per enfrontar-se a un drac lluminós i recuperar un cristall robat, però es troben amb un gir inesperat en aquest curt híbrid 3D i 2D.',
      ),
      de(
        'Drei streitlustige Tier-Abenteurer ziehen durch einen verzauberten Wald, um einem leuchtenden Drachen einen gestohlenen Kristall abzuringen — mit einer überraschenden Wendung in diesem 3D/2D-Animationskurzfilm.',
      ),
      fr(
        'Trois animaux aventuriers querelleurs traversent une forêt enchantée pour affronter un dragon lumineux et récupérer un cristal volé, avant un retournement inattendu dans ce court métrage hybride 3D et 2D.',
      ),
      hi(
        'तीन आपस में नोकझोंक करने वाले पशु साहसी एक जादुई जंगल से गुजरते हुए चोरी हुआ क्रिस्टल वापस पाने के लिए एक चमकते ड्रैगन का सामना करते हैं, जहाँ इस 3डी/2डी एनिमेटेड शॉर्ट में एक अनोखा मोड़ आता है।',
      ),
      id(
        'Tiga hewan petualang yang gemar bertengkar menyusuri hutan ajaib demi menghadapi naga bercahaya dan merebut kembali kristal curian, sebelum kejutan tak terduga muncul dalam film pendek animasi hibrida 3D/2D ini.',
      ),
      it(
        'Tre animali avventurieri sempre in lite attraversano una foresta incantata per sfidare un drago luminoso e recuperare un cristallo rubato, fino a un colpo di scena inatteso in questo corto ibrido 3D e 2D.',
      ),
      ja(
        '言い争いの絶えない3匹の動物冒険者が、盗まれた水晶を取り戻すため魔法の森で光るドラゴンに挑むが、意外な結末が待ち受けるシネスコ3D・2Dハイブリッド短編アニメ。',
      ),
      pt(
        'Três animais aventureiros que não param de discutir cruzam uma floresta encantada para enfrentar um dragão luminoso e recuperar um cristal roubado, encontrando uma reviravolta inesperada neste curta híbrido 3D e 2D.',
      ),
      ru(
        'Трое вечно спорящих зверей-искателей приключений идут через волшебный лес, чтобы отнять у светящегося дракона похищенный кристалл, но в этой гибридной 3D/2D-анимации их ждет неожиданный поворот.',
      ),
      tr(
        'Sürekli atışan üç hayvan maceracı, çalınan bir kristali geri almak için büyülü ormanda parlayan bir ejderhayla yüzleşir; ancak bu 3D/2D hibrit kısa animasyonda onları beklenmedik bir sürpriz bekler.',
      ),
      zh(
        '三位一路斗嘴的动物冒险者穿越魔法森林，准备挑战发光巨龙以夺回被盗的水晶，却在这部宽银幕3D与2D融合的动画短片中迎来了意想不到的反转。',
      ),
    ],
    year: 2024,
    runtimeMinutes: 2,
    director: 'Jacob Snow',
    genres: ['animation', 'fantasy', 'comedy'],
    licenseId: 'CC-BY-3.0',
    ageRating: '8',
    attribution: `The Gem of Alukar (2024) — Jacob Snow / Destrin Productions — CC BY 3.0. ${RE_ENCODED}`,
    rights: {
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:Gem_of_Alukar,_The_(2024).ogv',
      licensor: 'Jacob Snow / Destrin Productions',
      notes:
        'CC BY 3.0 (live YouTube Yfqn0jrlPEQ CC BY active; Commons LicenseReview by GRuban on 2025-05-22; solo student project by Destrin Productions, no third-party music or clips). Approved by Legal (2026-12-23). Original English audio only (verified via Whisper; YouTube dubbed-auto tracks strictly excluded). Age 8+: mild cartoon fantasy dragon action, content-based (Oxy editorial). File: Wikimedia 1080p VP9 WebM transcode of canonical CinemaScope OGV. Artwork: frames of the film, no AI imagery.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      ...commons1080p('5/56', 'Gem_of_Alukar%2C_The_%282024%29.ogv'),
      audioLanguage: 'en',
    },
    backdrop: { at: 64 },
    poster: { at: 91, centerX: 0.36 },
    trailer: { at: 58, seconds: 15 },
    spokenAudioLanguages: ['en'],
  },
  {
    slug: 'seaside',
    kind: 'short',
    title: 'Seaside',
    synopsis: [
      en(
        'Following a quiet journey from a sleepy town onto a train bound for the coast, Soleil reaches the ocean shore in a hand-drawn 2D animated short scored with original chiptune music.',
      ),
      es(
        'Tras un tranquilo recorrido desde un pueblo silencioso hasta un tren rumbo a la costa, Soleil llega a la orilla del mar en un corto animado en 2D dibujado a mano con música chiptune original.',
      ),
      ar(
        'بعد رحلة هادئة من بلدة نائمة إلى قطار متجه نحو الساحل، تصل سولاي إلى شاطئ البحر في فيلم رسوم متحركة ثنائي الأبعاد مرسوم يدويًا بموسيقى إلكترونية أصلية.',
      ),
      bn(
        'এক শান্ত শহর থেকে উপকূলমুখী ট্রেনের নীরব যাত্রা শেষে সোলেই সাগরতীরে পৌঁছে যায়—মৌলিক চিপটিউন সংগীতে সাজানো হাতে আঁকা এই ২ডি অ্যানিমেটেড স্বল্পদৈর্ঘ্য চলচ্চিত্রে।',
      ),
      ca(
        "Després d'un recorregut tranquil des d'un poble adormit fins a un tren cap a la costa, Soleil arriba a la vora del mar en un curt animat en 2D dibuixat a mà amb música chiptune original.",
      ),
      de(
        'Nach einer stillen Reise aus einer verschlafenen Stadt im Zug Richtung Küste erreicht Soleil das Meeresufer — ein handgezeichneter 2D-Animationskurzfilm mit originaler Chiptune-Musik.',
      ),
      fr(
        "Au terme d'un voyage paisible d'une ville endormie jusqu'à un train en direction de la côte, Soleil rejoint le rivage dans un court métrage d'animation 2D dessiné à la main, rythmé par une musique chiptune originale.",
      ),
      hi(
        'एक शांत कस्बे से तट की ओर जाने वाली ट्रेन की खामोश यात्रा के बाद सोलेइल समुद्र के किनारे पहुँचती है—मौलिक चिपट्यून संगीत से सजी हाथ से बनी इस 2डी एनिमेटेड लघु फिल्म में।',
      ),
      id(
        'Menyusuri perjalanan sunyi dari kota kecil menuju kereta ke arah pesisir, Soleil akhirnya tiba di tepi laut dalam film pendek animasi 2D gambar tangan dengan musik chiptune orisinal.',
      ),
      it(
        'Dopo un viaggio silenzioso da una cittadina assopita fino a un treno diretto verso la costa, Soleil raggiunge la riva del mare in un corto animato 2D disegnato a mano con musica chiptune originale.',
      ),
      ja(
        '静かな町から海辺へ向かう列車に乗り、ソレイユが穏やかな波打ち際へとたどり着く。作者オリジナルのチップチューン音楽が彩る手描き2Dアニメーション短編。',
      ),
      pt(
        'Após uma jornada silenciosa de uma cidade pacata até um trem rumo ao litoral, Soleil chega à beira-mar em um curta animado em 2D desenhado à mão com trilha chiptune original.',
      ),
      ru(
        'Пройдя тихий путь из сонного городка на поезде к побережью, Солей выходит к самому берегу моря в нарисованной от руки 2D-анимации с оригинальной чиптюн-музыкой.',
      ),
      tr(
        'Sessiz bir kasabadan sahile giden bir trene uzanan dingin yolculuğun ardından Soleil deniz kıyısına ulaşır; özgün chiptune müzikle bezenmiş el çizimi bir 2D kısa animasyon.',
      ),
      zh(
        '从宁静的小镇出发，乘上驶向海岸的列车，索莱伊最终来到海滨——这是一部配以原创芯片音乐的手绘2D动画短片。',
      ),
    ],
    year: 2024,
    runtimeMinutes: 2,
    director: 'Rensaven',
    genres: ['animation'],
    licenseId: 'CC-BY-3.0',
    ageRating: '0',
    attribution: `Seaside (2024) — Rensaven — CC BY 3.0. ${RE_ENCODED}`,
    rights: {
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:Rensaven_-_Seaside_(2024).webm',
      licensor: 'Rensaven',
      notes:
        'CC BY 3.0 (live YouTube oP4hBzLLBik CC BY active; Commons LicenseReview by GRuban on 2024-06-18; 100% solo Rensaven animation and original Beepbox/piconica music). Approved by Legal (2026-12-23). Dialogue-free (verified via Whisper); untagged audio remuxed to zxx. All ages: poetic 2D animation, content-based (Oxy editorial). File: Commons canonical 1080p VP9 WebM. Artwork: zero-text frames of the film, no AI imagery.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/1/10/Rensaven_-_Seaside_%282024%29.webm',
      mime: 'video/webm',
      audioLanguage: 'zxx',
    },
    backdrop: { at: 79 },
    poster: { at: 92, centerX: 0.58 },
    trailer: { at: 75, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'requiem',
    // Its title logo: the film's own title graphic, cut out by Mention to a transparent PNG (background removed, lettering unchanged).
    // Its title logo is a light ink (under 3:1 on the light page): a dark ground there.
    logoInk: 'light',
    titleLogos: titleLogo('requiem.png', 'REQUIEM', 'Requiem', 'adapted'),
    kind: 'short',
    title: 'Requiem',
    synopsis: [
      en(
        'Told in a single unbroken 3D tracking shot, a lone figure walks through a fog-drenched dystopian street as silhouettes and unrest unfold around them between reality and virtuality.',
      ),
      es(
        'Rodado en un único plano secuencia 3D sin cortes, una figura solitaria avanza por una calle distópica cubierta de niebla mientras el conflicto estalla a su alrededor entre realidad y virtualidad.',
      ),
      ar(
        'في لقطة تتبع ثلاثية الأبعاد متواصلة دون قطع، يسير شخص وحيد عبر شارع ديستوبي غارق في الضباب بينما تتصاعد الاضطرابات والظلال من حوله بين الواقع والافتراض.',
      ),
      bn(
        'একটি অবিচ্ছিন্ন ৩ডি ট্র্যাকিং শটে এক একাকী মানুষ কুয়াশাচ্ছন্ন ডিস্টোপিয়ান রাস্তা ধরে হাঁটতে থাকে, যখন তার চারপাশে বাস্তব ও ভার্চুয়াল জগতের মাঝে অস্থিরতা ঘনিয়ে ওঠে।',
      ),
      ca(
        'Rodat en un únic pla seqüència 3D sense talls, una figura solitària camina per un carrer distòpic cobert de boira mentre el conflicte esclata al seu voltant entre realitat i virtualitat.',
      ),
      de(
        'In einer einzigen ungeschnittenen 3D-Kamerafahrt schreitet eine einsame Gestalt durch eine nebelverhangene dystopische Straße, während ringsum Unruhen zwischen Realität und Virtualität ausbrechen.',
      ),
      fr(
        "Réalisé en un unique plan-séquence 3D sans coupe, un personnage solitaire traverse une rue dystopique noyée dans le brouillard tandis que le chaos s'éveille autour de lui entre réel et virtuel.",
      ),
      hi(
        'बिना किसी कट वाले एक ही 3डी ट्रैकिंग शॉट में एक अकेला व्यक्ति कोहरे से भरी डिस्टोपियन सड़क पर आगे बढ़ता है, जबकि उसके चारों ओर वास्तविकता और आभासी दुनिया के बीच अशांति फैलती जाती है।',
      ),
      id(
        'Direkam dalam satu bidikan 3D panjang tanpa potongan, sosok penyendiri melangkah menyusuri jalanan distopia berkabut saat kekacauan dan bayangan bermunculan di antara realitas dan dunia virtual.',
      ),
      it(
        'Girato in un unico piano sequenza 3D senza stacchi, una figura solitaria attraversa una strada distopica avvolta nella nebbia mentre intorno esplode il conflitto tra realtà e virtualità.',
      ),
      ja(
        'ワンカットの3D長回しで描かれるディストピア短編。霧に包まれた通りを孤独な人物が歩み進むなか、現実と仮想の狭間で周囲に不穏な衝突が浮かび上がる。',
      ),
      pt(
        'Filmado em um único plano-sequência 3D sem cortes, uma figura solitária caminha por uma rua distópica coberta de névoa enquanto o conflito se desenrola ao seu redor entre realidade e virtualidade.',
      ),
      ru(
        'Снятый одним непрерывным 3D-планом, фильм следует за одинокой фигурой по окутанной туманом антиутопической улице, где вокруг разворачивается столкновение на грани реального и виртуального.',
      ),
      tr(
        'Kesintisiz tek bir 3D plan sekansta anlatılan filmde, yalnız bir figür sisle kaplı distopik bir caddede yürürken gerçeklik ile sanallık arasındaki kargaşa etrafını sarar.',
      ),
      zh(
        '全片采用一镜到底的3D长镜头，一位孤独的身影穿行在迷雾笼罩的反乌托邦街头，周围在现实与虚拟的边界上不断涌动着骚乱与剪影。',
      ),
    ],
    year: 2023,
    runtimeMinutes: 3,
    director: 'Joshua Why',
    genres: ['animation', 'science-fiction', 'drama'],
    licenseId: 'CC-BY-3.0',
    ageRating: '13',
    attribution: `Requiem (2023) — Joshua Why (prod. YEAZER) — CC BY 3.0. ${RE_ENCODED}`,
    rights: {
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:Joshua_Why_-_Requiem_(2023).webm',
      licensor: 'Joshua Why (prod. YEAZER)',
      notes:
        'CC BY 3.0 (Vimeo 877810008 + Commons LicenseReview by GRuban on 2024-02-22; end credits and Vimeo description verified: Written, Directed, Music, Sound Design, Color Grading & 3D by Joshua Why, produced by YEAZER). Approved by Legal (2026-12-23). Dialogue-free ambient sound design (verified via Whisper); untagged audio remuxed to zxx. Age 13+: dystopian street conflict atmosphere, content-based (Oxy editorial). File: Commons canonical 1536x1440 VP9 WebM (1080p transcode unavailable). Artwork: frames of the film, no AI imagery.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/a/aa/Joshua_Why_-_Requiem_%282023%29.webm',
      mime: 'video/webm',
      audioLanguage: 'zxx',
    },
    backdrop: { at: 73 },
    poster: { at: 111, centerX: 0.5 },
    trailer: { at: 65, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'loop',
    // Its title logo: the film's own title graphic, cut out by Mention to a transparent PNG (background removed, lettering unchanged).
    // Its title logo is a light ink (under 3:1 on the light page): a dark ground there.
    logoInk: 'light',
    titleLogos: titleLogo('loop.png', 'loop', 'Loop', 'adapted'),
    kind: 'short',
    title: 'Loop',
    synopsis: [
      en(
        'In this 4K hand-painted 2D animated suspense short, a small glowing traveler wanders through moonlit forests and dark corridors searching for answers, only to discover where every path leads.',
      ),
      es(
        'En este corto de suspense animado en 2D pintado a mano en 4K, un pequeño viajero luminoso recorre bosques iluminados por la luna y oscuros pasillos en busca de respuestas, descubriendo adónde lleva cada camino.',
      ),
      ar(
        'في هذا الفيلم القصير المشوّق من الرسوم المتحركة ثنائية الأبعاد المرسومة يدويًا بدقة 4K، يتجوّل مسافر صغير متوهج عبر غابات مقمرة وممرات مظلمة بحثًا عن إجابات، ليكتشف إلى أين تقود كل الدروب.',
      ),
      bn(
        '৪কে হাতে আঁকা ২ডি অ্যানিমেটেড এই সাসপেন্স স্বল্পদৈর্ঘ্যে এক ছোট্ট আলোকিত পথিক উত্তরের খোঁজে জ্যোৎস্নাভরা বন ও অন্ধকার করিডোর পেরিয়ে অবশেষে আবিষ্কার করে সব পথ কোথায় গিয়ে মেশে।',
      ),
      ca(
        'En aquest curt de suspens animat en 2D pintat a mà en 4K, un petit viatger lluminós recorre boscos il·luminats per la lluna i passadissos foscos buscant respostes, descobrint on mena cada camí.',
      ),
      de(
        'In diesem handgemalten 4K-2D-Animationskurzfilm voller Spannung wandert ein kleiner leuchtender Reisender durch mondhelle Wälder und dunkle Gänge auf der Suche nach Antworten — bis sich der Kreis schließt.',
      ),
      fr(
        "Dans ce court métrage d'animation 2D à suspense peint à la main en 4K, un petit voyageur lumineux erre entre forêts baignées de lune et couloirs obscurs en quête de réponses, avant de découvrir où mène chaque chemin.",
      ),
      hi(
        '4के हाथ से बनी इस 2डी एनिमेटेड सस्पेंस शॉर्ट फिल्म में एक छोटा चमकता मुसाफिर जवाबों की तलाश में चाँदनी जंगलों और अंधेरे गलियारों से गुजरता है, और अंततः जानता है कि हर रास्ता कहाँ ले जाता है।',
      ),
      id(
        'Dalam film pendek animasi 2D 4K bergenre suspens yang dilukis tangan ini, seorang pengelana kecil bercahaya menyusuri hutan bermandikan cahaya bulan dan lorong gelap demi mencari jawaban, hingga menemukan ke mana setiap jalan bermuara.',
      ),
      it(
        'In questo corto animato 2D di suspense dipinto a mano in 4K, un piccolo viaggiatore luminoso vaga tra foreste illuminate dalla luna e corridoi bui in cerca di risposte, scoprendo dove conduce ogni sentiero.',
      ),
      ja(
        '手描き背景の4K 2Dサスペンス短編アニメ。光を放つ小さな旅人が答えを求めて月夜の森と暗い回廊をさまよい、すべての道がたどり着く場所を目撃する。',
      ),
      pt(
        'Neste curta de suspense animado em 2D pintado à mão em 4K, um pequeno viajante luminoso percorre florestas ao luar e corredores sombrios em busca de respostas, descobrindo aonde cada caminho leva.',
      ),
      ru(
        'В этом нарисованном от руки 4K 2D-анимационном триллере маленький светящийся путник блуждает по лунным лесам и темным коридорам в поисках ответов, пока не узнает, куда ведет каждая дорога.',
      ),
      tr(
        'Elle boyanmış bu 4K 2D gerilim kısa animasyonunda küçük ve parlayan bir gezgin, yanıtlar ararken ay ışıklı ormanlardan ve karanlık koridorlardan geçip her yolun nereye çıktığını keşfeder.',
      ),
      zh(
        '在这部手绘4K 2D悬疑动画短片中，一位微小的发光旅人为了寻找答案穿过月光森林与幽暗走廊，最终发现每条道路究竟通向何方。',
      ),
    ],
    year: 2022,
    runtimeMinutes: 1,
    director: 'Jeremy Rech',
    genres: ['animation', 'mystery'],
    licenseId: 'CC-BY-3.0',
    ageRating: '8',
    attribution: `Loop (2022) — Jeremy Rech — CC BY 3.0. ${RE_ENCODED}`,
    rights: {
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:Jeremy_Rech_-_Loop_(2022).webm',
      licensor: 'Jeremy Rech',
      notes:
        'CC BY 3.0 (Commons LicenseReview by GRuban on 2022-10-17 verifying Vimeo 692632031; Vimeo URL currently 404/private, irrevocable CC BY 3.0 grant verified on Commons; end credits verified: personal animation and sound design by Jeremy Rech). Approved by Legal (2026-12-23). Dialogue-free (verified via Whisper); untagged audio remuxed to zxx. Age 8+: mild atmospheric suspense, content-based (Oxy editorial). File: Commons canonical 4K UHD (3840x2160) VP9 WebM (1080p transcode unavailable). Artwork: frames of the film, no AI imagery.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/a/af/Jeremy_Rech_-_Loop_%282022%29.webm',
      mime: 'video/webm',
      audioLanguage: 'zxx',
    },
    backdrop: { at: 27 },
    poster: { at: 8, centerX: 0.54 },
    trailer: { at: 22, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'luz-y-libertad',
    // Its title logo: the film's own title graphic, cut out by Mention to a transparent PNG (background removed, lettering unchanged).
    titleLogos: titleLogo(
      'luz-y-libertad.png',
      'LUZ Y LIBERTAD',
      'Luz y Libertad (Light and Freedom)',
      'adapted',
    ),
    kind: 'short',
    title: 'Luz y Libertad (Light and Freedom)',
    synopsis: [
      en(
        'In a hybrid 2D/3D thesis short, a long-banished angel confronts his creator over rebellion, exile, and the price of free will.',
      ),
      es(
        'En este corto de tesis en animación híbrida 2D/3D, un ángel desterrado confronta a su creador por la rebelión, el exilio y el precio del libre albedrío.',
      ),
      ar(
        'في فيلم تخرج قصير يمزج بين الرسوم المتحركة ثنائية وثلاثية الأبعاد، يواجه ملاك منفي خالقه حول التمرد والمنفى وثمن الإرادة الحرة.',
      ),
      bn(
        'হাইব্রিড ২ডি ও ৩ডি অ্যানিমেশনের এই থিসিস স্বল্পদৈর্ঘ্য চলচ্চিত্রে এক নির্বাসিত দেবদূত বিদ্রোহ, নির্বাসন ও স্বাধীন ইচ্ছার মূল্য নিয়ে তার স্রষ্টার মুখোমুখি হয়।',
      ),
      ca(
        "En aquest curt de tesi d'animació híbrida 2D/3D, un àngel desterrat confronta el seu creador per la rebel·lió, l'exili i el preu del lliure albir.",
      ),
      de(
        'In diesem hybriden 2D/3D-Abschlussfilm konfrontiert ein verbannter Engel seinen Schöpfer wegen Rebellion, Exil und dem Preis des freien Willens.',
      ),
      fr(
        "Dans ce court métrage de fin d'études mêlant 2D et 3D, un ange banni confronte son créateur au sujet de la rébellion, de l'exil et du prix du libre arbitre.",
      ),
      hi(
        'हाइब्रिड 2D/3D एनीमेशन की इस थीसिस शॉर्ट फिल्म में एक निर्वासित देवदूत विद्रोह, निर्वासन और स्वतंत्र इच्छा की कीमत को लेकर अपने सृष्टिकर्ता का सामना करता है।',
      ),
      id(
        'Dalam film pendek tugas akhir animasi hibrida 2D/3D ini, seorang malaikat yang lama diasingkan menghadapi penciptanya tentang pemberontakan, pengasingan, dan harga kehendak bebas.',
      ),
      it(
        'In questo cortometraggio di tesi in animazione ibrida 2D/3D, un angelo bandito affronta il suo creatore parlando di ribellione, esilio e del prezzo del libero arbitrio.',
      ),
      ja(
        '2Dと3Dを融合した卒業制作アニメ短編。追放された天使が創造主と向き合い、反逆と追放、そして自由意志の代償を問いかける。',
      ),
      pt(
        'Neste curta de tese em animação híbrida 2D/3D, um anjo banido confronta seu criador sobre rebelião, exílio e o preço do livre-arbítrio.',
      ),
      ru(
        'В дипломной короткометражке в гибридной 2D/3D-анимации изгнанный ангел предстаёт перед своим создателем, споря о мятеже, изгнании и цене свободы воли.',
      ),
      tr(
        'Hibrit 2D/3D animasyonlu bu bitirme kısa filminde, sürgün edilmiş bir melek isyan, sürgün ve özgür iradenin bedeli üzerine yaratıcısıyla yüzleşir.',
      ),
      zh(
        '这部融合2D与3D动画的毕业短片中，一位被流放的天使直面造物主，质问反叛、放逐与自由意志的代价。',
      ),
    ],
    year: 2024,
    runtimeMinutes: 2,
    director: 'William Margallo Espada',
    genres: ['animation', 'fantasy', 'drama'],
    licenseId: 'CC-BY-3.0',
    ageRating: '8',
    attribution:
      'Luz y Libertad (Light and Freedom) (2024) — William Margallo Espada (Cihznat), sound by Fer José Vera Vives — CC BY 3.0. ' +
      RE_ENCODED,
    rights: {
      sourceUrl:
        'https://commons.wikimedia.org/wiki/File:William_Espada_-_Light_and_Freedom_(2024).webm',
      licensor: 'William Margallo Espada (Cihznat)',
      notes:
        'CC BY 3.0 (live YouTube 1mQv3-fOFwg CC BY active; Commons LicenseReview by GRuban on 2024-10-04; end credits verified: Director/Animation/Editing William Margallo Espada (Cihznat), Sound Fer José Vera Vives, Dubbing William Margallo Espada & Fer José Vera Vives; no third-party commercial music or clips). Approved by Legal (2026-12-24). Spanish spoken audio verified via Whisper (burned-in English subtitles; container audio wrongly tagged eng remuxed to es). Age 8+: mild angelic/demonic thematic confrontation, content-based (Oxy editorial). File: Commons canonical 1080p VP9 WebM. Artwork: zero-subtitle frame (at 4s; poster centerX 0.50 crops out subtle top-left creator signature), no AI imagery.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/b/be/William_Espada_-_Light_and_Freedom_%282024%29.webm',
      mime: 'video/webm',
      audioLanguage: 'es',
    },
    backdrop: { at: 4 },
    poster: { at: 4, centerX: 0.5 },
    trailer: { at: 4, seconds: 15 },
    spokenAudioLanguages: ['es'],
  },
  {
    slug: 'et-si',
    kind: 'short',
    title: 'Et si...',
    synopsis: [
      en(
        'A handmade 4K paper-cutout stop-motion music short bringing to life an original French song about emotional distance and inner demons.',
      ),
      es(
        'Cortometraje musical artesanal en stop-motion 4K de papel recortado que da vida a una canción original en francés sobre la distancia emocional y los demonios internos.',
      ),
      ar(
        'فيلم موسيقي قصير مصنوع يدوياً بتقنية إيقاف الحركة بالورق المقصوص بدقة 4K، يجسد أغنية فرنسية أصلية عن المسافة العاطفية والشياطين الداخلية.',
      ),
      bn(
        'হাতে তৈরি ৪কে পেপার কাট-আউট স্টপ-মোশন মিউজিক শর্ট, যেখানে মানসিক দূরত্ব ও অন্তরের দ্বন্দ্ব নিয়ে একটি মৌলিক ফরাসি গান জীবন্ত হয়ে ওঠে।',
      ),
      ca(
        'Curtmetratge musical artesanal en stop-motion 4K de paper retallat que dona vida a una cançó original en francès sobre la distància emocional i els dimonis interiors.',
      ),
      de(
        'Ein handgefertigter 4K-Stop-Motion-Musikfilm aus Scherenschnittpapier, der einen französischen Originalsong über emotionale Distanz und innere Dämonen zum Leben erweckt.',
      ),
      fr(
        "Un court métrage musical artisanal en stop-motion 4K de papier découpé donnant vie à une chanson originale sur l'éloignement affectif et les démons intérieurs.",
      ),
      hi(
        'हाथ से बने पेपर कट-आउट स्टॉप-मोशन 4K म्यूजिक शॉर्ट में भावनात्मक दूरी और भीतर के द्वंद्व पर आधारित एक मौलिक फ्रेंच गीत सजीव हो उठता है।',
      ),
      id(
        'Film pendek musik stop-motion potongan kertas buatan tangan dalam 4K yang menghidupkan lagu Prancis orisinal tentang jarak emosional dan pergulatan batin.',
      ),
      it(
        'Un cortometraggio musicale artigianale in stop-motion 4K di carta ritagliata che dà vita a una canzone originale francese sulla distanza emotiva e i demoni interiori.',
      ),
      ja(
        '手作りの切り絵ストップモーション4K音楽短編。心の距離と内なる葛藤を歌うオリジナルのフランス語楽曲を鮮やかに描き出す。',
      ),
      pt(
        'Curta musical artesanal em stop-motion 4K de papel recortado que dá vida a uma canção original em francês sobre distância emocional e demônios interiores.',
      ),
      ru(
        'Рукодельный музыкальный короткометражный фильм в технике бумажной покадровой анимации 4K на оригинальную французскую песню об эмоциональной отчуждённости и внутренних демонах.',
      ),
      tr(
        'El yapımı kağıt kesme tekniğiyle çekilmiş 4K stop-motion müzik kısa filmi, duygusal mesafe ve içsel karanlık üzerine özgün bir Fransızca şarkıya hayat veriyor.',
      ),
      zh('一部手工剪纸定格动画4K音乐短片，以一首原创法语歌曲诉说情感疏离与内心的煎熬。'),
    ],
    year: 2024,
    runtimeMinutes: 3,
    director: 'Eris Nihilis',
    genres: ['animation', 'drama'],
    licenseId: 'CC-BY-3.0',
    ageRating: '8',
    attribution: `Et si... (2024) — Eris Nihilis / Chercoeur (vocals: Apo) — CC BY 3.0. ${RE_ENCODED}`,
    rights: {
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:Eris_Nihilis_-_Et_si..._(2024).webm',
      licensor: 'Eris Nihilis / Chercoeur (vocals: Apo)',
      notes:
        'CC BY 3.0 (live YouTube WolA7STYgSM CC BY active; Commons LicenseReview by GRuban on 2024-10-04; 100% original song composition, lyrics, and audio by Eris Nihilis with collaborative vocals by Apo; no ContentID claims or third-party music). Approved by Legal (2026-12-24). French song vocals verified via Whisper; container audio wrongly tagged eng remuxed to fr. Age 8+: melancholic emotional lyrics, content-based (Oxy editorial). File: Commons canonical 4K UHD 4:3 (2880x2160) VP9 WebM. Artwork: zero-text frames of the film, no AI imagery.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/4/46/Eris_Nihilis_-_Et_si..._%282024%29.webm',
      mime: 'video/webm',
      audioLanguage: 'fr',
    },
    backdrop: { at: 105 },
    poster: { at: 125, centerX: 0.44 },
    trailer: { at: 90, seconds: 15 },
    spokenAudioLanguages: ['fr'],
  },
  {
    slug: 'jeremy',
    kind: 'short',
    title: 'Jeremy',
    synopsis: [
      en(
        "A paper cut-out stop-motion folk horror short inspired by the Slavic Bubak legend, following a young man's eerie trip to an abandoned farm.",
      ),
      es(
        'Corto de terror folclórico en stop-motion de papel recortado inspirado en la leyenda eslava del Bubak, que sigue el inquietante viaje de un joven a una granja abandonada.',
      ),
      ar(
        'فيلم رعب فلكلوري قصير بتقنية إيقاف الحركة بالورق المقصوص مستوحى من أسطورة بوباك السلافية، يتابع رحلة شاب غريبة إلى مزرعة مهجورة.',
      ),
      bn(
        'স্লাভিক বুবাক কিংবদন্তি থেকে অনুপ্রাণিত পেপার কাট-আউট স্টপ-মোশন ফোক হরর স্বল্পদৈর্ঘ্য, যেখানে এক যুবকের পরিত্যক্ত খামারে ভুতুড়ে যাত্রা তুলে ধরা হয়েছে।',
      ),
      ca(
        "Curt de terror folklòric en stop-motion de paper retallat inspirat en la llegenda eslava del Bubak, que segueix l'inquietant viatge d'un jove a una granja abandonada.",
      ),
      de(
        'Ein Folk-Horror-Kurzfilm in Scherenschnitt-Stop-Motion, inspiriert von der slawischen Bubak-Legende, über den unheimlichen Ausflug eines jungen Mannes zu einer verlassenen Farm.',
      ),
      fr(
        "Un court métrage d'horreur folklorique en stop-motion de papier découpé inspiré de la légende slave du Bubak, suivant le périple inquiétant d'un jeune homme vers une ferme abandonnée.",
      ),
      hi(
        'स्लाविक बुबाक लोककथा से प्रेरित पेपर कट-आउट स्टॉप-मोशन फोक हॉरर शॉर्ट, जो एक सुनसान खेत की ओर एक युवक की डरावनी यात्रा को दिखाता है।',
      ),
      id(
        'Film pendek horor rakyat stop-motion potongan kertas yang terinspirasi legenda Slavia Bubak, mengikuti perjalanan mencekam seorang pemuda ke peternakan terbengkalai.',
      ),
      it(
        "Un cortometraggio folk horror in stop-motion di carta ritagliata ispirato alla leggenda slava del Bubak, che segue l'inquietante viaggio di un giovane verso una fattoria abbandonata.",
      ),
      ja(
        'スラヴの伝承「ブバク」に着想を得た切り絵ストップモーション・フォークホラー短編。廃農場を訪れた青年の不気味な体験を描く。',
      ),
      pt(
        'Curta de terror folclórico em stop-motion de papel recortado inspirado na lenda eslava do Bubak, acompanhando a viagem sombria de um jovem a uma fazenda abandonada.',
      ),
      ru(
        'Фолк-хоррор короткометражка в технике бумажной покадровой анимации по мотивам славянской легенды о Бубаке — о жуткой поездке юноши на заброшенную ферму.',
      ),
      tr(
        'Slav Bubak efsanesinden esinlenen kağıt kesme stop-motion halk korkusu kısa filmi, genç bir adamın terk edilmiş bir çiftliğe yaptığı ürpertici yolculuğu konu alıyor.',
      ),
      zh(
        '一部受斯拉夫布巴克传说启发的剪纸定格民俗恐怖短片，讲述一名年轻人前往废弃农场的诡异之旅。',
      ),
    ],
    year: 2024,
    runtimeMinutes: 3,
    director: 'Destiny Zukevich, Angelica Gallegos & Brianna Vela',
    genres: ['animation', 'horror'],
    licenseId: 'CC-BY-3.0',
    ageRating: '13',
    attribution:
      'Jeremy (2024) — Destiny Zukevich, Angelica Gallegos & Brianna Vela — CC BY 3.0. ' +
      RE_ENCODED,
    rights: {
      sourceUrl:
        'https://commons.wikimedia.org/wiki/File:Destiny_Zukevich_et_al._-_Jeremy_(2024).webm',
      licensor: 'Destiny Zukevich, Angelica Gallegos & Brianna Vela',
      notes:
        'CC BY 3.0 (live YouTube ybQ0IFn4_7g CC BY active; Commons LicenseReview by GRuban on 2024-03-24; opening/end credits verified: Destiny Zukevich, Angelica Gallegos & Brianna Vela; no third-party music or clips). Approved by Legal (2026-12-24). Dialogue-free ambient horror sound design (verified via Whisper auto & forced EN); container audio wrongly tagged eng remuxed to zxx. Age 13+: folk horror atmosphere inspired by the Slavic Bubak legend, content-based (Oxy editorial). File: Commons canonical 720p VP9 WebM. Artwork: zero-text frames of the film, no AI imagery.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/e/ef/Destiny_Zukevich_et_al._-_Jeremy_%282024%29.webm',
      mime: 'video/webm',
      audioLanguage: 'zxx',
    },
    backdrop: { at: 30 },
    poster: { at: 65, centerX: 0.58 },
    trailer: { at: 65, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'a-deal-in-magdurus',
    kind: 'short',
    title: 'A Deal in Magdurus',
    synopsis: [
      en(
        "When a cheeky desert fox tries to swipe a sharpshooter's loot in a fantasy canyon, their standoff turns into a high-stakes wager.",
      ),
      es(
        'Cuando una astuta zorra del desierto intenta robar el botín de un francotirador en un cañón de fantasía, su enfrentamiento se convierte en una apuesta de alto riesgo.',
      ),
      ar(
        'عندما تحاول ثعلبة صحراوية جريئة سرقة غنيمة قناص في وادٍ خيالي، تتحول مواجهتهما إلى رهان عالي المخاطر.',
      ),
      bn(
        'এক কল্পরাজ্যের গিরিখাতে এক ধূর্ত মরুশিয়াল যখন এক দক্ষ নিশানাবাজের মালামাল চুরি করতে যায়, তখন তাদের মুখোমুখি অবস্থান রোমাঞ্চকর বাজিতে রূপ নেয়।',
      ),
      ca(
        "Quan una astuta guineu del desert intenta robar el botí d'un franctirador en un canyó de fantasia, el seu enfrontament es converteix en una aposta d'alt risc.",
      ),
      de(
        'Als ein frecher Wüstenfuchs in einer Fantasy-Schlucht die Beute eines Scharfschützen stehlen will, wird aus der Konfrontation eine riskante Wette.',
      ),
      fr(
        "Lorsqu'un renard du désert effronté tente de dérober le butin d'un tireur d'élite dans un canyon fantastique, leur face-à-face se transforme en un pari risqué.",
      ),
      hi(
        'जब एक चालाक रेगिस्तानी लोमड़ी फैंटेसी घाटी में एक निशानेबाज़ का सामान चुराने की कोशिश करती है, तो उनका टकराव एक रोमांचक शर्त में बदल जाता है।',
      ),
      id(
        'Saat seekor rubah gurun yang nekat mencoba mencuri barang rampasan seorang penembak jitu di ngarai fantasi, konfrontasi mereka berubah menjadi taruhan berisiko tinggi.',
      ),
      it(
        'Quando una sfacciata volpe del deserto tenta di rubare il bottino di un cecchino in un canyon fantasy, il loro faccia a faccia si trasforma in una scommessa rischiosa.',
      ),
      ja(
        'ファンタジー世界の渓谷で、大胆な砂漠のキツネが狙撃手の荷物を盗もうとしたことから、二人の対峙は命運を懸けた賭けへと発展する。',
      ),
      pt(
        'Quando uma raposa astuta do deserto tenta roubar o saque de um atirador em um cânion de fantasia, o confronto se transforma em uma aposta arriscada.',
      ),
      ru(
        'Когда дерзкая пустынная лисица пытается стащить добычу снайпера в фэнтезийном каньоне, их противостояние перерастает в опасное пари.',
      ),
      tr(
        'Fantastik bir kanyonda kurnaz bir çöl tilkisi keskin nişancının ganimetini çalmaya kalkışınca, aralarındaki gerilim yüksek riskli bir iddiaya dönüşür.',
      ),
      zh(
        '在奇幻峡谷中，一只狡黠的沙漠狐试图偷走狙击手的战利品，双方的对峙随即演变成一场高风险的赌约。',
      ),
    ],
    year: 2023,
    runtimeMinutes: 2,
    director: 'NotSoProish',
    genres: ['animation', 'fantasy', 'comedy'],
    licenseId: 'CC-BY-3.0',
    ageRating: '8',
    attribution:
      'A Deal in Magdurus (2023) — NotSoProish (Glo character by @Cyprimm) — CC BY 3.0. ' +
      RE_ENCODED,
    rights: {
      sourceUrl:
        'https://commons.wikimedia.org/wiki/File:NotSoProish_-_Deal_in_Magdurus,_A_(2023).webm',
      licensor: 'NotSoProish (Glo character by @Cyprimm)',
      notes:
        "CC BY 3.0 (live YouTube 95PVhJx81Yw CC BY active; Commons LicenseReview by GRuban on 2023-11-24; end card verified: Kitsumi Fox by NotSoProish, Glo by @Cyprimm; Hyun's Dojo collaborative duelist OC format, no commercial IP or third-party music). Approved by Legal (2026-12-24). Dialogue-free audio (English comic speech bubbles only, verified via Whisper auto & forced EN); untagged audio remuxed to zxx. Age 8+: mild cartoon fantasy standoff, content-based (Oxy editorial). File: Commons canonical 720p VP9 WebM. Artwork: zero-text frames of the film, no AI imagery.",
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/a/a8/NotSoProish_-_Deal_in_Magdurus%2C_A_%282023%29.webm',
      mime: 'video/webm',
      audioLanguage: 'zxx',
    },
    backdrop: { at: 34 },
    poster: { at: 42, centerX: 0.36 },
    trailer: { at: 34, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'little-hope',
    // Its title logo: the film's own title graphic, cut out by Mention to a transparent PNG (background removed, lettering unchanged).
    // Its title logo is a light ink (under 3:1 on the light page): a dark ground there.
    logoInk: 'light',
    titleLogos: titleLogo('little-hope.png', 'Malá naděje', 'Little Hope (Malá naděje)', 'adapted'),
    kind: 'short',
    title: 'Little Hope (Malá naděje)',
    synopsis: [
      en(
        'A poetic Czech 2D graduation short that meditates on life, suffering, and quiet resilience through the solitary journey of a wolf.',
      ),
      es(
        'Poético corto checo de graduación en animación 2D que reflexiona sobre la vida, el sufrimiento y la resistencia silenciosa a través del viaje solitario de un lobo.',
      ),
      ar(
        'فيلم تخرج تشيكي شاعري قصير بالرسوم المتحركة ثنائية الأبعاد يتأمل الحياة والمعاناة والصمود الهادئ عبر رحلة ذئب وحيد.',
      ),
      bn(
        'চেক ২ডি অ্যানিমেশনের এক কাব্যিক স্নাতক স্বল্পদৈর্ঘ্য, যা এক একাকী নেকড়ের যাত্রার মধ্য দিয়ে জীবন, যন্ত্রণা ও নীরব সহনশীলতাকে তুলে ধরে।',
      ),
      ca(
        "Poètic curt txec de graduació en animació 2D que reflexiona sobre la vida, el patiment i la resistència silenciosa a través del viatge solitari d'un llop.",
      ),
      de(
        'Ein poetischer tschechischer 2D-Abschlussfilm, der durch die einsame Reise eines Wolfes über Leben, Leid und stille Widerstandskraft sinniert.',
      ),
      fr(
        "Un court métrage tchèque de fin d'études en animation 2D, poétique et contemplatif, qui médite sur la vie, la douleur et la résilience à travers le parcours d'un loup.",
      ),
      hi(
        'एक काव्यात्मक चेक 2D ग्रेजुएशन शॉर्ट फिल्म, जो एक अकेले भेड़िये की यात्रा के माध्यम से जीवन, पीड़ा और शांत जीवटता पर चिंतन करती है।',
      ),
      id(
        'Film pendek kelulusan animasi 2D Ceko yang puitis, merenungkan kehidupan, penderitaan, dan keteguhan hati melalui perjalanan sunyi seekor serigala.',
      ),
      it(
        'Un poetico cortometraggio ceco di diploma in animazione 2D che medita sulla vita, sulla sofferenza e sulla quieta resilienza attraverso il viaggio solitario di un lupo.',
      ),
      ja(
        'チェコの美術学校卒業制作による詩的な2Dアニメ短編。孤独な狼の旅を通して、生と苦しみ、そして静かな強さを見つめる。',
      ),
      pt(
        'Poético curta tcheco de graduação em animação 2D que reflete sobre a vida, o sofrimento e a resiliência silenciosa por meio da jornada solitária de um lobo.',
      ),
      ru(
        'Поэтичная чешская дипломная 2D-короткометражка, размышляющая о жизни, страдании и тихой стойкости через одинокий путь волка.',
      ),
      tr(
        'Yalnız bir kurdun yolculuğu üzerinden yaşam, acı ve sessiz direnç üzerine düşündüren şiirsel bir Çek 2D mezuniyet animasyon kısası.',
      ),
      zh('一部诗意的捷克2D毕业动画短片，借一匹孤狼的旅程沉思生命、苦痛与静默的坚韧。'),
    ],
    year: 2022,
    runtimeMinutes: 3,
    director: 'Vanda Šellenbergová',
    genres: ['animation', 'drama'],
    licenseId: 'CC-BY-3.0',
    ageRating: '8',
    attribution:
      'Little Hope (Malá naděje) (2022) — Vanda Šellenbergová (SoraShi676) — CC BY 3.0. ' +
      RE_ENCODED,
    rights: {
      sourceUrl:
        'https://commons.wikimedia.org/wiki/File:Vanda_%C5%A0ellenbergov%C3%A1_-_Little_Hope_(2022).webm',
      licensor: 'Vanda Šellenbergová (SoraShi676)',
      notes:
        'CC BY 3.0 (live YouTube H2vKG1YtGLM CC BY active; Commons LicenseReview by GRuban on 2023-11-24; end credits verified: Vanda Šellenbergová graduation film, no third-party commercial music). Approved by Legal (2026-12-24). Dialogue-free instrumental score (verified via Whisper: music-only across 161s); container audio wrongly tagged eng remuxed to zxx. Age 8+: poetic themes of injury and mortality, content-based (Oxy editorial). File: Commons canonical 1080p VP9 WebM. Artwork: zero-text frames of the film, no AI imagery; institutional school logo excluded.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/7/7c/Vanda_%C5%A0ellenbergov%C3%A1_-_Little_Hope_%282022%29.webm',
      mime: 'video/webm',
      audioLanguage: 'zxx',
    },
    backdrop: { at: 85 },
    poster: { at: 45, centerX: 0.5 },
    trailer: { at: 40, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'game-day-super-volley-ultra',
    // Its title logo: the film's own title graphic, cut out by Mention to a transparent PNG (background removed, lettering unchanged).
    // Its title logo is a light ink (under 3:1 on the light page): a dark ground there.
    logoInk: 'light',
    titleLogos: titleLogo(
      'game-day-super-volley-ultra.png',
      'GAME DAY',
      'Game Day: SUPER VOLLEY ULTRA!',
      'adapted',
    ),
    kind: 'short',
    title: 'Game Day: SUPER VOLLEY ULTRA!',
    synopsis: [
      en(
        'An explosive 21:9 anime-inspired 2D short where a high-stakes volleyball match erupts into over-the-top sakuga action and visual comedy.',
      ),
      es(
        'Explosivo corto 2D panorámico 21:9 de inspiración anime en el que un intenso partido de voleibol estalla en pura acción sakuga y humor visual.',
      ),
      ar(
        'فيلم رسوم متحركة قصير ثنائي الأبعاد بنسبة 21:9 مستوحى من الأنمي، تتحول فيه مباراة كرة طائرة حماسية إلى حركة مذهلة وكوميديا بصرية جامحة.',
      ),
      bn(
        '২১:৯ ওয়াইডস্ক্রিন অ্যানিমে-অনুপ্রাণিত দুরন্ত ২ডি স্বল্পদৈর্ঘ্য, যেখানে টানটান উত্তেজনার এক ভলিবল ম্যাচ রূপ নেয় জমজমাট অ্যাকশন ও দৃশ্যমান হাস্যরসে।',
      ),
      ca(
        "Explosiu curt 2D panoràmic 21:9 d'inspiració anime en què un intens partit de voleibol esclata en pura acció sakuga i humor visual.",
      ),
      de(
        'Ein explosiver 21:9-Kurzfilm im Anime-Stil, in dem ein Volleyballspiel voller Energie in spektakuläre Sakuga-Action und visuelle Comedy ausbricht.',
      ),
      fr(
        "Un court métrage 2D explosif en 21:9 inspiré de l'anime, où un match de volley survolté bascule dans une action sakuga déchaînée et un humour visuel percutant.",
      ),
      hi(
        'एनीमे शैली से प्रेरित यह दमदार 21:9 वाइडस्क्रीन 2D शॉर्ट फिल्म एक रोमांचक वॉलीबॉल मुकाबले को ज़बरदस्त एक्शन और विज़ुअल कॉमेडी में बदल देती है।',
      ),
      id(
        'Film pendek animasi 2D 21:9 bergaya anime yang meledak-ledak, mengubah pertandingan bola voli penuh gengsi menjadi aksi sakuga dan komedi visual yang seru.',
      ),
      it(
        'Un esplosivo cortometraggio 2D in 21:9 ispirato agli anime, in cui una partita di pallavolo ad alta tensione esplode in pura azione sakuga e comicità visiva.',
      ),
      ja(
        '21:9ワイドスクリーンで描くアニメ調2D短編。白熱のバレーボール試合が圧巻の作画アクションとビジュアルコメディへと炸裂する。',
      ),
      pt(
        'Explosivo curta 2D em 21:9 inspirado em anime, no qual uma partida de vôlei eletrizante explode em ação sakuga frenética e humor visual.',
      ),
      ru(
        'Динамичная 2D-короткометражка в формате 21:9 в духе аниме, где напряжённый волейбольный матч превращается в взрывной экшен и яркую визуальную комедию.',
      ),
      tr(
        'Anime esintili dinamik 21:9 2D kısa filmde, kıyasıya bir voleybol maçı coşkulu aksiyon ve görsel komediye dönüşüyor.',
      ),
      zh(
        '一部充满张力的21:9宽银幕动漫风2D短片，将激烈的排球对决引爆为畅快淋漓的作画动作与视觉喜剧。',
      ),
    ],
    year: 2022,
    runtimeMinutes: 2,
    director: 'Max Jayzeh',
    genres: ['animation', 'comedy'],
    licenseId: 'CC-BY-3.0',
    ageRating: '0',
    attribution: `Game Day: SUPER VOLLEY ULTRA! (2022) — Max Jayzeh — CC BY 3.0. ${RE_ENCODED}`,
    rights: {
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:Max_Jayzeh_-_Game_Day_(2022).webm',
      licensor: 'Max Jayzeh',
      notes:
        'CC BY 3.0 (live YouTube YeWOf8eW6Gg CC BY active; Commons LicenseReview by GRuban on 2024-02-06; opening/end cards verified, no ContentID claims or third-party music credits). Approved by Legal (2026-12-24). Dialogue-free energetic sound design (verified via Whisper auto & forced EN: empty transcript); container audio wrongly tagged eng remuxed to zxx. All ages: exuberant sports animation comedy, content-based (Oxy editorial). File: Commons canonical 2520x1080 (21:9) VP9 WebM. Artwork: zero-text frames of the film, no AI imagery; Sheridan College institutional logo excluded.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/8/86/Max_Jayzeh_-_Game_Day_%282022%29.webm',
      mime: 'video/webm',
      audioLanguage: 'zxx',
    },
    backdrop: { at: 38 },
    poster: { at: 96, centerX: 0.52 },
    trailer: { at: 5, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'miras-journal',
    kind: 'short',
    title: "Mira's Journal",
    synopsis: [
      en(
        'While flipping through her childhood diaries, a young woman revisits old crushes, awkward milestones, and warm memories with her grandfather—discovering with tender humor how much she has grown.',
      ),
      es(
        'Al releer sus diarios de la infancia, una joven revive antiguos amores platónicos, momentos incómodos y recuerdos entrañables con su abuelo, descubriendo con humor y ternura cuánto ha crecido.',
      ),
      ar(
        'بينما تتصفح شابة يوميات طفولتها، تستعيد مشاعرها القديمة ومواقفها المحرجة وذكرياتها الدافئة مع جدها، لتكتشف بخفة ظل وحنان كم كبرت وتغيرت.',
      ),
      bn(
        'শৈশবের ডায়েরির পাতা উল্টাতে উল্টাতে এক তরুণী তার পুরোনো ভালো লাগা, অপ্রস্তুত মুহূর্ত আর দাদুর সঙ্গে মধুর স্মৃতিগুলো ফিরে দেখে, আর হাস্যরস ও মমতায় বুঝতে পারে সে কতটা বড় হয়েছে।',
      ),
      ca(
        "Mentre rellegeix els seus diaris d'infància, una jove reviu antics amors platònics, moments incòmodes i records entranyables amb el seu avi, descobrint amb humor i tendresa quant ha crescut.",
      ),
      de(
        'Beim Durchblättern ihrer Kindheitstagebücher erlebt eine junge Frau alte Schwärmereien, peinliche Momente und liebevolle Erinnerungen an ihren Großvater wieder und erkennt mit warmem Humor, wie sehr sie gewachsen ist.',
      ),
      fr(
        "En feuilletant ses journaux d'enfance, une jeune femme revisite ses anciens coups de cœur, ses maladresses et de tendres souvenirs avec son grand-père, découvrant avec humour combien elle a grandi.",
      ),
      hi(
        'अपने बचपन की डायरियों के पन्ने पलटते हुए एक युवती अपने पुराने आकर्षण, अजीब पलों और दादाजी के साथ बिताई प्यारी यादों को फिर से जीती है, और हल्के-फुल्के अंदाज़ में महसूस करती है कि वह कितनी बड़ी हो गई है।',
      ),
      id(
        'Saat membuka kembali buku harian masa kecilnya, seorang perempuan muda mengenang cinta monyet, momen canggung, dan kenangan hangat bersama kakeknya—lalu menyadari dengan jenaka betapa ia telah bertumbuh.',
      ),
      it(
        "Sfogliando i suoi diari d'infanzia, una giovane donna rivive vecchie cotte, momenti imbarazzanti e teneri ricordi con il nonno, scoprendo con dolce ironia quanto sia cresciuta.",
      ),
      ja(
        '子どもの頃の日記を読み返すうち、若い女性は昔の淡い恋心や気恥ずかしい思い出、祖父との温かい記憶をたどり、自分がどれほど成長したかをユーモラスに実感する。',
      ),
      pt(
        'Ao folhear seus diários de infância, uma jovem revisita antigas paixões, momentos constrangedores e memórias afetuosas com o avô, descobrindo com humor e ternura o quanto cresceu.',
      ),
      ru(
        'Перелистывая детские дневники, молодая женщина вспоминает старые влюблённости, неловкие моменты и тёплые дни с дедушкой — и с добрым юмором осознаёт, как сильно повзрослела.',
      ),
      tr(
        'Çocukluk günlüklerini karıştıran genç bir kadın, eski hoşlantılarını, tuhaf anılarını ve dedesiyle paylaştığı sıcak hatıraları yeniden hatırlayarak ne kadar büyüdüğünü ince bir mizahla fark eder.',
      ),
      zh(
        '翻阅童年日记时，一位年轻女孩重温了青涩暗恋、尴尬瞬间以及与祖父的温暖回忆，在温柔幽默中发现自己已悄然成长。',
      ),
    ],
    year: 2022,
    runtimeMinutes: 1,
    director: 'Rachel Huang',
    genres: ['animation', 'comedy', 'drama'],
    licenseId: 'CC-BY-3.0',
    ageRating: '0',
    attribution:
      'Mira\'s Journal (2022) — Rachel Huang (Fireia) — CC BY 3.0; music "Ambiment" by Kevin MacLeod (incompetech.com) — CC BY 4.0. ' +
      RE_ENCODED,
    rights: {
      sourceUrl:
        'https://commons.wikimedia.org/wiki/File:Rachel_Huang_-_Mira%27s_Journal_(2022).webm',
      licensor: 'Rachel Huang (Fireia); music: Kevin MacLeod (incompetech.com)',
      notes:
        'CC BY 3.0 video (live YouTube EPYTdISgUNk CC BY active; Commons LicenseReview by GRuban on 2024-02-06) + music "Ambiment" by Kevin MacLeod (incompetech.com) under CC BY 4.0 (credited in official YouTube description; 0 ContentID claims). Approved by Legal (2026-12-25). English spoken narration verified via Whisper (19 segments; container audio tagged eng). All ages: lighthearted coming-of-age animated short, content-based (Oxy editorial). File: Commons canonical 1080p VP9 WebM. Artwork: zero-text frames of the film (at 5s backdrop, 62s poster), no AI imagery; RMIT University institutional logo excluded.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/4/40/Rachel_Huang_-_Mira%27s_Journal_%282022%29.webm',
      mime: 'video/webm',
      audioLanguage: 'en',
    },
    backdrop: { at: 5 },
    poster: { at: 62, centerX: 0.56 },
    trailer: { at: 2, seconds: 15 },
    spokenAudioLanguages: ['en'],
  },
  {
    slug: 'wormdog',
    kind: 'short',
    title: 'Wormdog',
    synopsis: [
      en(
        'An endearing, surreal 3D introduction to Wormdog, a curious pink creature wandering a colorful world in search of a new best friend.',
      ),
      es(
        'Una entrañable y surrealista presentación en 3D de Wormdog, una curiosa criatura rosa que recorre un mundo colorido en busca de su nuevo mejor amigo.',
      ),
      ar(
        'تقديم ثلاثي الأبعاد ساحر وسريالي لكائن وردي غريب ولطيف يُدعى وورمدوغ، يتجول في عالم مليء بالألوان بحثًا عن أفضل صديق جديد.',
      ),
      bn(
        'ওয়ার্মডগের সঙ্গে এক মিষ্টি ও পরাবাস্তব ৩ডি পরিচয়—রঙিন জগতে ঘুরে বেড়ানো এক কৌতূহলী গোলাপি প্রাণী, যে তার নতুন সেরা বন্ধু খুঁজছে।',
      ),
      ca(
        'Una entranyable i surrealista presentació en 3D de Wormdog, una curiosa criatura rosa que recorre un món ple de color a la recerca del seu nou millor amic.',
      ),
      de(
        'Eine liebenswerte, surreale 3D-Vorstellung von Wormdog, einer neugierigen rosa Kreatur, die eine farbenfrohe Welt auf der Suche nach einem neuen besten Freund durchstreift.',
      ),
      fr(
        "Une présentation 3D attendrissante et surréaliste de Wormdog, une curieuse créature rose qui parcourt un monde coloré à la recherche d'un nouveau meilleur ami.",
      ),
      hi(
        'वर्मडॉग का एक प्यारा और अनूठा 3D परिचय—एक जिज्ञासु गुलाबी जीव जो एक नए सबसे अच्छे दोस्त की तलाश में रंगीन दुनिया में घूमता है।',
      ),
      id(
        'Perkenalan 3D yang menggemaskan dan surealis tentang Wormdog, makhluk merah muda yang penasaran dan menjelajahi dunia penuh warna demi mencari sahabat baru.',
      ),
      it(
        'Una presentazione 3D tenera e surreale di Wormdog, una curiosa creatura rosa che esplora un mondo colorato alla ricerca di un nuovo migliore amico.',
      ),
      ja(
        'カラフルな世界を歩き回り、新しい親友を探す不思議なピンクの生き物「ワームドッグ」を愛らしくシュールに描いた3Dアニメーション。',
      ),
      pt(
        'Uma apresentação 3D cativante e surreal de Wormdog, uma curiosa criatura rosa que percorre um mundo colorido em busca de um novo melhor amigo.',
      ),
      ru(
        'Трогательное и сюрреалистичное 3D-знакомство с Вормдогом — любопытным розовым существом, которое бродит по яркому миру в поисках нового лучшего друга.',
      ),
      tr(
        'Renkli bir dünyada kendine yeni bir en iyi arkadaş arayan meraklı pembe yaratık Wormdog ile sevimli ve gerçeküstü bir 3D tanışma.',
      ),
      zh(
        '一部可爱而超现实的3D短片，介绍了好奇的粉色生物“虫虫狗”在色彩斑斓的世界里漫游、寻找新挚友的故事。',
      ),
    ],
    year: 2019,
    runtimeMinutes: 2,
    director: 'Simone Kousol Graham',
    genres: ['animation', 'comedy', 'fantasy'],
    licenseId: 'CC-BY-3.0',
    ageRating: '0',
    attribution: `Wormdog (2019) — Simone Kousol Graham (music: Tomáš Andel) — CC BY 3.0. ${RE_ENCODED}`,
    rights: {
      sourceUrl:
        'https://commons.wikimedia.org/wiki/File:Simone_Kousol_Graham_-_Wormdog_(2019).webm',
      licensor: 'Simone Kousol Graham (music: Tomáš Andel)',
      notes:
        'CC BY 3.0 (Vimeo 355319864 irrevocable grant verified by Commons LicenseReview by GRuban on 2022-07-08; end credits verified: Created by Simone Kousol Graham, Music composed by Tomáš Andel; original score, no third-party commercial music). Approved by Legal (2026-12-25). Dialogue-free audio verified via Whisper auto & forced EN (0 speech segments); untagged audio remuxed to zxx. All ages: whimsical 3D creature short, content-based (Oxy editorial). File: Commons canonical 1080p VP9 WebM. Artwork: zero-text frame of the film (at 77s), no AI imagery.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/3/32/Simone_Kousol_Graham_-_Wormdog_%282019%29.webm',
      mime: 'video/webm',
      audioLanguage: 'zxx',
    },
    backdrop: { at: 77 },
    poster: { at: 77, centerX: 0.46 },
    trailer: { at: 16, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'butterflies',
    // Its title logo: the film's own title graphic, cut out by Mention to a transparent PNG (background removed, lettering unchanged).
    titleLogos: titleLogo('butterflies.png', 'butterflies', 'Butterflies', 'adapted'),
    kind: 'short',
    title: 'Butterflies',
    synopsis: [
      en(
        'Shy and lovestruck, Peter tries to gather the courage to talk to the barista at the coffee cart—while literally battling a swarm of glowing blue butterflies bursting from his stomach.',
      ),
      es(
        'Tímido y enamorado, Peter intenta reunir valor para hablar con la chica del carrito de café mientras lucha literalmente contra un enjambre de mariposas azules brillantes que brotan de su estómago.',
      ),
      ar(
        'يحاول بيتر الخجول والواقع في الحب جمع شجاعته للتحدث إلى صانعة القهوة، بينما يصارع حرفيًا سربًا من الفراشات الزرقاء المتوهجة التي تنطلق من معدته.',
      ),
      bn(
        'লাজুক ও প্রেমে পড়া পিটার কফি কার্টের তরুণীর সঙ্গে কথা বলার সাহস জোগাড় করার চেষ্টা করে—আর সেই সঙ্গে আক্ষরিক অর্থেই তার পেট থেকে বেরিয়ে আসা উজ্জ্বল নীল প্রজাপতির ঝাঁকের সঙ্গে লড়াই করে।',
      ),
      ca(
        "Tímid i enamorat, en Peter intenta reunir valor per parlar amb la noia del carretó de cafè mentre lluita literalment contra un eixam de papallones blaves brillants que li surten de l'estómac.",
      ),
      de(
        'Schüchtern und verliebt versucht Peter, den Mut aufzubringen, die Barista am Kaffeestand anzusprechen – während er buchstäblich gegen einen Schwarm leuchtend blauer Schmetterlinge in seinem Bauch kämpft.',
      ),
      fr(
        "Timide et amoureux, Peter tente de rassembler son courage pour parler à la barista du kiosque à café, tout en affrontant littéralement une nuée de papillons bleus lumineux qui s'échappent de son ventre.",
      ),
      hi(
        'शर्मीला और प्यार में पड़ा पीटर कॉफ़ी कार्ट की लड़की से बात करने की हिम्मत जुटाने की कोशिश करता है—जबकि उसके पेट से सचमुच चमकती नीली तितलियों का झुंड निकल पड़ता है।',
      ),
      id(
        'Pemalu dan sedang jatuh cinta, Peter mencoba mengumpulkan keberanian untuk menyapa barista di gerobak kopi—sambil benar-benar bergulat dengan kawanan kupu-kupu biru bercahaya yang beterbangan dari perutnya.',
      ),
      it(
        'Timido e innamorato, Peter cerca di trovare il coraggio di parlare con la ragazza del chiosco del caffè, lottando letteralmente contro uno sciame di farfalle blu luminose che gli esplodono nello stomaco.',
      ),
      ja(
        'シャイで恋に落ちたピーターは、コーヒーカートの店員に話しかける勇気を振り絞ろうとするが、お腹から文字通りあふれ出す光る青い蝶の群れと格闘する羽目になる。',
      ),
      pt(
        'Tímido e apaixonado, Peter tenta reunir coragem para conversar com a barista do carrinho de café, enquanto luta literalmente contra um enxame de borboletas azuis brilhantes que saem de seu estômago.',
      ),
      ru(
        'Застенчивый и влюблённый Питер пытается набраться смелости, чтобы заговорить с девушкой из кофейного киоска, буквально сражаясь со стаей светящихся синих бабочек, вырывающихся из его живота.',
      ),
      tr(
        'Utangaç ve âşık Peter, kahve arabasındaki baristayla konuşmak için cesaretini toplamaya çalışırken karnından kelimenin tam anlamıyla fışkıran parlak mavi kelebek sürüsüyle mücadele eder.',
      ),
      zh(
        '害羞又陷入爱河的彼得鼓起勇气想和咖啡车女孩搭话，却不得不与从胃里真正涌出的发光蓝蝴蝶群展开一场手忙脚乱的较量。',
      ),
    ],
    year: 2018,
    runtimeMinutes: 2,
    director: 'Abby Boyce',
    genres: ['animation', 'comedy'],
    licenseId: 'CC-BY-3.0',
    ageRating: '0',
    attribution: `Butterflies (2018) — Abby Boyce (music: Ben van de Water) — CC BY 3.0. ${RE_ENCODED}`,
    rights: {
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:Abby_Boyce_-_Butterflies_(2018).webm',
      licensor: 'Abby Boyce (music: Ben van de Water)',
      notes:
        'CC BY 3.0 (Vimeo 268219865 irrevocable grant verified by Commons LicenseReview by GRuban on 2022-07-17; end credits verified: A film by Abby Boyce, Music: Ben van de Water, Produced at Ringling College of Art + Design; original student-thesis score, no third-party commercial music). Approved by Legal (2026-12-25). Dialogue-free instrumental score verified via Whisper (music-only across 134s); untagged audio remuxed to zxx. All ages: charming romantic comedy short, content-based (Oxy editorial). File: Commons canonical 1080p VP9 WebM. Artwork: zero-text frames of the film (at 78s backdrop, 69s poster), no AI imagery; Ringling College institutional logo excluded.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/5/58/Abby_Boyce_-_Butterflies_%282018%29.webm',
      mime: 'video/webm',
      audioLanguage: 'zxx',
    },
    backdrop: { at: 78 },
    poster: { at: 69, centerX: 0.55 },
    trailer: { at: 65, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'blight',
    kind: 'short',
    title: 'Blight',
    synopsis: [
      en(
        'In the year 2087, a neon-lit abandoned city inhabited only by rats has its fragile routine shattered when a mysterious mechanical arrival begins to warp reality itself.',
      ),
      es(
        'En el año 2087, una ciudad abandonada iluminada por neones y habitada solo por ratas ve quebrada su rutina cuando la llegada de un misterioso ente mecánico empieza a distorsionar la realidad.',
      ),
      ar(
        'في عام 2087، تنقلب الرتابة الهشة لمدينة مهجورة مضاءة بالنيون لا يسكنها سوى الجرذان، حين يصل كائن ميكانيكي غامض يبدأ بتشويه الواقع نفسه.',
      ),
      bn(
        '২০৮৭ সালে, কেবল ইঁদুরদের বসবাস থাকা নিয়ন-আলোয় ভরা এক পরিত্যক্ত শহরের ভঙ্গুর দৈনন্দিন ছন্দ ভেঙে পড়ে, যখন এক রহস্যময় যান্ত্রিক আগন্তুক বাস্তবতাকেই বদলে দিতে শুরু করে।',
      ),
      ca(
        "L'any 2087, una ciutat abandonada il·luminada per neons i habitada només per rates veu trencada la seva fràgil rutina quan l'arribada d'un misteriós ésser mecànic comença a distorsionar la realitat.",
      ),
      de(
        'Im Jahr 2087 wird der zerbrechliche Alltag einer verlassenen, neonbeleuchteten Stadt voller Ratten erschüttert, als eine geheimnisvolle mechanische Erscheinung beginnt, die Realität selbst zu verzerren.',
      ),
      fr(
        "En 2087, une ville abandonnée baignée de néons et peuplée uniquement de rats voit sa fragile routine brisée lorsqu'une mystérieuse présence mécanique commence à déformer la réalité.",
      ),
      hi(
        'वर्ष 2087 में, नीयन रोशनी से जगमगाते और केवल चूहों से बसे एक वीरान शहर की शांत दिनचर्या तब टूट जाती है, जब एक रहस्यमयी यांत्रिक आगंतुक वास्तविकता को ही मोड़ने लगता है।',
      ),
      id(
        'Pada tahun 2087, rutinitas rapuh sebuah kota terbengkalai berhiaskan neon yang hanya dihuni tikus pecah ketika kedatangan sosok mekanis misterius mulai membengkokkan kenyataan.',
      ),
      it(
        "Nell'anno 2087, la fragile routine di una città abbandonata illuminata al neon e abitata solo da ratti viene spezzata dall'arrivo di una misteriosa entità meccanica che inizia a distorcere la realtà.",
      ),
      ja(
        '2087年、ネオンに照らされネズミだけが暮らす廃墟の都市。謎めいた機械の存在が現実そのものを歪め始めたとき、彼らのささやかな日常は一変する。',
      ),
      pt(
        'No ano de 2087, uma cidade abandonada iluminada por néons e habitada apenas por ratos tem sua frágil rotina abalada quando a chegada de uma misteriosa entidade mecânica começa a distorcer a realidade.',
      ),
      ru(
        'В 2087 году хрупкий уклад заброшенного неонового города, населённого одними крысами, рушится, когда загадочный механический пришелец начинает искажать саму реальность.',
      ),
      tr(
        '2087 yılında, yalnızca farelerin yaşadığı neon ışıklı terk edilmiş bir şehrin kırılgan düzeni, gizemli bir mekanik varlığın gerçekliği bükmeye başlamasıyla altüst olur.',
      ),
      zh(
        '公元2087年，一座霓虹闪烁、唯有老鼠栖息的废弃城市平静不再——一个神秘机械存在的降临，开始扭曲现实本身。',
      ),
    ],
    year: 2018,
    runtimeMinutes: 4,
    director: 'Victoria Kociman',
    genres: ['animation', 'science-fiction', 'mystery'],
    licenseId: 'CC-BY-SA-3.0',
    ageRating: '8',
    attribution:
      'Blight (2018) — Victoria Kociman (with Juan Meneses, Francisco Caselli & Junior Pajuelo) — CC BY-SA 3.0. ' +
      RE_ENCODED,
    rights: {
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:Victoria_Kociman_-_Blight_(2018).webm',
      licensor: 'Victoria Kociman (with Juan Meneses, Francisco Caselli & Junior Pajuelo)',
      notes:
        'CC BY-SA 3.0 (Vimeo 269107584 irrevocable grant verified by Commons LicenseReview by GRuban on 2022-06-12; end credits & Vimeo description verified: Direction/Modeling/Editing Victoria Kociman, Animation/Sound editor Juan Meneses & Victoria Kociman, Collaborators Francisco Caselli & Junior Pajuelo; original sound, no third-party commercial music). Approved by Legal (2026-12-25). Dialogue-free atmospheric score verified via Whisper auto & forced EN (music-only across 235s); untagged audio remuxed to zxx. Age 8+: mild eerie post-apocalyptic sci-fi tension, content-based (Oxy editorial). File: Commons canonical 1080p VP9 WebM. Artwork: zero-text frames of the film (at 18s backdrop, 87s poster), no AI imagery.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/f/f5/Victoria_Kociman_-_Blight_%282018%29.webm',
      mime: 'video/webm',
      audioLanguage: 'zxx',
    },
    backdrop: { at: 18 },
    poster: { at: 87, centerX: 0.5 },
    trailer: { at: 15, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'aki',
    kind: 'short',
    title: 'Aki',
    synopsis: [
      en(
        'In Edo-period Kyoto, a hardworking young servant girl and a stray Shiba Inu form an unbreakable bond—until a tense encounter with ruthless samurai changes their fate forever.',
      ),
      es(
        'En el Kioto del periodo Edo, una joven sirvienta y un perro callejero forjan un vínculo inquebrantable, hasta que un tenso encuentro con unos samuráis despiadados cambia su destino para siempre.',
      ),
      ar(
        'في كيوتو خلال فترة إيدو، تنشأ صداقة لا تنفصم بين خادمة شابة وكلب شارد، إلى أن يقلب لقاء متوتر مع ساموراي قساة مصيرهما إلى الأبد.',
      ),
      bn(
        'এদো যুগের কিয়োটোতে এক পরিশ্রমী তরুণী ভৃত্য ও একটি পথকুকুরের মধ্যে অটুট বন্ধন গড়ে ওঠে—যতক্ষণ না নির্দয় সামুরাইদের সঙ্গে এক উত্তেজনাপূর্ণ মুখোমুখি হওয়া তাদের ভাগ্য চিরতরে বদলে দেয়।',
      ),
      ca(
        'Al Kyoto del període Edo, una jove serventa i un gos de carrer forgen un vincle indestructible, fins que un tens enfrontament amb uns samurais despietats canvia el seu destí per sempre.',
      ),
      de(
        'Im Kyoto der Edo-Zeit schließen eine fleißige junge Dienerin und ein streunender Shiba Inu eine unzertrennliche Freundschaft – bis eine dramatische Begegnung mit skrupellosen Samurai ihr Schicksal für immer verändert.',
      ),
      fr(
        "Dans le Kyoto de l'époque d'Edo, une jeune servante et un chien errant nouent une amitié indéfectible, jusqu'à ce qu'une rencontre tendue avec des samouraïs impitoyables bouleverse leur destin à jamais.",
      ),
      hi(
        'एडो काल के क्योटो में एक मेहनती युवा सेविका और एक आवारा कुत्ते के बीच अटूट दोस्ती हो जाती है—जब तक कि निर्दयी समुराइयों से एक तनावपूर्ण टकराव उनकी किस्मत हमेशा के लिए बदल नहीं देता।',
      ),
      id(
        'Di Kyoto pada zaman Edo, seorang pelayan muda yang pekerja keras dan seekor anjing liar menjalin ikatan tak terpisahkan—hingga pertemuan menegangkan dengan samurai kejam mengubah nasib mereka selamanya.',
      ),
      it(
        'Nella Kyoto del periodo Edo, una giovane serva e un cane randagio stringono un legame indissolubile, finché un teso scontro con spietati samurai non cambia per sempre il loro destino.',
      ),
      ja(
        '江戸時代の京都。奉公に励む少女キヨと野良犬アキはかけがえのない絆を結ぶが、非情な侍たちとの緊迫した遭遇が二人の運命を大きく変えてしまう。',
      ),
      pt(
        'Na Quioto do período Edo, uma jovem criada e um cão vira-lata constroem um laço inquebrável, até que um tenso encontro com samurais implacáveis muda o destino dos dois para sempre.',
      ),
      ru(
        'В Киото эпохи Эдо трудолюбивая юная служанка и бездомный пёс становятся неразлучными друзьями, пока напряжённая встреча с безжалостными самураями навсегда не меняет их судьбу.',
      ),
      tr(
        "Edo dönemi Kyoto'sunda çalışkan genç bir hizmetçi ile sahipsiz bir köpek arasında kopmaz bir bağ kurulur; ta ki acımasız samuraylarla yaşanan gergin bir karşılaşma kaderlerini sonsuza dek değiştirene kadar.",
      ),
      zh(
        '在江户时代的京都，一名勤劳的年轻女仆与一只流浪柴犬结下深厚羁绊，直到与冷酷武士的紧张遭遇彻底改变了他们的命运。',
      ),
    ],
    year: 2017,
    runtimeMinutes: 9,
    director: 'Taylor Reynolds',
    genres: ['animation', 'drama'],
    licenseId: 'CC-BY-3.0',
    ageRating: '8',
    attribution: `Aki (2017) — Taylor Reynolds (music: Karin Okada) — CC BY 3.0. ${RE_ENCODED}`,
    rights: {
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:Taylor_Reynolds_-_Aki_(2017).webm',
      licensor: 'Taylor Reynolds (music: Karin Okada)',
      notes:
        'CC BY 3.0 (Vimeo 217272461 irrevocable grant verified by Commons LicenseReview by GRuban on 2024-03-07; end credits verified: Story/Animation Taylor Reynolds, Produced by Aidan Wood, Music by Karin Okada, Sound design by Helena McGill; original score, no third-party commercial music). Approved by Legal (2026-12-25). Japanese spoken dialogue verified via Whisper (61 segments, 100% Japanese with burned-in English subtitles); untagged audio remuxed to ja. Age 8+: emotional historical drama with mild peril and loss, content-based (Oxy editorial). File: Commons canonical 1080p VP9 WebM. Artwork: zero-subtitle frames of the film (at 81s backdrop, 428s poster), no AI imagery; Chapman University / Dodge College institutional logo excluded.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/0/06/Taylor_Reynolds_-_Aki_%282017%29.webm',
      mime: 'video/webm',
      audioLanguage: 'ja',
    },
    backdrop: { at: 81 },
    poster: { at: 428, centerX: 0.45 },
    trailer: { at: 35, seconds: 15 },
    spokenAudioLanguages: ['ja'],
  },
  {
    slug: 'my-moon',
    // Its title logo: the film's own title graphic, cut out by Mention to a transparent PNG (background removed, lettering unchanged).
    // Its title logo is a light ink (under 3:1 on the light page): a dark ground there.
    logoInk: 'light',
    titleLogos: titleLogo('my-moon.png', 'MY MOON', 'My Moon', 'adapted'),
    kind: 'short',
    title: 'My Moon',
    synopsis: [
      en(
        'A dialogue-free 3D space adventure created entirely in Blender, following a lone primate cosmonaut facing a sudden crisis aboard an orbital craft—and an unexpected rescue in the void.',
      ),
      es(
        'Una aventura espacial en 3D sin diálogos creada íntegramente en Blender, que sigue a un solitario cosmonauta primate ante una repentina crisis en órbita y un rescate inesperado en el vacío.',
      ),
      ar(
        'مغامرة فضائية ثلاثية الأبعاد صامتة صُنعت بالكامل ببرنامج بلندر، تتابع رائد فضاء وحيدًا يواجه أزمة مفاجئة على متن مركبته المدارية ثم إنقاذًا غير متوقع في الفضاء.',
      ),
      bn(
        'সম্পূর্ণ ব্লেন্ডারে নির্মিত সংলাপহীন এক ৩ডি মহাকাশ অভিযান, যেখানে কক্ষপথের মহাকাশযানে হঠাৎ সংকটে পড়া এক একাকী মহাকাশচারী প্রাইমেট ও মহাশূন্যে তার অপ্রত্যাশিত উদ্ধারের গল্প ফুটে উঠেছে।',
      ),
      ca(
        "Una aventura espacial en 3D sense diàlegs creada íntegrament amb Blender, que segueix un solitari cosmonauta primat davant d'una crisi sobtada en òrbita i un rescat inesperat al buit.",
      ),
      de(
        'Ein dialogfreies 3D-Weltraumabenteuer, vollständig in Blender entstanden: Ein einsamer Primaten-Kosmonaut gerät an Bord seines Raumschiffs in eine plötzliche Krise – bis unerwartete Rettung naht.',
      ),
      fr(
        'Une aventure spatiale 3D sans dialogue entièrement réalisée sous Blender, suivant un cosmonaute primate solitaire confronté à une crise soudaine en orbite et à un sauvetage inattendu dans le vide.',
      ),
      hi(
        'पूरी तरह ब्लेंडर में बनी एक संवाद-रहित 3D अंतरिक्ष यात्रा, जिसमें कक्षा में एक अकेले प्राइमेट अंतरिक्ष यात्री को अचानक संकट का सामना करना पड़ता है—और अंतरिक्ष के सन्नाटे में अप्रत्याशित मदद मिलती है।',
      ),
      id(
        'Petualangan luar angkasa 3D tanpa dialog yang dibuat sepenuhnya dengan Blender, mengikuti seorang kosmonaut primata yang menghadapi krisis mendadak di orbit—dan penyelamatan tak terduga di ruang hampa.',
      ),
      it(
        "Un'avventura spaziale 3D senza dialoghi realizzata interamente in Blender, che segue un solitario cosmonauta primate alle prese con una crisi improvvisa in orbita e un salvataggio inatteso nel vuoto.",
      ),
      ja(
        '全編Blenderで制作されたセリフなしの3D宇宙アドベンチャー。軌道上の宇宙船で突然の危機に陥った孤独な霊長類宇宙飛行士と、漆黒の宇宙での思いがけない救出劇を描く。',
      ),
      pt(
        'Uma aventura espacial 3D sem diálogos criada inteiramente no Blender, acompanhando um cosmonauta primata solitário diante de uma crise súbita em órbita e de um resgate inesperado no vácuo.',
      ),
      ru(
        'Бессловесное 3D-космическое приключение, полностью созданное в Blender: одинокий космонавт-примат сталкивается с внезапной аварией на орбите и неожиданной помощью в открытом космосе.',
      ),
      tr(
        'Tamamen Blender ile üretilmiş diyalogsuz bir 3D uzay macerası: yörüngedeki aracında ani bir krizle yüzleşen yalnız bir primat kozmonot ve uzay boşluğunda beklenmedik bir kurtarma.',
      ),
      zh(
        '一部完全使用 Blender 制作的无对白3D太空冒险短片，讲述一名孤独的灵长类宇航员在轨道飞船突发危机后，在浩瀚太空中迎来意外救援的故事。',
      ),
    ],
    year: 2017,
    runtimeMinutes: 4,
    director: 'Nikolay Prodanov',
    genres: ['animation', 'science-fiction'],
    licenseId: 'CC-BY-4.0',
    ageRating: '8',
    attribution: `My Moon (2017) — Nikolay Prodanov — CC BY 4.0. ${RE_ENCODED}`,
    rights: {
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:Nikolay_Prodanov_-_My_Moon.webm',
      licensor: 'Nikolay Prodanov',
      notes:
        'CC BY 4.0 (live YouTube oLBkLZD6phs CC BY active; Commons LicenseReview by Clpo13 on 2019-01-17; explicit CC BY 4.0 badge rendered in end credits; 100% open-source pipeline with Blender, Krita, Inkscape, and original OpenMPT music; no third-party commercial music). Approved by Legal (2026-12-25). Dialogue-free musical score verified via Whisper (music-only across 225s); container audio wrongly tagged eng remuxed to zxx. Age 8+: mild sci-fi space emergency peril, content-based (Oxy editorial). File: Commons canonical 1080p VP9 WebM. Artwork: zero-text frame of the film (at 132s), no AI imagery.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/1/13/Nikolay_Prodanov_-_My_Moon.webm',
      mime: 'video/webm',
      audioLanguage: 'zxx',
    },
    backdrop: { at: 132 },
    poster: { at: 132, centerX: 0.55 },
    trailer: { at: 125, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'nani-ma',
    // Its title logo: the film's own title graphic, cut out by Mention to a transparent PNG (background removed, lettering unchanged).
    // Its title logo is a light ink (under 3:1 on the light page): a dark ground there.
    logoInk: 'light',
    titleLogos: titleLogo('nani-ma.png', 'nanima', 'Nani Ma', 'adapted'),
    kind: 'movie',
    title: 'Nani Ma',
    synopsis: [
      en(
        'Musamoni Panigrahi, a 95-year-old grandmother in Odisha, shares the songs and stories she has carried since the 1920s, in Baleswari Odia and Santali, before they are lost forever. The first documentary made in this dialect.',
      ),
      es(
        'Musamoni Panigrahi, una abuela de 95 años de Odisha, comparte las canciones e historias que guarda desde los años veinte, en odia baleswari y santali, antes de que se pierdan para siempre. El primer documental rodado en este dialecto.',
      ),
      ar(
        'موساموني بانيغراهي، جدة تبلغ 95 عامًا من أوديشا، تشارك الأغاني والحكايات التي تحملها منذ عشرينيات القرن الماضي، باللهجة الباليسوارية من الأوديا وبالسنتالية، قبل أن تضيع إلى الأبد. أول فيلم وثائقي يُصوَّر بهذه اللهجة.',
      ),
      bn(
        'ওড়িশার ৯৫ বছর বয়সী ঠাকুরমা মুসামনি পানিগ্রাহী ১৯২০-এর দশক থেকে বয়ে আনা তাঁর গান ও গল্পগুলো বালেশ্বরী ওড়িয়া ও সাঁওতালিতে শোনান, সেগুলো চিরতরে হারিয়ে যাওয়ার আগে। এই উপভাষায় নির্মিত প্রথম তথ্যচিত্র।',
      ),
      ca(
        "Musamoni Panigrahi, una àvia de 95 anys d'Odisha, comparteix les cançons i històries que guarda des dels anys vint, en odia baleswari i santali, abans que es perdin per sempre. El primer documental rodat en aquest dialecte.",
      ),
      de(
        'Musamoni Panigrahi, eine 95-jährige Großmutter aus Odisha, teilt die Lieder und Geschichten, die sie seit den 1920er-Jahren bewahrt, auf Baleswari-Odia und Santali, bevor sie für immer verloren gehen. Der erste Dokumentarfilm in diesem Dialekt.',
      ),
      fr(
        "Musamoni Panigrahi, une grand-mère de 95 ans de l'Odisha, partage les chansons et les histoires qu'elle porte depuis les années 1920, en odia baleswari et en santali, avant qu'elles ne disparaissent à jamais. Le premier documentaire tourné dans ce dialecte.",
      ),
      hi(
        'ओडिशा की 95 वर्षीय दादी मुसामनी पानीग्रही 1920 के दशक से संजोए अपने गीत और किस्से बालेश्वरी ओड़िया और संताली में सुनाती हैं, इससे पहले कि वे हमेशा के लिए खो जाएँ। इस बोली में बना पहला वृत्तचित्र।',
      ),
      id(
        'Musamoni Panigrahi, seorang nenek berusia 95 tahun dari Odisha, membagikan lagu dan kisah yang ia simpan sejak tahun 1920-an, dalam bahasa Odia Baleswari dan Santali, sebelum semuanya hilang selamanya. Film dokumenter pertama yang dibuat dalam dialek ini.',
      ),
      it(
        "Musamoni Panigrahi, una nonna di 95 anni dell'Odisha, condivide le canzoni e le storie che custodisce dagli anni Venti, in odia baleswari e santali, prima che vadano perdute per sempre. Il primo documentario girato in questo dialetto.",
      ),
      ja(
        'オディシャに暮らす95歳の祖母ムサモニ・パニグラヒが、1920年代から受け継いできた歌や物語を、失われる前にバレシュワリ・オディア語とサンタル語で語り継ぐ。この方言で制作された初のドキュメンタリー。',
      ),
      pt(
        'Musamoni Panigrahi, uma avó de 95 anos de Odisha, compartilha as canções e histórias que guarda desde os anos 1920, em odia baleswari e santali, antes que se percam para sempre. O primeiro documentário feito neste dialeto.',
      ),
      ru(
        'Мусамони Паниграхи, 95-летняя бабушка из Одиши, делится песнями и историями, которые хранит с 1920-х годов, на балешварском диалекте ория и на сантали, пока они не исчезли навсегда. Первый документальный фильм, снятый на этом диалекте.',
      ),
      tr(
        "Odisha'lı 95 yaşındaki büyükanne Musamoni Panigrahi, 1920'lerden beri sakladığı şarkıları ve hikâyeleri, sonsuza dek kaybolmadan önce Baleswari Odia ve Santali dillerinde paylaşıyor. Bu lehçede çekilen ilk belgesel.",
      ),
      zh(
        '奥里萨邦95岁的祖母穆萨莫尼·帕尼格拉希用巴莱什瓦尔奥里亚语和桑塔利语，讲述她自20世纪20年代以来一直珍藏的歌谣与故事，以免它们永远失传。这是第一部以该方言拍摄的纪录片。',
      ),
    ],
    year: 2022,
    runtimeMinutes: 36,
    director: 'Subhashish Panigrahi',
    genres: ['documentary'],
    licenseId: 'CC-BY-SA-4.0',
    ageRating: '0',
    attribution: `Nani Ma (2022) — Subhashish Panigrahi / O Foundation — CC BY-SA 4.0. ${RE_ENCODED}`,
    rights: {
      sourceUrl: 'https://archive.org/details/nani-ma-dvd-2022',
      licensor: 'Subhashish Panigrahi / O Foundation',
      notes:
        'CC BY-SA 4.0: the director\'s own Internet Archive upload (nani-ma-dvd-2022, licenseurl by-sa/4.0, rights "(c) 2022. Subhashish Panigrahi. CC BY-SA 4.0.") and the end-credit grant; https://theofdn.org/film/nanima/ states CC BY-SA 4.0. End credits list third-party sound effects under CC BY 3.0 and CC BY 4.0 only; no NC/ND or commercial music. Approved by Legal (2026-12-28). Audio in Baleswari Odia and Santali (Internet Archive language ori); spokenAudioLanguages or, sat; the file\'s audio stream is tagged or (its main language). File: the Internet Archive H.264 854x480 derivative of the 1080p ProRes master (nani-ma-prores422HQ.mp4, letterboxed 2.35:1 picture, no burned-in subtitles). The other 480p derivative (NaniMa2022.mp4) has burned-in English subtitles and is not used. The 1080p ProRes master is 43.8 GB and is not used. No separate subtitle file is published. Artwork: zero-text frames of the film (at 720s backdrop, 720s poster), no AI imagery; O Foundation and OpenSpeaks logos excluded.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://archive.org/download/nani-ma-dvd-2022/nani-ma-prores422HQ.mp4',
      mime: 'video/mp4',
      audioLanguage: 'or',
    },
    backdrop: { at: 720 },
    poster: { at: 720, centerX: 0.42 },
    trailer: { at: 700, seconds: 15 },
    spokenAudioLanguages: ['or', 'sat'],
  },
  {
    slug: 'the-volunteer-archivists',
    kind: 'movie',
    title: 'The Volunteer Archivists',
    synopsis: [
      en(
        'A collective of volunteers in Odisha rescues and digitizes more than 11,000 books, newspapers and periodicals from the past 200 years, pressing on despite legal battles over the archives.',
      ),
      es(
        'Un colectivo de voluntarios de Odisha rescata y digitaliza más de 11.000 libros, periódicos y publicaciones de los últimos 200 años, y sigue adelante pese a las batallas legales por los archivos.',
      ),
      ar(
        'مجموعة من المتطوعين في أوديشا تنقذ وترقمن أكثر من 11,000 كتاب وصحيفة ودورية من آخر مئتي عام، وتواصل عملها رغم المعارك القانونية حول الأرشيفات.',
      ),
      bn(
        'ওড়িশার একদল স্বেচ্ছাসেবক গত ২০০ বছরের ১১,০০০-এর বেশি বই, সংবাদপত্র ও সাময়িকী উদ্ধার করে ডিজিটাইজ করেন, আর আর্কাইভ নিয়ে আইনি লড়াই সত্ত্বেও কাজ চালিয়ে যান।',
      ),
      ca(
        "Un col·lectiu de voluntaris d'Odisha rescata i digitalitza més d'11.000 llibres, diaris i publicacions dels últims 200 anys, i continua endavant malgrat les batalles legals pels arxius.",
      ),
      de(
        'Ein Kollektiv von Freiwilligen in Odisha rettet und digitalisiert mehr als 11.000 Bücher, Zeitungen und Zeitschriften aus den letzten 200 Jahren und macht trotz rechtlicher Auseinandersetzungen um die Archive weiter.',
      ),
      fr(
        "Un collectif de bénévoles de l'Odisha sauve et numérise plus de 11 000 livres, journaux et périodiques des 200 dernières années, et poursuit son travail malgré des batailles juridiques autour des archives.",
      ),
      hi(
        'ओडिशा के स्वयंसेवकों का एक समूह पिछले 200 वर्षों की 11,000 से अधिक किताबें, अख़बार और पत्रिकाएँ बचाकर डिजिटल बनाता है, और अभिलेखों को लेकर कानूनी लड़ाइयों के बावजूद काम जारी रखता है।',
      ),
      id(
        'Sebuah kolektif relawan di Odisha menyelamatkan dan mendigitalkan lebih dari 11.000 buku, surat kabar, dan terbitan berkala dari 200 tahun terakhir, dan terus bekerja meski menghadapi pertarungan hukum atas arsip tersebut.',
      ),
      it(
        "Un collettivo di volontari dell'Odisha recupera e digitalizza più di 11.000 libri, giornali e periodici degli ultimi 200 anni, andando avanti nonostante le battaglie legali sugli archivi.",
      ),
      ja(
        'オディシャのボランティアの集団が、過去200年の書籍、新聞、定期刊行物1万1000点以上を救出してデジタル化し、アーカイブをめぐる法廷闘争にもかかわらず活動を続ける。',
      ),
      pt(
        'Um coletivo de voluntários de Odisha resgata e digitaliza mais de 11.000 livros, jornais e periódicos dos últimos 200 anos, seguindo em frente apesar das batalhas judiciais pelos arquivos.',
      ),
      ru(
        'Коллектив волонтёров из Одиши спасает и оцифровывает более 11 000 книг, газет и периодических изданий за последние 200 лет, продолжая работу несмотря на судебные споры вокруг архивов.',
      ),
      tr(
        "Odisha'daki bir gönüllü topluluğu, son 200 yılın 11.000'den fazla kitabını, gazetesini ve süreli yayınını kurtarıp dijitalleştiriyor ve arşivler üzerine yaşanan hukuki mücadelelere rağmen çalışmayı sürdürüyor.",
      ),
      zh(
        '奥里萨邦的一个志愿者团体抢救并数字化了过去200年间的11000多本书籍、报纸和期刊，尽管围绕这些档案陷入法律纠纷，他们仍坚持不懈。',
      ),
    ],
    year: 2023,
    runtimeMinutes: 19,
    director: 'Subhashish Panigrahi',
    genres: ['documentary'],
    licenseId: 'CC-BY-SA-4.0',
    ageRating: '0',
    attribution:
      'The Volunteer Archivists (2023) — Subhashish Panigrahi / O Foundation — CC BY-SA 4.0. ' +
      RE_ENCODED,
    rights: {
      sourceUrl: 'https://archive.org/details/the-volunteer-archivists-2023',
      licensor: 'Subhashish Panigrahi / O Foundation',
      notes:
        "CC BY-SA 4.0: the director's own Internet Archive upload of the 2023 version (the-volunteer-archivists-2023, licenseurl by-sa/4.0) and the end-credit grant; https://theofdn.org/film/tva/ states CC BY-SA 4.0. End credits: no third-party commercial music or archival clips. Approved by Legal (2026-12-28). English spoken audio verified with sampled Whisper (clips at 120s and 600s). File: the Internet Archive H.264 854x480 derivative (letterboxed 2.35:1 picture); the 1080p MOV original is 2.55 GB and is not used. Subtitles: the official English SRT in the same CC BY-SA 4.0 item (283 cues, UTF-8, valid timestamps). Artwork: zero-text frames of the film (at 510s backdrop, 510s poster), no AI imagery; O Foundation logo excluded.",
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://archive.org/download/the-volunteer-archivists-2023/1-the-volunteer-archivists-2023-cc.mp4',
      mime: 'video/mp4',
      audioLanguage: 'en',
    },
    subtitles: [
      {
        language: 'en',
        label: 'English',
        source: 'url',
        url: 'https://archive.org/download/the-volunteer-archivists-2023/1-the-volunteer-archivists-2023-cc-en.srt',
        credit: 'Subhashish Panigrahi / O Foundation, CC BY-SA 4.0',
        creditUrl: 'https://archive.org/details/the-volunteer-archivists-2023',
        license: { name: 'CC BY-SA 4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0/' },
      },
    ],
    backdrop: { at: 510 },
    poster: { at: 510, centerX: 0.52 },
    trailer: { at: 500, seconds: 15 },
    spokenAudioLanguages: ['en'],
  },
  {
    slug: 'gyani-maiya',
    // Its title logo: the film's own title graphic, cut out by Mention to a transparent PNG (background removed, lettering unchanged).
    // Its title logo is a light ink (under 3:1 on the light page): a dark ground there.
    logoInk: 'light',
    titleLogos: titleLogo('gyani-maiya.png', 'Gyani Maiya', 'Gyani Maiya', 'adapted'),
    kind: 'movie',
    title: 'Gyani Maiya',
    synopsis: [
      en(
        'A portrait of Gyani Maiya Sen-Kusunda, one of the last speakers of Kusunda, a nearly extinct language isolate of Nepal, and of the struggle to keep her language and memory alive.',
      ),
      es(
        'Retrato de Gyani Maiya Sen-Kusunda, una de las últimas hablantes del kusunda, una lengua aislada de Nepal casi extinta, y de la lucha por mantener vivas su lengua y su memoria.',
      ),
      ar(
        'بورتريه لغياني مايا سين-كوسوندا، إحدى آخر المتحدثات بلغة الكوسوندا، وهي لغة معزولة في نيبال تكاد تنقرض، وللنضال من أجل إبقاء لغتها وذاكرتها حيتين.',
      ),
      bn(
        'নেপালের প্রায় বিলুপ্ত বিচ্ছিন্ন ভাষা কুসুন্ডার শেষ ভাষীদের একজন জ্ঞানী মায়া সেন-কুসুন্ডার প্রতিকৃতি, আর তাঁর ভাষা ও স্মৃতিকে বাঁচিয়ে রাখার সংগ্রাম।',
      ),
      ca(
        'Retrat de Gyani Maiya Sen-Kusunda, una de les últimes parlants del kusunda, una llengua aïllada del Nepal gairebé extingida, i de la lluita per mantenir vives la seva llengua i la seva memòria.',
      ),
      de(
        'Ein Porträt von Gyani Maiya Sen-Kusunda, einer der letzten Sprecherinnen des Kusunda, einer fast ausgestorbenen isolierten Sprache Nepals, und vom Kampf, ihre Sprache und ihr Gedächtnis lebendig zu halten.',
      ),
      fr(
        "Portrait de Gyani Maiya Sen-Kusunda, l'une des dernières locutrices du kusunda, une langue isolée du Népal presque éteinte, et du combat pour garder vivantes sa langue et sa mémoire.",
      ),
      hi(
        'नेपाल की लगभग विलुप्त एकाकी भाषा कुसुंडा की अंतिम वक्ताओं में से एक ज्ञानी मैया सेन-कुसुंडा का चित्रण, और उनकी भाषा व स्मृति को जीवित रखने के संघर्ष की कहानी।',
      ),
      id(
        'Potret Gyani Maiya Sen-Kusunda, salah satu penutur terakhir bahasa Kusunda, bahasa isolat Nepal yang hampir punah, serta perjuangan menjaga bahasa dan ingatannya tetap hidup.',
      ),
      it(
        'Ritratto di Gyani Maiya Sen-Kusunda, una delle ultime parlanti del kusunda, una lingua isolata del Nepal quasi estinta, e della lotta per mantenere vive la sua lingua e la sua memoria.',
      ),
      ja(
        'ネパールのほぼ消滅した孤立言語クスンダ語を話す最後の一人、ギャニ・マイヤ・セン＝クスンダの肖像と、その言語と記憶を守り続けようとする闘いを描く。',
      ),
      pt(
        'Retrato de Gyani Maiya Sen-Kusunda, uma das últimas falantes do kusunda, uma língua isolada do Nepal quase extinta, e da luta para manter vivas sua língua e sua memória.',
      ),
      ru(
        'Портрет Гьяни Майи Сен-Кусунда, одной из последних носительниц кусунда — почти исчезнувшего изолированного языка Непала, и борьбы за то, чтобы сохранить её язык и память.',
      ),
      tr(
        "Nepal'in neredeyse yok olmuş yalıtık dili Kusunda'nın son konuşurlarından Gyani Maiya Sen-Kusunda'nın portresi ve onun dilini ve hatırasını yaşatma mücadelesi.",
      ),
      zh(
        '本片描绘库孙达语最后的使用者之一吉亚尼·迈亚·森-库孙达。库孙达语是尼泊尔一种几乎灭绝的孤立语言。影片也讲述了让她的语言与记忆延续下去的努力。',
      ),
    ],
    year: 2019,
    runtimeMinutes: 21,
    director: 'Subhashish Panigrahi',
    genres: ['documentary'],
    licenseId: 'CC-BY-SA-4.0',
    ageRating: '0',
    attribution: `Gyani Maiya (2019) — Subhashish Panigrahi / O Foundation — CC BY-SA 4.0. ${RE_ENCODED}`,
    rights: {
      sourceUrl: 'https://archive.org/details/gyani-maiya_dvd',
      licensor: 'Subhashish Panigrahi / O Foundation',
      notes:
        "CC BY-SA 4.0: the director's own Internet Archive upload gyani-maiya_dvd (licenseurl by-sa/4.0); the separate item gyani-maiya states no license and is not used. https://theofdn.org/film/gyani-maiya/ states CC BY-SA 4.0. End credits clear every external audio and text asset under CC0 1.0, CC BY 3.0 or CC BY-SA 3.0/4.0 (including the Global Voices article by Sanjib Chaudhary, CC BY 3.0); no NC/ND or commercial music. Approved by Legal (2026-12-28). Audio in Kusunda and Nepali; spokenAudioLanguages kgg, ne. audioLanguage omitted: Kusunda (kgg) has no ISO 639-2 code, which the MP4 language tag requires. File: the Internet Archive H.264 852x480 derivative of the DVD version (GyaniMaiya.mp4), letterboxed 2.35:1 picture, with burned-in English subtitles through most of the film; the artwork frames at 910s and the preview from 320s carry none. No separate subtitle file is published. Artwork: zero-text frames of the film (at 910s backdrop, 910s poster), no AI imagery; National Geographic Society, O Foundation and OpenSpeaks logos excluded.",
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://archive.org/download/gyani-maiya_dvd/GyaniMaiya.mp4',
      mime: 'video/mp4',
    },
    backdrop: { at: 910 },
    poster: { at: 910, centerX: 0.5 },
    trailer: { at: 320, seconds: 15 },
    spokenAudioLanguages: ['kgg', 'ne'],
  },
  {
    slug: 'raccoon-and-the-light',
    // Its title logo: the film's own title graphic, cut out by Mention to a transparent PNG (background removed, lettering unchanged).
    // Its title logo is a light ink (under 3:1 on the light page): a dark ground there.
    logoInk: 'light',
    titleLogos: titleLogo(
      'raccoon-and-the-light.png',
      'RACCOON AND THE LIGHT',
      'Raccoon and the Light',
      'adapted',
    ),
    kind: 'short',
    title: 'Raccoon and the Light',
    synopsis: [
      en(
        'A curious raccoon finds an abandoned flashlight in the woods and explores the dark forest with it, discovering the wonders hidden in the night.',
      ),
      es(
        'Un mapache curioso encuentra una linterna abandonada en el bosque y explora con ella la espesura a oscuras, descubriendo las maravillas que esconde la noche.',
      ),
      ar(
        'يعثر راكون فضولي على مصباح يدوي مهجور في الغابة، فيستكشف به الغابة المظلمة ويكتشف العجائب التي يخفيها الليل.',
      ),
      bn(
        'এক কৌতূহলী র‍্যাকুন বনের মধ্যে একটি পরিত্যক্ত টর্চ খুঁজে পায় এবং সেটি নিয়ে অন্ধকার অরণ্য ঘুরে দেখে, রাতের লুকিয়ে থাকা বিস্ময়গুলো আবিষ্কার করে।',
      ),
      ca(
        'Un ós rentador curiós troba una llanterna abandonada al bosc i hi explora la forest a les fosques, descobrint les meravelles que amaga la nit.',
      ),
      de(
        'Ein neugieriger Waschbär findet im Wald eine zurückgelassene Taschenlampe und erkundet damit den dunklen Forst, wobei er die Wunder entdeckt, die die Nacht verbirgt.',
      ),
      fr(
        'Un raton laveur curieux trouve une lampe de poche abandonnée dans les bois et explore avec elle la forêt obscure, découvrant les merveilles que cache la nuit.',
      ),
      hi(
        'एक जिज्ञासु रैकून को जंगल में एक छूटी हुई टॉर्च मिलती है और वह उसके साथ अंधेरे वन की खोज करता है, रात में छिपे अजूबों को खोजते हुए।',
      ),
      id(
        'Seekor rakun yang penasaran menemukan senter yang tertinggal di hutan dan menjelajahi rimba yang gelap dengannya, menemukan keajaiban yang tersembunyi di malam hari.',
      ),
      it(
        'Un procione curioso trova una torcia abbandonata nel bosco e con essa esplora la foresta buia, scoprendo le meraviglie nascoste nella notte.',
      ),
      ja(
        '好奇心旺盛なアライグマが森に置き去りにされた懐中電灯を見つけ、それを手に暗い森を探検しながら、夜に隠された不思議を発見していく。',
      ),
      pt(
        'Um guaxinim curioso encontra uma lanterna abandonada no bosque e explora com ela a floresta escura, descobrindo as maravilhas escondidas na noite.',
      ),
      ru(
        'Любопытный енот находит в лесу брошенный фонарик и отправляется с ним исследовать тёмную чащу, открывая чудеса, скрытые в ночи.',
      ),
      tr(
        'Meraklı bir rakun, ormanda bırakılmış bir el feneri bulur ve onunla karanlık ormanı keşfederek gecenin sakladığı harikaları ortaya çıkarır.',
      ),
      zh(
        '一只好奇的浣熊在树林里发现了一支被丢弃的手电筒，便带着它探索漆黑的森林，发现隐藏在夜里的奇妙景象。',
      ),
    ],
    year: 2018,
    runtimeMinutes: 4,
    director: 'Hanna Kim',
    genres: ['animation', 'fantasy'],
    licenseId: 'CC-BY-3.0',
    ageRating: '0',
    attribution:
      '"Raccoon and the Light" by Hanna Kim, CC BY 3.0 (https://creativecommons.org/licenses/by/3.0/). Sound design by Florian Calmer; re-recording mix by Ben Huff. Source: https://www.youtube.com/watch?v=UNbeYOUOS9A. ' +
      RE_ENCODED,
    rights: {
      sourceUrl: 'https://www.youtube.com/watch?v=UNbeYOUOS9A',
      licensor: 'Hanna Kim',
      notes:
        'CC BY 3.0: the director\'s own YouTube upload (channel Hanna Kim, UCuddSUa844m1Qe5YAHNGuDQ), whose license field reads "Creative Commons Attribution license (reuse allowed)"; the same film is on her Vimeo https://vimeo.com/266613969 (2018). Approved by Legal (2026-12-29). Credits from the description: sound design by Florian Calmer, re-recording mix by Ben Huff. Gold medalist, 45th Student Academy Awards. Original audio only; no dubs or subtitles. No dialogue (music and sound design only; faster-whisper VAD found no speech); audio tagged eng remuxed to zxx. File: the 1080p H.264/AAC copy of the YouTube upload (1920x1080), stored in @mention\'s Oxy Files. Artwork: zero-text frames of the film (at 104s backdrop, 68s poster), no AI imagery. titleLogos omitted.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://cloud.oxy.so/01a2c133-5e59-747d-9a7c-efe0d690c0b7',
      mime: 'video/mp4',
      audioLanguage: 'zxx',
    },
    backdrop: { at: 104 },
    poster: { at: 68, centerX: 0.63 },
    trailer: { at: 60, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'after-school',
    kind: 'short',
    title: 'After School',
    synopsis: [
      en(
        "On her walk home from the bus stop, a girl meets a classmate who is lost. Loosely based on the director's own experience of walking home alone for the first time on the first day of school.",
      ),
      es(
        'Volviendo a casa desde la parada del autobús, una niña se encuentra con un compañero de clase que está perdido. Libremente basada en la propia experiencia de la directora al volver sola a casa por primera vez el primer día de colegio.',
      ),
      ar(
        'في طريق عودتها إلى المنزل من موقف الحافلة، تلتقي فتاة بزميل لها في الصف وقد ضل طريقه. مستوحى بشكل حر من تجربة المخرجة نفسها عندما عادت إلى المنزل وحدها لأول مرة في اليوم الأول من الدراسة.',
      ),
      bn(
        'বাসস্টপ থেকে বাড়ি ফেরার পথে একটি মেয়ের দেখা হয় পথ হারিয়ে ফেলা তার এক সহপাঠীর সঙ্গে। স্কুলের প্রথম দিনে প্রথমবার একা বাড়ি ফেরার পরিচালকের নিজের অভিজ্ঞতা থেকে অনুপ্রাণিত।',
      ),
      ca(
        "Tornant cap a casa des de la parada de l'autobús, una nena es troba un company de classe que s'ha perdut. Lliurement basada en l'experiència de la mateixa directora quan va tornar sola a casa per primera vegada el primer dia d'escola.",
      ),
      de(
        'Auf dem Heimweg von der Bushaltestelle trifft ein Mädchen einen Mitschüler, der sich verlaufen hat. Frei inspiriert von der eigenen Erfahrung der Regisseurin, die am ersten Schultag zum ersten Mal allein nach Hause ging.',
      ),
      fr(
        "En rentrant chez elle depuis l'arrêt de bus, une petite fille rencontre un camarade de classe qui s'est perdu. Librement inspiré de l'expérience de la réalisatrice, rentrée seule chez elle pour la première fois le jour de la rentrée.",
      ),
      hi(
        'बस स्टॉप से घर लौटते हुए एक लड़की की मुलाकात अपने एक सहपाठी से होती है जो रास्ता भटक गया है। स्कूल के पहले दिन पहली बार अकेले घर लौटने के निर्देशक के अपने अनुभव पर आधारित।',
      ),
      id(
        'Dalam perjalanan pulang dari halte bus, seorang anak perempuan bertemu teman sekelasnya yang tersesat. Terinspirasi secara bebas dari pengalaman sang sutradara saat pertama kali berjalan pulang sendirian pada hari pertama sekolah.',
      ),
      it(
        "Tornando a casa dalla fermata dell'autobus, una bambina incontra un compagno di classe che si è perso. Liberamente ispirato all'esperienza della stessa regista, tornata a casa da sola per la prima volta il primo giorno di scuola.",
      ),
      ja(
        'バス停から家に帰る途中、少女は迷子になったクラスメートに出会う。新学期の初日に初めて一人で歩いて帰った、監督自身の体験をもとにしている。',
      ),
      pt(
        'No caminho de casa desde a paragem do autocarro, uma menina encontra um colega de turma que está perdido. Livremente baseado na experiência da própria realizadora, que voltou sozinha para casa pela primeira vez no primeiro dia de aulas.',
      ),
      ru(
        'По дороге домой от автобусной остановки девочка встречает одноклассника, который потерялся. Фильм основан на собственном опыте режиссёра, впервые возвращавшейся домой одной в первый школьный день.',
      ),
      tr(
        'Otobüs durağından eve dönerken bir kız, yolunu kaybetmiş bir sınıf arkadaşıyla karşılaşır. Yönetmenin okulun ilk günü ilk kez tek başına eve yürüdüğü kendi deneyiminden esinlenilmiştir.',
      ),
      zh(
        '一个小女孩从公交站步行回家时，遇到了一位迷路的同班同学。故事大致取材于导演自己在开学第一天第一次独自走路回家的经历。',
      ),
    ],
    year: 2019,
    runtimeMinutes: 3,
    director: 'Hanna Kim',
    genres: ['animation', 'drama'],
    licenseId: 'CC-BY-3.0',
    ageRating: '0',
    attribution:
      '"After School" by Hanna Kim, CC BY 3.0 (https://creativecommons.org/licenses/by/3.0/). Sound design by Florian Calmer; re-recording mix by Ben Huff. Source: https://www.youtube.com/watch?v=VH3b4MS-6io. ' +
      RE_ENCODED,
    rights: {
      sourceUrl: 'https://www.youtube.com/watch?v=VH3b4MS-6io',
      licensor: 'Hanna Kim',
      notes:
        'CC BY 3.0: the director\'s own YouTube upload (channel Hanna Kim, UCuddSUa844m1Qe5YAHNGuDQ), whose license field reads "Creative Commons Attribution license (reuse allowed)"; the same film is on her Vimeo https://vimeo.com/334545833 (2019). Approved by Legal (2026-12-29). Credits from the description: sound design by Florian Calmer, re-recording mix by Ben Huff. Original audio only; no dubs or subtitles. No dialogue (music and sound design only; faster-whisper VAD found no speech); audio tagged eng remuxed to zxx. File: the 1080p H.264/AAC copy of the YouTube upload (1920x1080), stored in @mention\'s Oxy Files. Artwork: zero-text frames of the film (at 112s backdrop and poster), no AI imagery. titleLogos omitted.',
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://cloud.oxy.so/01a2c131-d207-7cc1-a495-9ebb8ba6fa4f',
      mime: 'video/mp4',
      audioLanguage: 'zxx',
    },
    backdrop: { at: 112 },
    poster: { at: 112, centerX: 0.5 },
    trailer: { at: 100, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'homesick',
    kind: 'short',
    title: 'Homesick',
    synopsis: [
      en("A girl revisits her ill grandfather. Hanna Kim's second-year film at CalArts (2017)."),
      es(
        'Una niña vuelve a visitar a su abuelo enfermo. Película de segundo año de Hanna Kim en CalArts (2017).',
      ),
      ar(
        'تعود فتاة لزيارة جدها المريض. فيلم السنة الثانية لهانا كيم في معهد كاليفورنيا للفنون (2017).',
      ),
      bn('একটি মেয়ে তার অসুস্থ দাদুকে আবার দেখতে যায়। ক্যালআর্টসে হানা কিমের দ্বিতীয় বর্ষের চলচ্চিত্র (২০১৭)।'),
      ca(
        'Una nena torna a visitar el seu avi malalt. Pel·lícula de segon any de Hanna Kim a CalArts (2017).',
      ),
      de(
        'Ein Mädchen besucht erneut ihren kranken Großvater. Hanna Kims Film aus dem zweiten Studienjahr am CalArts (2017).',
      ),
      fr(
        'Une petite fille retourne voir son grand-père malade. Film de deuxième année de Hanna Kim à CalArts (2017).',
      ),
      hi(
        'एक लड़की अपने बीमार दादाजी से फिर मिलने जाती है। कैलआर्ट्स में हन्ना किम की दूसरे वर्ष की फ़िल्म (2017)।',
      ),
      id(
        'Seorang anak perempuan kembali mengunjungi kakeknya yang sakit. Film tahun kedua Hanna Kim di CalArts (2017).',
      ),
      it(
        'Una bambina torna a trovare il nonno malato. Film del secondo anno di Hanna Kim al CalArts (2017).',
      ),
      ja('少女が病気の祖父を再び訪ねる。カルアーツにおけるハンナ・キムの2年次作品（2017年）。'),
      pt(
        'Uma menina volta a visitar o avô doente. Filme do segundo ano de Hanna Kim na CalArts (2017).',
      ),
      ru(
        'Девочка снова навещает своего больного дедушку. Фильм Ханны Ким второго года обучения в CalArts (2017).',
      ),
      tr(
        "Bir kız, hasta olan büyükbabasını yeniden ziyaret eder. Hanna Kim'in CalArts'taki ikinci yıl filmi (2017).",
      ),
      zh('一个小女孩再次去探望生病的祖父。这是Hanna Kim在加州艺术学院的二年级作品（2017年）。'),
    ],
    year: 2017,
    runtimeMinutes: 3,
    director: 'Hanna Kim',
    genres: ['animation', 'drama'],
    licenseId: 'CC-BY-3.0',
    ageRating: '0',
    attribution:
      '"Homesick" by Hanna Kim, CC BY 3.0 (https://creativecommons.org/licenses/by/3.0/). Score by Shirley Song; voices by Emilina Walker and Dale Baer. Source: https://www.youtube.com/watch?v=vvNud-zyVeo. ' +
      RE_ENCODED,
    rights: {
      sourceUrl: 'https://www.youtube.com/watch?v=vvNud-zyVeo',
      licensor: 'Hanna Kim',
      notes:
        "CC BY 3.0: the director's own YouTube upload (channel Hanna Kim, UCuddSUa844m1Qe5YAHNGuDQ), whose license field reads \"Creative Commons Attribution license (reuse allowed)\"; the same film is on her Vimeo https://vimeo.com/214431557 (2017). Approved by Legal (2026-12-29). Credits from the description: score by Shirley Song, voices by Emilina Walker and Dale Baer. Original audio only; no dubs or subtitles (YouTube offers only auto-generated English captions, which are not used). No intelligible words: faster-whisper VAD finds no speech (threshold 0.3 and 0.5), transcription is non-lexical, and YouTube's auto-captions hold only [Music] plus fragments (for, he); the credited voices are vocalizations. Dialogue-free; audio tagged eng remuxed to zxx. File: the 1080p H.264/AAC copy of the YouTube upload (1920x1080), stored in @mention's Oxy Files. Artwork: zero-text frames of the film (at 46s backdrop, 128s poster), no AI imagery. titleLogos omitted.",
    },
    allowedCountries: null,
    featuredRank: null,
    download: {
      url: 'https://cloud.oxy.so/01a2c132-c849-7a8e-a1a1-79005204d8cc',
      mime: 'video/mp4',
      audioLanguage: 'zxx',
    },
    backdrop: { at: 46 },
    poster: { at: 128, centerX: 0.5 },
    trailer: { at: 40, seconds: 15 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'la-educacion-prohibida',
    // Its title logo: the producers' own, a transparent PNG as they published it, unmodified. A white lettering with a dark
    // shadow and hatching (under 3:1 on the light page): a dark ground there.
    logoInk: 'light',
    // Its own line on the page, beside the credit line Legal approved (which stays as it is).
    titleLogos: titleLogo(
      'la-educacion-prohibida.png',
      'La Educación Prohibida',
      'La Educación Prohibida',
      'official',
      { credit: 'La Educación Prohibida, German Doin', license: CC_BY_NC_SA_3_0 },
    ),
    kind: 'movie',
    title: 'La Educación Prohibida',
    synopsis: [
      en(
        'An Argentine documentary that questions the logic of modern schooling and the way education is understood. Across eight Ibero-American countries, it gathers alternative educational experiences and the voices of educators, families, students and specialists. In Spanish.',
      ),
      es(
        'Documental argentino que cuestiona las lógicas de la escolarización moderna y la forma de entender la educación. A lo largo de ocho países iberoamericanos, reúne experiencias educativas alternativas y las voces de educadores, familias, estudiantes y especialistas.',
      ),
      ar(
        'فيلم وثائقي أرجنتيني يتساءل عن منطق التعليم المدرسي الحديث وعن الطريقة التي يُفهَم بها التعليم. وفي ثماني دول من أمريكا الإيبيرية، يجمع تجارب تعليمية بديلة وأصوات المعلمين والأسر والطلاب والمتخصصين. بالإسبانية.',
      ),
      bn(
        'একটি আর্জেন্টিনীয় প্রামাণ্যচিত্র, যা আধুনিক স্কুলশিক্ষার যুক্তি এবং শিক্ষাকে বোঝার ধরন নিয়ে প্রশ্ন তোলে। আইবেরো-আমেরিকার আটটি দেশ জুড়ে এটি বিকল্প শিক্ষার অভিজ্ঞতা এবং শিক্ষক, পরিবার, শিক্ষার্থী ও বিশেষজ্ঞদের কণ্ঠ একত্র করে। স্পেনীয় ভাষায়।',
      ),
      ca(
        "Documental argentí que qüestiona les lògiques de l'escolarització moderna i la manera d'entendre l'educació. A través de vuit països iberoamericans, reuneix experiències educatives alternatives i les veus d'educadors, famílies, estudiants i especialistes. En castellà.",
      ),
      de(
        'Ein argentinischer Dokumentarfilm, der die Logik der modernen Schulbildung und das Verständnis von Bildung hinterfragt. In acht iberoamerikanischen Ländern versammelt er alternative Bildungserfahrungen und die Stimmen von Lehrkräften, Familien, Lernenden und Fachleuten. Auf Spanisch.',
      ),
      fr(
        "Un documentaire argentin qui interroge la logique de la scolarisation moderne et la manière de concevoir l'éducation. À travers huit pays ibéro-américains, il rassemble des expériences éducatives alternatives et la parole d'éducateurs, de familles, d'élèves et de spécialistes. En espagnol.",
      ),
      hi(
        'एक अर्जेंटीनी वृत्तचित्र जो आधुनिक स्कूली शिक्षा के तर्क और शिक्षा को समझने के तरीके पर सवाल उठाता है। आठ इबेरो-अमेरिकी देशों में यह वैकल्पिक शैक्षिक अनुभवों और शिक्षकों, परिवारों, विद्यार्थियों तथा विशेषज्ञों की आवाज़ों को एक साथ लाता है। स्पेनिश भाषा में।',
      ),
      id(
        'Dokumenter Argentina yang mempertanyakan logika persekolahan modern dan cara pendidikan dipahami. Di delapan negara Ibero-Amerika, film ini menghimpun pengalaman pendidikan alternatif beserta suara para pendidik, keluarga, pelajar, dan pakar. Dalam bahasa Spanyol.',
      ),
      it(
        "Un documentario argentino che mette in discussione le logiche della scolarizzazione moderna e il modo di intendere l'educazione. In otto paesi iberoamericani, raccoglie esperienze educative alternative e le voci di educatori, famiglie, studenti e specialisti. In spagnolo.",
      ),
      ja(
        '近代的な学校教育の論理と、教育のとらえ方そのものを問い直すアルゼンチンのドキュメンタリー。イベロアメリカの8か国で、オルタナティブな教育の実践と、教育者、家族、生徒、専門家たちの声を集める。スペイン語。',
      ),
      pt(
        'Documentário argentino que questiona as lógicas da escolarização moderna e a forma de entender a educação. Em oito países ibero-americanos, reúne experiências educativas alternativas e as vozes de educadores, famílias, estudantes e especialistas. Em espanhol.',
      ),
      ru(
        'Аргентинский документальный фильм, который ставит под сомнение логику современной школы и само понимание образования. В восьми ибероамериканских странах он собирает альтернативные образовательные практики и голоса педагогов, семей, учащихся и специалистов. На испанском языке.',
      ),
      tr(
        'Modern okullaşmanın mantığını ve eğitimin nasıl anlaşıldığını sorgulayan bir Arjantin belgeseli. Sekiz İbero-Amerikan ülkesinde alternatif eğitim deneyimlerini; eğitimcilerin, ailelerin, öğrencilerin ve uzmanların seslerini bir araya getiriyor. İspanyolca.',
      ),
      zh(
        '一部阿根廷纪录片,对现代学校教育的逻辑以及人们理解教育的方式提出质疑。影片走访八个伊比利亚美洲国家,汇集了各种另类教育实践,以及教育工作者、家庭、学生和专家的声音。西班牙语。',
      ),
    ],
    year: 2012,
    runtimeMinutes: 145,
    director: 'German Doin',
    genres: ['documentary'],
    licenseId: 'CC-BY-NC-SA-3.0',
    nonMonetizedLock: true,
    attribution: 'La Educación Prohibida, German Doin, CC BY-NC-SA 3.0',
    rights: {
      sourceUrl: 'https://educacionprohibida.com/?p=legales',
      licensor: 'La Educación Prohibida',
      notes:
        "CC BY-NC-SA 3.0 Unported: https://educacionprohibida.com/?p=legales states that the film, its versions and its promotional audiovisual pieces (trailers and others) are licensed so; the commercialization rights are reserved by the producers. Published by Oxy only as Legal approved it: no ads, no paywall, and excluded from Boost and from any campaign for the film (non_monetized_lock; a catalog post is never boostable). Credit as Legal asked: \"La Educación Prohibida, German Doin, CC BY-NC-SA 3.0\", linking the licence and the legal page. Credits: https://educacionprohibida.com/?p=creditos. Research and script German Doin and Verónica Guzzo, integral realization German Doin; production Asociación Civil Redes de Pares and Reevo; international co-production Maria Farinha Producciones; original music and sound design Juan Mac Lean and Javier Ruiz; the songs used are stated there to be published under Creative Commons licenses. Spoken in Spanish and Portuguese. File: 1920x1080 H.264 (29.97 fps) with its AAC stereo audio, 8718.6 s: the producers' own official upload of the full film on their YouTube channel, https://www.youtube.com/watch?v=-1Y9OqSJKCc (\"La Educación Prohibida - Película Completa HD Oficial\", channel La Educación Prohibida, UCUhfd3iG0x1Wy9-EoY6CSWQ; archive.org mirrors it as la-educacion-prohibida_202403). It replaces the official 480p MP4 (854x480, 8718.7 s, https://www.educacionprohibida.educatecnia.com/completa/la_educacion_prohibida-completa-480p.mp4), the mirror their download page names, because their 1080p downloads (educatecnia, iccbroadcast, reevo mirrors and the torrent) answered 404, 502, an expired certificate and a redirect loop on 2026-12-31; the legal page above licenses the film and its versions. Taken on 2026-12-31 with yt-dlp (YouTube formats 137 and 140; no cookies, no bot check bypassed), the picture copied as it is (no re-encode, no upscale, no filter) and muxed with the audio tracks below by ffmpeg with the seed's own arguments (streamingEncodeArgs); the result is stored in @mention's Oxy Files under the name the seed expects (stagedFeatureName) and published nowhere else. Its sound matches the 480p file's to 0.03 s through the film (cross-correlation at nine points from 120 s to 8650 s), so the 13 subtitle tracks, made for that version, need no retiming. Audio tracks: Spanish, the film's own sound, tagged spa (the YouTube file tags it und); and Portuguese (pt-BR), the producers' official Portuguese-audio version https://www.youtube.com/watch?v=OTerSwwxR9Y (\"A Educação Proibida - Filme completo em HD (áudio Português)\", same channel), only its AAC audio: a manual official dub (kind dub, official; not an automatic dub). That upload carries 19.52 s of extra material before the film, so its audio is trimmed by that much (offsetSec -19.52; cross-correlation against the Spanish sound gives 19.520 s at 900, 8400 and 8650 s, no drift) and ends with the picture; Mention changes nothing else in it. Subtitles: the 13 official SRT tracks of the full version from https://educacionprohibida.com/?p=descargas (es, en, pt-BR, ca, fr, it, de, hy, sr in Latin script, hu, ro, he, bg), es and pt-BR decoded from Windows-1252 and bg from Windows-1251, converted to WebVTT; no machine translation. Any dub or subtitle track Mention packages keeps this license. Oxy's ladder for it is 360p, 720p and 1080p. Artwork: frames of the film with no text (backdrop at 842 s, poster at 8042 s, preview from 830 s); title logo: the producers' own transparent logo (\"la educación PROHIBIDA\"), as they published it and unmodified, shown under the film's license (CC BY-NC-SA 3.0) and covered by the same credit line on its page; no AI imagery.",
    },
    allowedCountries: null,
    featuredRank: null,
    // The source of record: YouTube refuses the seed's address, so an operator stores the file made from it
    // under the name the seed expects (`stagedFeatureName`), which the run finds and swaps in (rights notes).
    download: {
      url: 'https://www.youtube.com/watch?v=-1Y9OqSJKCc',
      mime: 'video/mp4',
    },
    audioTracks: [
      { language: 'es', label: 'Español', kind: 'original' },
      {
        language: 'pt-BR',
        label: 'Português (Brasil)',
        kind: 'dub',
        url: 'https://www.youtube.com/watch?v=OTerSwwxR9Y',
        // Its upload starts with 19.52 s of material the film does not have.
        offsetSec: -19.52,
        official: true,
        credit: 'La Educación Prohibida',
        creditUrl: 'https://www.youtube.com/watch?v=OTerSwwxR9Y',
        license: CC_BY_NC_SA_3_0,
      },
    ],
    backdrop: { at: 842 },
    poster: { at: 8042, centerX: 0.72 },
    trailer: { at: 830, seconds: 15 },
    subtitles: educacionProhibidaCaptions(
      'es:es_ES:windows-1252 en:en_EN pt-BR:pt_BR:windows-1252 ca:ca_CA fr:fr_FR it:it_IT de:de_DE hy:hy_HY sr-Latn:sr_SR hu:hu_HU ro:ro_RO he:he_HE bg:bg_BG:windows-1251',
    ),
    spokenAudioLanguages: ['es', 'pt'],
  },
  {
    slug: 'dracula-1931',
    kind: 'movie',
    title: 'Dracula',
    synopsis: [
      en(
        "Count Dracula, an ancient vampire, leaves Transylvania for London, where he sets out to prey on the city's young women and draws Mina, the daughter of Dr. Seward, under his spell. Only Professor Van Helsing, a Dutch scholar, recognizes the danger and leads the fight against him. Tod Browning's 1931 adaptation of Bram Stoker's novel is a landmark of early sound horror.",
      ),
      es(
        'El conde Drácula, un vampiro milenario, deja Transilvania rumbo a Londres, donde empieza a acechar a las jóvenes de la ciudad y atrae a Mina, la hija del doctor Seward, bajo su influjo. Solo el profesor Van Helsing, un erudito holandés, reconoce el peligro y encabeza la lucha contra él. La adaptación de 1931 de la novela de Bram Stoker, dirigida por Tod Browning, es un hito del terror del cine sonoro temprano.',
      ),
      ar(
        'يغادر الكونت دراكولا، مصاص الدماء العريق، ترانسيلفانيا متوجهًا إلى لندن، حيث يبدأ في اصطياد الشابات، ويوقع مينا، ابنة الدكتور سيوارد، تحت تأثيره. لا يدرك الخطر سوى البروفيسور فان هيلسينغ، العالِم الهولندي، فيتزعّم المواجهة ضده. اقتباس عام 1931 لرواية برام ستوكر من إخراج تود براوننغ، وهو علامة فارقة في أفلام الرعب في بدايات السينما الناطقة.',
      ),
      bn(
        'প্রাচীন ভ্যাম্পায়ার কাউন্ট ড্রাকুলা ট্রান্সিলভানিয়া ছেড়ে লন্ডনে আসে এবং সেখানে শহরের তরুণীদের শিকার করতে শুরু করে; ডা. সিওয়ার্ডের মেয়ে মিনাকে সে নিজের মোহের জালে জড়িয়ে ফেলে। একমাত্র ডাচ পণ্ডিত প্রফেসর ভ্যান হেলসিং বিপদটি চিনতে পারেন এবং তার বিরুদ্ধে লড়াইয়ের নেতৃত্ব দেন। ব্রাম স্টোকারের উপন্যাসের ১৯৩১ সালের এই চলচ্চিত্র রূপ, পরিচালনা টড ব্রাউনিং, সবাক যুগের শুরুর ভৌতিক চলচ্চিত্রের এক মাইলফলক।',
      ),
      ca(
        "El comte Dràcula, un vampir mil·lenari, deixa Transsilvània i viatja a Londres, on comença a assetjar les joves de la ciutat i atrau Mina, la filla del doctor Seward, sota la seva influència. Només el professor Van Helsing, un savi neerlandès, reconeix el perill i encapçala la lluita contra ell. L'adaptació de 1931 de la novel·la de Bram Stoker, dirigida per Tod Browning, és una fita del cinema de terror dels primers anys del sonor.",
      ),
      de(
        'Graf Dracula, ein uralter Vampir, verlässt Transsilvanien und reist nach London, wo er den jungen Frauen der Stadt nachstellt und Mina, die Tochter von Dr. Seward, in seinen Bann zieht. Nur der niederländische Gelehrte Professor Van Helsing erkennt die Gefahr und führt den Kampf gegen ihn an. Tod Brownings Verfilmung von Bram Stokers Roman aus dem Jahr 1931 ist ein Meilenstein des frühen Horrorfilms der Tonfilmzeit.',
      ),
      fr(
        "Le comte Dracula, un très ancien vampire, quitte la Transylvanie pour Londres, où il s'en prend aux jeunes femmes de la ville et place Mina, la fille du docteur Seward, sous son emprise. Seul le professeur Van Helsing, un savant néerlandais, reconnaît le danger et mène le combat contre lui. Cette adaptation de 1931 du roman de Bram Stoker, réalisée par Tod Browning, est un jalon du cinéma d'horreur des débuts du parlant.",
      ),
      hi(
        'प्राचीन पिशाच काउंट ड्रैकुला ट्रांसिल्वेनिया छोड़कर लंदन पहुँचता है, जहाँ वह शहर की युवतियों को अपना शिकार बनाने लगता है और डॉ. सिवर्ड की बेटी मीना को अपने वश में कर लेता है। केवल डच विद्वान प्रोफ़ेसर वैन हेल्सिंग ख़तरे को पहचानते हैं और उसके ख़िलाफ़ लड़ाई की अगुवाई करते हैं। ब्रैम स्टोकर के उपन्यास पर टॉड ब्राउनिंग का 1931 का यह रूपांतरण सवाक सिनेमा के शुरुआती दौर की डरावनी फ़िल्मों का एक मील का पत्थर है।',
      ),
      id(
        'Count Dracula, vampir purba, meninggalkan Transilvania menuju London, tempat ia mulai memangsa para perempuan muda kota itu dan menjerat Mina, putri Dr. Seward, dalam pengaruhnya. Hanya Profesor Van Helsing, seorang cendekiawan Belanda, yang menyadari bahayanya dan memimpin perlawanan terhadapnya. Adaptasi tahun 1931 dari novel Bram Stoker karya Tod Browning ini menjadi tonggak film horor pada masa awal film bersuara.',
      ),
      it(
        "Il conte Dracula, un antichissimo vampiro, lascia la Transilvania per Londra, dove si accanisce sulle giovani donne della città e sottomette al proprio influsso Mina, la figlia del dottor Seward. Solo il professor Van Helsing, studioso olandese, riconosce il pericolo e guida la lotta contro di lui. L'adattamento del 1931 del romanzo di Bram Stoker, diretto da Tod Browning, è una pietra miliare dell'horror dei primi anni del sonoro.",
      ),
      ja(
        '太古の吸血鬼ドラキュラ伯爵はトランシルヴァニアを離れてロンドンへ渡り、街の若い女性たちを獲物にし始め、セワード医師の娘ミナを魔力の虜にする。危険に気づいたのは、オランダの学者ヴァン・ヘルシング教授ただ一人。彼が伯爵との戦いの先頭に立つ。ブラム・ストーカーの小説をトッド・ブラウニングが映画化した1931年作で、トーキー初期のホラー映画の金字塔。',
      ),
      pt(
        'O conde Drácula, um vampiro milenar, deixa a Transilvânia rumo a Londres, onde passa a perseguir as jovens da cidade e coloca Mina, filha do doutor Seward, sob o seu domínio. Só o professor Van Helsing, um estudioso holandês, reconhece o perigo e lidera a luta contra ele. A adaptação de 1931 do romance de Bram Stoker, dirigida por Tod Browning, é um marco do cinema de terror do início do sonoro.',
      ),
      ru(
        'Граф Дракула, древний вампир, покидает Трансильванию и отправляется в Лондон, где начинает охотиться на молодых женщин города и подчиняет своей власти Мину, дочь доктора Сьюворда. Опасность распознаёт лишь профессор Ван Хельсинг, голландский учёный, и он возглавляет борьбу с графом. Экранизация романа Брэма Стокера, снятая Тодом Браунингом в 1931 году, — веха хоррора раннего звукового кино.',
      ),
      tr(
        "Kadim bir vampir olan Kont Drakula, Transilvanya'dan Londra'ya gelir; şehrin genç kadınlarını avlamaya başlar ve Dr. Seward'ın kızı Mina'yı etkisi altına alır. Tehlikeyi yalnızca Hollandalı bilgin Profesör Van Helsing fark eder ve ona karşı mücadeleye öncülük eder. Tod Browning'in Bram Stoker'ın romanından uyarladığı 1931 yapımı film, sesli sinemanın ilk yıllarındaki korku filmlerinin dönüm noktalarından biridir.",
      ),
      zh(
        '古老的吸血鬼德古拉伯爵离开特兰西瓦尼亚前往伦敦，开始猎捕城中的年轻女子，并将西沃德医生的女儿米娜置于自己的魔力之下。只有荷兰学者范·赫尔辛教授意识到危险，并带领众人与他对抗。这部1931年由托德·布朗宁改编自布拉姆·斯托克小说的影片，是有声电影早期恐怖片的里程碑。',
      ),
    ],
    year: 1931,
    runtimeMinutes: 74,
    director: 'Tod Browning',
    genres: ['horror', 'drama'],
    licenseId: 'PDM',
    nonMonetizedLock: true,
    attribution: 'Dracula (1931), directed by Tod Browning. Public domain in the United States.',
    rights: {
      sourceUrl: 'https://archive.org/details/dra-cula.-eng.-mp-4.',
      licensor: 'Public domain (United States)',
      notes:
        'US public domain as of 1 January 2027 (registered 2 Feb 1931, LP1947; renewed 30 Dec 1958, R227698; 95-year term expired 31 Dec 2026). Original 1931 English-language Lugosi cut with original 1931 soundtrack (no 1998 Philip Glass score, no Spanish version, no modern logos). US-only geoblock enforced.',
    },
    allowedCountries: ['US'],
    featuredRank: null,
    download: {
      url: 'https://archive.org/download/dra-cula.-eng.-mp-4./DR%C3%81CULA.%20ENG.%20MP4..mp4',
      mime: 'video/mp4',
    },
    backdrop: { at: 560 },
    poster: { at: 960 },
    trailer: { at: 555, seconds: 10 },
    spokenAudioLanguages: ['en'],
  },
  {
    slug: 'frankenstein-1931',
    kind: 'movie',
    title: 'Frankenstein',
    synopsis: [
      en(
        "Henry Frankenstein, a young scientist obsessed with the secret of life, assembles a creature from parts of the dead and brings it to life in a remote laboratory. The creature, frightened and unable to understand the world around it, escapes, and fear spreads through the countryside. James Whale's 1931 adaptation of Mary Shelley's novel is a landmark of early sound horror and science fiction.",
      ),
      es(
        'Henry Frankenstein, un joven científico obsesionado con el secreto de la vida, ensambla una criatura con partes de cadáveres y le da vida en un laboratorio apartado. La criatura, asustada y sin poder comprender el mundo que la rodea, escapa, y el miedo se extiende por la comarca. La adaptación de 1931 de la novela de Mary Shelley, dirigida por James Whale, es un hito del terror y la ciencia ficción del cine sonoro temprano.',
      ),
      ar(
        'يهوس هنري فرانكنشتاين، العالِم الشاب، بسرّ الحياة، فيجمع مخلوقًا من أعضاء الموتى ويبعث فيه الحياة في مختبر معزول. يفرّ المخلوق، الخائف والعاجز عن فهم العالم من حوله، ويسري الذعر في أرجاء الريف. اقتباس عام 1931 لرواية ماري شيلي من إخراج جيمس ويل، وهو علامة فارقة في أفلام الرعب والخيال العلمي في بدايات السينما الناطقة.',
      ),
      bn(
        'জীবনের রহস্য নিয়ে আচ্ছন্ন তরুণ বিজ্ঞানী হেনরি ফ্র্যাঙ্কেনস্টাইন মৃতদেহের বিভিন্ন অংশ জুড়ে একটি প্রাণী তৈরি করেন এবং এক নির্জন গবেষণাগারে তাতে প্রাণ সঞ্চার করেন। ভীত ও চারপাশের জগৎ বুঝতে অক্ষম প্রাণীটি পালিয়ে যায়, আর গোটা অঞ্চলে আতঙ্ক ছড়িয়ে পড়ে। মেরি শেলির উপন্যাসের ১৯৩১ সালের এই চলচ্চিত্র রূপ, পরিচালনা জেমস হোয়েল, সবাক যুগের শুরুর ভৌতিক ও বিজ্ঞান কল্পকাহিনি চলচ্চিত্রের এক মাইলফলক।',
      ),
      ca(
        "Henry Frankenstein, un jove científic obsessionat amb el secret de la vida, munta una criatura amb parts de cadàvers i li dona vida en un laboratori apartat. La criatura, espantada i incapaç d'entendre el món que l'envolta, s'escapa, i la por s'escampa pel país. L'adaptació de 1931 de la novel·la de Mary Shelley, dirigida per James Whale, és una fita del cinema de terror i de ciència-ficció dels primers anys del sonor.",
      ),
      de(
        'Henry Frankenstein, ein junger Wissenschaftler, der vom Geheimnis des Lebens besessen ist, setzt aus Teilen von Toten ein Wesen zusammen und erweckt es in einem abgelegenen Labor zum Leben. Das verängstigte Wesen, das die Welt um sich herum nicht versteht, entkommt, und Furcht breitet sich auf dem Land aus. James Whales Verfilmung von Mary Shelleys Roman aus dem Jahr 1931 ist ein Meilenstein des frühen Horror- und Science-Fiction-Kinos der Tonfilmzeit.',
      ),
      fr(
        "Henry Frankenstein, un jeune savant obsédé par le secret de la vie, assemble une créature à partir de morceaux de cadavres et lui donne vie dans un laboratoire isolé. La créature, effrayée et incapable de comprendre le monde qui l'entoure, s'échappe, et la peur gagne la campagne. Cette adaptation de 1931 du roman de Mary Shelley, réalisée par James Whale, est un jalon du cinéma d'horreur et de science-fiction des débuts du parlant.",
      ),
      hi(
        'जीवन के रहस्य के जुनून में डूबा युवा वैज्ञानिक हेनरी फ्रैंकेंस्टीन मृत शरीरों के अंगों से एक प्राणी तैयार करता है और एक सुनसान प्रयोगशाला में उसमें जान फूँक देता है। डरा हुआ और अपने आसपास की दुनिया को न समझ पाने वाला वह प्राणी भाग निकलता है, और पूरे इलाक़े में दहशत फैल जाती है। मेरी शेली के उपन्यास पर जेम्स व्हेल का 1931 का यह रूपांतरण सवाक सिनेमा के शुरुआती दौर की डरावनी और विज्ञान-कथा फ़िल्मों का एक मील का पत्थर है।',
      ),
      id(
        'Henry Frankenstein, ilmuwan muda yang terobsesi pada rahasia kehidupan, merakit makhluk dari bagian-bagian tubuh orang mati dan menghidupkannya di sebuah laboratorium terpencil. Makhluk yang ketakutan dan tak mampu memahami dunia di sekitarnya itu melarikan diri, dan ketakutan menyebar ke seluruh pedesaan. Adaptasi tahun 1931 dari novel Mary Shelley karya James Whale ini menjadi tonggak film horor dan fiksi ilmiah pada masa awal film bersuara.',
      ),
      it(
        "Henry Frankenstein, un giovane scienziato ossessionato dal segreto della vita, assembla una creatura con parti di cadaveri e le dà vita in un laboratorio isolato. La creatura, spaventata e incapace di comprendere il mondo che la circonda, fugge, e la paura si diffonde per la campagna. L'adattamento del 1931 del romanzo di Mary Shelley, diretto da James Whale, è una pietra miliare dell'horror e della fantascienza dei primi anni del sonoro.",
      ),
      ja(
        '生命の秘密に取りつかれた若き科学者ヘンリー・フランケンシュタインは、死体の一部をつなぎ合わせて一体の生き物を作り、人里離れた研究室で命を吹き込む。おびえ、周囲の世界を理解できないその生き物は逃げ出し、恐怖が村々に広がっていく。メアリー・シェリーの小説をジェームズ・ホエールが映画化した1931年作で、トーキー初期のホラー・SF映画の金字塔。',
      ),
      pt(
        'Henry Frankenstein, um jovem cientista obcecado pelo segredo da vida, monta uma criatura com partes de mortos e a traz à vida num laboratório isolado. A criatura, assustada e incapaz de compreender o mundo à sua volta, foge, e o medo se espalha pelo campo. A adaptação de 1931 do romance de Mary Shelley, dirigida por James Whale, é um marco do cinema de terror e de ficção científica do início do sonoro.',
      ),
      ru(
        'Генри Франкенштейн, молодой учёный, одержимый тайной жизни, собирает существо из частей мёртвых тел и оживляет его в уединённой лаборатории. Напуганное и не понимающее окружающего мира создание убегает, и страх охватывает округу. Экранизация романа Мэри Шелли, снятая Джеймсом Уэйлом в 1931 году, — веха хоррора и научной фантастики раннего звукового кино.',
      ),
      tr(
        "Yaşamın sırrına takıntılı genç bilim insanı Henry Frankenstein, ölülerin parçalarından bir yaratık oluşturur ve onu ıssız bir laboratuvarda hayata döndürür. Korkmuş ve çevresindeki dünyayı anlayamayan yaratık kaçar; korku tüm çevreye yayılır. James Whale'in Mary Shelley'nin romanından uyarladığı 1931 yapımı film, sesli sinemanın ilk yıllarındaki korku ve bilim kurgu filmlerinin dönüm noktalarından biridir.",
      ),
      zh(
        '年轻科学家亨利·弗兰肯斯坦痴迷于生命的奥秘，他用死者的躯体部分拼成一个生命体，并在偏僻的实验室里赋予它生命。受到惊吓又无法理解周围世界的它逃走了，恐惧蔓延到整个乡间。这部1931年由詹姆斯·惠尔改编自玛丽·雪莱小说的影片，是有声电影早期恐怖与科幻片的里程碑。',
      ),
    ],
    year: 1931,
    runtimeMinutes: 70,
    director: 'James Whale',
    genres: ['horror', 'science-fiction'],
    licenseId: 'PDM',
    nonMonetizedLock: true,
    attribution:
      'Frankenstein (1931), directed by James Whale. Public domain in the United States.',
    rights: {
      sourceUrl: 'https://archive.org/details/frankenstein-1931-english',
      licensor: 'Public domain (United States)',
      notes:
        'US public domain as of 1 January 2027 (registered 16 Nov 1931, LP2631; renewed 12 Oct 1959, R243591; 95-year term expired 31 Dec 2026). Original 1931 cut and audio; no modern logos, no FRANKENSTEIN trademark graphic, no Karloff likeness in artwork or promotion. US-only geoblock enforced.',
    },
    allowedCountries: ['US'],
    featuredRank: null,
    download: {
      url: 'https://archive.org/download/frankenstein-1931-english/Frankenstein%20%281931%29%20English.m4v',
      mime: 'video/mp4',
    },
    backdrop: { at: 480 },
    poster: { at: 1320 },
    trailer: { at: 1315, seconds: 10 },
    spokenAudioLanguages: ['en'],
  },
  {
    slug: 'city-lights-1931',
    // Its title logo: the film's own title card, cut out by Mention to a transparent PNG (background removed, lettering unchanged).
    // Shown only where the film is (US): its file is limited to the film's countries like every other file of it.
    titleLogos: titleLogo('city-lights-1931.png', 'CITY LIGHTS', 'City Lights', 'adapted'),
    kind: 'movie',
    title: 'City Lights',
    synopsis: [
      en(
        'A penniless Tramp falls for a blind flower girl who mistakes him for a wealthy man. When he saves an eccentric millionaire who is generous only while drunk, the Tramp sets out to raise the money for an operation that could restore her sight. Written and directed by Charlie Chaplin, it is a silent comedy with synchronized music and intertitles.',
      ),
      es(
        'Un vagabundo sin un céntimo se enamora de una florista ciega que lo toma por un hombre rico. Tras salvar a un millonario excéntrico que solo es generoso cuando está borracho, el vagabundo se propone reunir el dinero para una operación que podría devolverle la vista a la joven. Escrita y dirigida por Charlie Chaplin, es una comedia muda con música sincronizada e intertítulos.',
      ),
      ar(
        'يقع متشرد مفلس في حب بائعة زهور كفيفة تظنه رجلًا ثريًا. وبعد أن ينقذ مليونيرًا غريب الأطوار لا يكون كريمًا إلا حين يسكر، يسعى المتشرد إلى جمع المال لعملية قد تعيد إليها بصرها. فيلم كوميدي صامت بموسيقى متزامنة وعناوين مكتوبة، كتبه وأخرجه تشارلي تشابلن.',
      ),
      bn(
        'কপর্দকহীন এক ভবঘুরে একটি অন্ধ ফুলওয়ালি মেয়ের প্রেমে পড়ে, যে তাকে ধনী মানুষ ভাবে। নেশাগ্রস্ত অবস্থায় কেবল দরাজ হাতে দান করা এক খামখেয়ালি কোটিপতিকে বাঁচানোর পর ভবঘুরেটি মেয়েটির দৃষ্টি ফিরিয়ে দিতে পারে এমন একটি অস্ত্রোপচারের টাকা জোগাড়ে নামে। চার্লি চ্যাপলিনের লেখা ও পরিচালনায় সমন্বিত সংগীত ও আন্তঃশিরোনামসহ একটি নির্বাক কমেডি।',
      ),
      ca(
        "Un rodamón sense cèntims s'enamora d'una florista cega que el pren per un home ric. Després de salvar un milionari excèntric que només és generós quan va begut, el rodamón es proposa reunir els diners per a una operació que podria tornar la vista a la noia. Escrita i dirigida per Charlie Chaplin, és una comèdia muda amb música sincronitzada i intertítols.",
      ),
      de(
        'Ein mittelloser Landstreicher verliebt sich in ein blindes Blumenmädchen, das ihn für einen reichen Mann hält. Nachdem er einen exzentrischen Millionär gerettet hat, der nur betrunken großzügig ist, will der Landstreicher das Geld für eine Operation auftreiben, die ihr das Augenlicht zurückgeben könnte. Geschrieben und inszeniert von Charlie Chaplin: eine Stummfilmkomödie mit synchronisierter Musik und Zwischentiteln.',
      ),
      fr(
        "Un vagabond sans le sou tombe amoureux d'une jeune fleuriste aveugle qui le prend pour un homme riche. Après avoir sauvé un millionnaire excentrique qui n'est généreux que lorsqu'il est ivre, le vagabond cherche à réunir l'argent d'une opération qui pourrait rendre la vue à la jeune fille. Écrit et réalisé par Charlie Chaplin, c'est une comédie muette avec musique synchronisée et intertitres.",
      ),
      hi(
        'एक फक्कड़ आवारा एक नेत्रहीन फूलवाली लड़की से प्रेम कर बैठता है, जो उसे कोई अमीर आदमी समझती है। नशे में ही दरियादिल होने वाले एक सनकी करोड़पति की जान बचाने के बाद वह आवारा उस लड़की की आँखों की रोशनी लौटा सकने वाले ऑपरेशन के लिए पैसे जुटाने निकल पड़ता है। चार्ली चैपलिन की लिखी और निर्देशित, समकालिक संगीत और संवाद-पट्टिकाओं (इंटरटाइटल) वाली एक मूक हास्य फ़िल्म।',
      ),
      id(
        'Seorang gelandangan tanpa uang jatuh cinta pada gadis penjual bunga yang buta dan mengira ia orang kaya. Setelah menyelamatkan seorang jutawan eksentrik yang hanya murah hati saat mabuk, si gelandangan berusaha mengumpulkan uang untuk operasi yang mungkin mengembalikan penglihatan sang gadis. Ditulis dan disutradarai Charlie Chaplin, komedi bisu ini dilengkapi musik tersinkronisasi dan kartu teks.',
      ),
      it(
        "Un vagabondo senza un soldo si innamora di una fioraia cieca che lo scambia per un uomo ricco. Dopo aver salvato un milionario eccentrico, generoso solo quando è ubriaco, il vagabondo si mette a raccogliere il denaro per un'operazione che potrebbe restituirle la vista. Scritta e diretta da Charlie Chaplin, è una commedia muta con musica sincronizzata e didascalie.",
      ),
      ja(
        '一文なしの浮浪者が、彼を金持ちと思い込む盲目の花売り娘に恋をする。酔ったときだけ気前がよくなる風変わりな大富豪を救った浮浪者は、彼女の視力を取り戻せるかもしれない手術の費用を工面しようと奔走する。チャールズ・チャップリンが脚本・監督を務めた、同期した音楽と字幕を備えたサイレント喜劇。',
      ),
      pt(
        'Um vagabundo sem um tostão se apaixona por uma florista cega que o toma por um homem rico. Depois de salvar um milionário excêntrico, generoso apenas quando está bêbado, o vagabundo se empenha em juntar o dinheiro para uma operação que poderia devolver a visão à moça. Escrita e dirigida por Charlie Chaplin, é uma comédia muda com música sincronizada e intertítulos.',
      ),
      ru(
        'Нищий бродяга влюбляется в слепую цветочницу, которая принимает его за богача. Спасши чудаковатого миллионера, щедрого лишь в подпитии, бродяга берётся собрать деньги на операцию, которая может вернуть девушке зрение. Написанная и поставленная Чарли Чаплином немая комедия с синхронизированной музыкой и надписями-интертитрами.',
      ),
      tr(
        "Beş parasız bir serseri, onu zengin bir adam sanan kör bir çiçekçi kıza âşık olur. Yalnızca sarhoşken cömert davranan eksantrik bir milyonerin hayatını kurtaran serseri, kızın görme yetisini geri getirebilecek bir ameliyat için para toplamaya girişir. Charlie Chaplin'in yazıp yönettiği film, senkronize müzikli ve ara yazılı bir sessiz komedidir.",
      ),
      zh(
        '一个身无分文的流浪汉爱上了一位盲眼卖花女，而她误以为他是富人。他救下一位只有醉酒时才慷慨的古怪百万富翁后，便开始为一场或许能让姑娘重见光明的手术筹钱。查理·卓别林编剧并执导，这是一部配有同步音乐和字幕卡的无声喜剧。',
      ),
    ],
    year: 1931,
    runtimeMinutes: 83,
    director: 'Charlie Chaplin',
    genres: ['comedy', 'drama'],
    licenseId: 'PDM',
    nonMonetizedLock: true,
    attribution:
      'City Lights (1931), written and directed by Charlie Chaplin. Public domain in the United States.',
    rights: {
      sourceUrl: 'https://archive.org/details/charlie-chaplin-city-lights-1931',
      licensor: 'Public domain (United States)',
      notes:
        'US public domain as of 1 January 2027 (registered 1 Feb 1931; 95-year term expired 31 Dec 2026). Original 1931 synchronized mono soundtrack and English intertitles (verified mono, not Carl Davis stereo re-recording; no MK2/Criterion/Roy Export logos or extras). US-only geoblock enforced.',
    },
    allowedCountries: ['US'],
    featuredRank: null,
    download: {
      url: 'https://archive.org/download/charlie-chaplin-city-lights-1931/Charlie%20Chaplin-City%20Lights%20%281931%29.mp4',
      mime: 'video/mp4',
    },
    backdrop: { at: 1800 },
    poster: { at: 4850 },
    trailer: { at: 1795, seconds: 10 },
    spokenAudioLanguages: ['zxx'],
  },
  {
    slug: 'the-public-enemy-1931',
    kind: 'movie',
    title: 'The Public Enemy',
    synopsis: [
      en(
        "Tom Powers and his friend Matt Doyle grow up in a working-class Chicago neighborhood, moving from petty theft to bootlegging during Prohibition. As Tom's money and violence grow, so does the cost to his family, above all his older brother Mike, who came home from the war. William A. Wellman's 1931 gangster drama is a landmark of pre-Code Hollywood.",
      ),
      es(
        'Tom Powers y su amigo Matt Doyle crecen en un barrio obrero de Chicago y pasan de los pequeños hurtos al contrabando de alcohol durante la Ley Seca. A medida que crecen el dinero y la violencia de Tom, también aumenta el precio que paga su familia, sobre todo su hermano mayor Mike, que volvió de la guerra. El drama de gánsteres de 1931 dirigido por William A. Wellman es un hito del Hollywood anterior al Código Hays.',
      ),
      ar(
        'ينشأ توم باورز وصديقه مات دويل في حيّ عمالي في شيكاغو، وينتقلان من السرقات الصغيرة إلى تهريب الكحول في عهد الحظر. ومع تزايد مال توم وعنفه، يزداد الثمن الذي تدفعه عائلته، وأولهم أخوه الأكبر مايك العائد من الحرب. دراما عصابات أخرجها ويليام أ. ويلمان عام 1931، وهي علامة فارقة في هوليوود ما قبل قانون الإنتاج.',
      ),
      bn(
        'টম পাওয়ার্স ও তার বন্ধু ম্যাট ডয়েল শিকাগোর এক শ্রমজীবী পাড়ায় বড় হয় এবং ছিঁচকে চুরি থেকে নিষেধাজ্ঞার যুগে মদ চোরাচালানে জড়িয়ে পড়ে। টমের টাকা ও সহিংসতা যত বাড়ে, তার পরিবারকে তত বেশি মূল্য দিতে হয়, বিশেষ করে যুদ্ধ থেকে ফেরা তার বড় ভাই মাইককে। উইলিয়াম এ. ওয়েলম্যানের পরিচালনায় ১৯৩১ সালের এই গ্যাংস্টার নাটক প্রি-কোড যুগের হলিউডের এক মাইলফলক।',
      ),
      ca(
        "Tom Powers i el seu amic Matt Doyle creixen en un barri obrer de Chicago i passen dels petits robatoris al contraban d'alcohol durant la Llei Seca. A mesura que creixen els diners i la violència de Tom, també augmenta el preu que paga la seva família, sobretot el seu germà gran Mike, que ha tornat de la guerra. El drama de gàngsters de 1931 dirigit per William A. Wellman és una fita de l'Hollywood anterior al Codi Hays.",
      ),
      de(
        'Tom Powers und sein Freund Matt Doyle wachsen in einem Arbeiterviertel von Chicago auf und steigen vom Kleindiebstahl zum Alkoholschmuggel der Prohibitionszeit auf. Mit Toms Geld und Gewalt wächst auch der Preis, den seine Familie zahlt, vor allem sein älterer Bruder Mike, der aus dem Krieg heimgekehrt ist. William A. Wellmans Gangsterdrama von 1931 ist ein Meilenstein des Hollywoods vor dem Hays Code.',
      ),
      fr(
        "Tom Powers et son ami Matt Doyle grandissent dans un quartier ouvrier de Chicago et passent du petit vol à la contrebande d'alcool au temps de la Prohibition. À mesure que l'argent et la violence de Tom augmentent, le prix que paie sa famille s'alourdit, surtout pour son frère aîné Mike, revenu de la guerre. Ce drame de gangsters de 1931, réalisé par William A. Wellman, est un jalon du Hollywood d'avant le code Hays.",
      ),
      hi(
        'टॉम पावर्स और उसका दोस्त मैट डॉयल शिकागो के एक मेहनतकश मोहल्ले में बड़े होते हैं और छोटी-मोटी चोरियों से शराबबंदी के दौर में शराब की तस्करी तक पहुँच जाते हैं। जैसे-जैसे टॉम का पैसा और उसकी हिंसा बढ़ती है, उसके परिवार को चुकाई जाने वाली क़ीमत भी बढ़ती है, ख़ासकर युद्ध से लौटे उसके बड़े भाई माइक को। विलियम ए. वेलमैन का 1931 का यह गैंगस्टर ड्रामा हेज़ कोड से पहले के हॉलीवुड का एक मील का पत्थर है।',
      ),
      id(
        'Tom Powers dan sahabatnya, Matt Doyle, tumbuh di permukiman kelas pekerja di Chicago dan beralih dari pencurian kecil-kecilan ke penyelundupan minuman keras pada masa Larangan. Seiring bertambahnya uang dan kekerasan Tom, bertambah pula harga yang harus dibayar keluarganya, terutama kakak laki-lakinya, Mike, yang pulang dari perang. Drama gangster tahun 1931 karya William A. Wellman ini menjadi tonggak Hollywood sebelum Kode Hays.',
      ),
      it(
        "Tom Powers e il suo amico Matt Doyle crescono in un quartiere operaio di Chicago e passano dai piccoli furti al contrabbando di alcol durante il Proibizionismo. Man mano che crescono il denaro e la violenza di Tom, cresce anche il prezzo che paga la sua famiglia, soprattutto il fratello maggiore Mike, tornato dalla guerra. Il dramma di gangster del 1931 diretto da William A. Wellman è una pietra miliare dell'Hollywood precedente al Codice Hays.",
      ),
      ja(
        'トム・パワーズと友人のマット・ドイルは、シカゴの労働者街で育ち、こそ泥から禁酒法時代の密造酒の密売へと手を染めていく。トムの金と暴力が膨らむほど、家族が払う代償も大きくなり、とりわけ戦地から戻った兄マイクに重くのしかかる。ウィリアム・A・ウェルマン監督による1931年のギャング映画で、ヘイズ・コード以前のハリウッドを代表する一本。',
      ),
      pt(
        'Tom Powers e seu amigo Matt Doyle crescem num bairro operário de Chicago e passam dos pequenos furtos ao contrabando de bebidas durante a Lei Seca. À medida que o dinheiro e a violência de Tom aumentam, cresce também o preço pago por sua família, sobretudo pelo irmão mais velho, Mike, que voltou da guerra. O drama de gângsteres de 1931 dirigido por William A. Wellman é um marco da Hollywood anterior ao Código Hays.',
      ),
      ru(
        'Том Пауэрс и его друг Мэтт Дойл растут в рабочем квартале Чикаго и от мелких краж переходят к контрабанде спиртного времён «сухого закона». Чем больше становятся деньги и жестокость Тома, тем дороже платит его семья, прежде всего старший брат Майк, вернувшийся с войны. Гангстерская драма Уильяма А. Уэллмана 1931 года — веха голливудского кино до введения кодекса Хейса.',
      ),
      tr(
        "Tom Powers ve arkadaşı Matt Doyle, Chicago'nun bir işçi mahallesinde büyür ve küçük hırsızlıklardan alkol yasağı döneminin kaçak içki işine geçer. Tom'un parası ve şiddeti arttıkça ailesinin ödediği bedel de artar; bu bedeli en çok savaştan dönen ağabeyi Mike öder. William A. Wellman'ın 1931 yapımı gangster draması, Hays Yasası öncesi Hollywood'un dönüm noktalarından biridir.",
      ),
      zh(
        '汤姆·鲍尔斯和朋友马特·道尔在芝加哥的工人街区长大，从小偷小摸发展到禁酒令时期的私酒买卖。随着汤姆的金钱和暴力不断膨胀，他的家人付出的代价也越来越大，尤其是从战场归来的哥哥迈克。这部由威廉·A·韦尔曼执导的1931年黑帮剧情片，是海斯法典之前好莱坞的里程碑。',
      ),
    ],
    year: 1931,
    runtimeMinutes: 84,
    director: 'William A. Wellman',
    genres: ['drama'],
    licenseId: 'PDM',
    nonMonetizedLock: true,
    attribution:
      'The Public Enemy (1931), directed by William A. Wellman. Public domain in the United States.',
    rights: {
      sourceUrl:
        'https://archive.org/details/the-public-enemy-1931-james-cagney-joan-blondell-jean-harlow-dir.-william-a.-wellman-720p',
      licensor: 'Public domain (United States)',
      notes:
        'US public domain as of 1 January 2027 (registered 4 May 1931; 95-year term expired 31 Dec 2026). Original 1931 pre-Code cut and Vitaphone soundtrack; excludes the 1954 re-release prologue and modern logos. US-only geoblock enforced.',
    },
    allowedCountries: ['US'],
    featuredRank: null,
    download: {
      url: 'https://archive.org/download/the-public-enemy-1931-james-cagney-joan-blondell-jean-harlow-dir.-william-a.-wellman-720p/The%20Public%20Enemy%20%281931%29%20%5BJames%20Cagney%2C%20Joan%20Blondell%2C%20Jean%20Harlow%3B%20Dir.%20William%20A.%20Wellman%3B%20720p%5D.mp4',
      mime: 'video/mp4',
    },
    backdrop: { at: 1100 },
    poster: { at: 3100 },
    trailer: { at: 1095, seconds: 10 },
    spokenAudioLanguages: ['en'],
  },
  {
    slug: 'monkey-business-1931',
    // Its title logo: the film's own title card, cut out by Mention to a transparent PNG (background removed, lettering unchanged).
    // Its ink is pale (under 3:1 on the light page): a dark ground there. Shown only where the film is (US): its file is limited
    // to the film's countries like every other file of it.
    logoInk: 'light',
    titleLogos: titleLogo(
      'monkey-business-1931.png',
      'MONKEY BUSINESS',
      'Monkey Business',
      'adapted',
    ),
    kind: 'movie',
    title: 'Monkey Business',
    synopsis: [
      en(
        "Four wisecracking stowaways sneak aboard an ocean liner bound for America, hiding in barrels of kippered herring. Chased from one end of the ship to the other, they dodge the crew, talk their way into the first-class lounge and get tangled up with two rival gangsters and their wives. Norman Z. McLeod's 1931 comedy is a showcase of fast, anarchic slapstick.",
      ),
      es(
        'Cuatro polizones deslenguados se cuelan en un transatlántico rumbo a América escondidos en barriles de arenques. Perseguidos de un extremo a otro del barco, esquivan a la tripulación, se las ingenian para entrar en el salón de primera clase y acaban enredados con dos gánsteres rivales y sus esposas. La comedia de 1931 dirigida por Norman Z. McLeod es un festival de gags rápidos y anárquicos.',
      ),
      ar(
        'يتسلل أربعة متسللين ساخرين إلى سفينة ركاب متجهة إلى أمريكا مختبئين في براميل من سمك الرنجة المدخّن. وبعد مطاردة من طرف السفينة إلى طرفها الآخر، يراوغون الطاقم ويتحايلون للوصول إلى صالون الدرجة الأولى ويتورطون مع زعيمَي عصابتين متنافستين وزوجتيهما. كوميديا عام 1931 من إخراج نورمان ز. ماكليود، عرضٌ للهزل السريع الفوضوي.',
      ),
      bn(
        'চারজন ঠাট্টাবাজ লুকিয়ে যাত্রী আমেরিকাগামী এক সমুদ্রযানে চড়ে বসে, লুকিয়ে থাকে ধোঁয়া-দেওয়া হেরিং মাছের পিপের ভেতর। জাহাজের এ মাথা থেকে ও মাথা তাড়া খেয়ে তারা নাবিকদের ফাঁকি দেয়, কথার জোরে প্রথম শ্রেণির লাউঞ্জে ঢুকে পড়ে এবং দুই প্রতিদ্বন্দ্বী গ্যাংস্টার ও তাদের স্ত্রীদের সঙ্গে জড়িয়ে যায়। নরম্যান জেড. ম্যাকলিওডের ১৯৩১ সালের এই কমেডি দ্রুত, নৈরাজ্যিক হাস্যরসের এক প্রদর্শনী।',
      ),
      ca(
        "Quatre polissons burlaners s'introdueixen d'amagat en un transatlàntic que va cap a Amèrica, amagats en barrils d'areng. Perseguits d'un extrem a l'altre del vaixell, esquiven la tripulació, aconsegueixen entrar al saló de primera classe i s'embolliquen amb dos gàngsters rivals i les seves dones. La comèdia de 1931 dirigida per Norman Z. McLeod és una mostra de gags ràpids i anàrquics.",
      ),
      de(
        'Vier schlagfertige blinde Passagiere schleichen sich, versteckt in Fässern mit Räucherheringen, an Bord eines Ozeandampfers nach Amerika. Quer über das Schiff gejagt, entwischen sie der Besatzung, schwatzen sich in den Salon der ersten Klasse und verstricken sich mit zwei rivalisierenden Gangstern und deren Frauen. Norman Z. McLeods Komödie von 1931 ist ein Schaufenster für schnellen, anarchischen Klamauk.',
      ),
      fr(
        "Quatre passagers clandestins à la langue bien pendue montent à bord d'un paquebot à destination de l'Amérique, cachés dans des tonneaux de harengs fumés. Pourchassés d'un bout à l'autre du navire, ils échappent à l'équipage, s'invitent dans le salon de première classe et se retrouvent mêlés à deux gangsters rivaux et à leurs épouses. Cette comédie de 1931, réalisée par Norman Z. McLeod, est une vitrine du burlesque rapide et anarchique.",
      ),
      hi(
        'चार मसख़रे चोरी-छिपे सवार अमेरिका जा रहे एक समुद्री जहाज़ पर धुएँ में पकाई गई हेरिंग मछलियों के पीपों में छिपकर चढ़ जाते हैं। जहाज़ के एक सिरे से दूसरे सिरे तक खदेड़े जाने पर वे चालक दल को चकमा देते हैं, बातों के दम पर प्रथम श्रेणी के लाउंज में जा घुसते हैं और दो प्रतिद्वंद्वी गैंगस्टरों और उनकी पत्नियों के झमेले में फँस जाते हैं। नॉर्मन ज़ेड. मैकलियोड की 1931 की यह कॉमेडी तेज़, अराजक हँसी-मज़ाक का नमूना है।',
      ),
      id(
        'Empat penumpang gelap yang pandai bercanda menyelinap ke kapal laut tujuan Amerika dengan bersembunyi di dalam tong ikan haring asap. Dikejar dari ujung ke ujung kapal, mereka mengelabui awak kapal, menyusup ke ruang santai kelas satu dengan akal bulus, dan terseret urusan dua gangster yang bersaing beserta istri mereka. Komedi tahun 1931 karya Norman Z. McLeod ini menampilkan lawakan slapstick yang cepat dan kacau.',
      ),
      it(
        "Quattro clandestini dalla battuta pronta si imbarcano su un transatlantico diretto in America nascosti in barili di aringhe affumicate. Inseguiti da un capo all'altro della nave, sfuggono all'equipaggio, si intrufolano con la parlantina nel salone di prima classe e si ritrovano coinvolti con due gangster rivali e le loro mogli. La commedia del 1931 diretta da Norman Z. McLeod è una vetrina di slapstick veloce e anarchico.",
      ),
      ja(
        '口の減らない四人の密航者が、燻製ニシンの樽に隠れてアメリカ行きの大型客船に忍び込む。船内を端から端まで追い回されながら、乗組員の目をかわし、口八丁で一等ラウンジに入り込み、対立する二人のギャングとその妻たちを巡る騒動に首を突っ込むことになる。ノーマン・Z・マクロード監督による1931年のコメディで、スピード感あふれるアナーキーなドタバタ劇が見どころ。',
      ),
      pt(
        'Quatro clandestinos de língua afiada embarcam num transatlântico rumo à América escondidos em barris de arenque defumado. Perseguidos de uma ponta à outra do navio, escapam da tripulação, entram na sala de primeira classe na base da lábia e acabam envolvidos com dois gângsteres rivais e suas esposas. A comédia de 1931 dirigida por Norman Z. McLeod é uma vitrine de pastelão rápido e anárquico.',
      ),
      ru(
        'Четверо языкастых безбилетников пробираются на океанский лайнер, идущий в Америку, спрятавшись в бочках с копчёной сельдью. Их гоняют из конца в конец корабля, но они ускользают от команды, красноречием пробираются в салон первого класса и ввязываются в историю с двумя враждующими гангстерами и их жёнами. Комедия Нормана З. Маклеода 1931 года — образец стремительного, анархичного фарса.',
      ),
      tr(
        "Dilleri keskin dört kaçak yolcu, tütsülenmiş ringa balığı fıçılarına saklanarak Amerika'ya giden bir transatlantiğe gizlice biner. Geminin bir ucundan öbür ucuna kovalanırken mürettebattan kaçar, lafla birinci sınıf salona girer ve birbirine rakip iki gangster ile eşlerinin işine karışır. Norman Z. McLeod'un 1931 yapımı komedisi, hızlı ve başıboş bir slapstick gösterisidir.",
      ),
      zh(
        '四名油嘴滑舌的偷渡客躲在熏鲱鱼桶里，混上一艘开往美国的远洋客轮。他们在船上被从一头追到另一头，躲过船员，靠一张嘴混进头等舱休息室，还卷入了两个敌对黑帮分子及其妻子之间的纠葛。诺曼·Z·麦克劳德执导的这部1931年喜剧，是快节奏、天马行空的闹剧大展示。',
      ),
    ],
    year: 1931,
    runtimeMinutes: 77,
    director: 'Norman Z. McLeod',
    genres: ['comedy'],
    licenseId: 'PDM',
    nonMonetizedLock: true,
    attribution:
      'Monkey Business (1931), directed by Norman Z. McLeod. Public domain in the United States.',
    rights: {
      sourceUrl: 'https://archive.org/details/monkey-business_202309',
      licensor: 'Public domain (United States)',
      notes:
        'US public domain as of 1 January 2027 (registered 17 Sep 1931; 95-year term expired 31 Dec 2026). Original 1931 Marx Brothers film (not 1952) and soundtrack; trimStartSec=33 removes the modern Universal Studios globe logo (0-22s) and post-1934 PCA reissue certificate (24-32s), starting cleanly on the 1931 Paramount opening. No Marx Brothers likenesses in artwork. US-only geoblock enforced.',
    },
    allowedCountries: ['US'],
    featuredRank: null,
    download: {
      url: 'https://archive.org/download/monkey-business_202309/Monkey%20Business.mp4',
      mime: 'video/mp4',
      trimStartSec: 33,
    },
    backdrop: { at: 92 },
    poster: { at: 1167 },
    trailer: { at: 90, seconds: 10 },
    spokenAudioLanguages: ['en'],
  },
];
