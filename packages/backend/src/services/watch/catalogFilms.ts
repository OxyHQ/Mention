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
  /** ISO 3166-1 alpha-2 codes; null: worldwide. */
  allowedCountries: string[] | null;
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
  download: { url: string; mime: string; master?: true; audioUrl?: string; audioLayout?: 'stereo' };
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
): FilmTitleLogoDefinition[] => [{ language: 'en', asset, title, alt, source, original: true }];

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

const en = (text: string): FilmLocalizedText => ({ language: 'en', text });
const es = (text: string): FilmLocalizedText => ({ language: 'es', text });

export const CATALOG_FILMS: readonly CatalogFilmDefinition[] = [
  {
    slug: 'pendatang',
    // Its title logo is a light ink (under 3:1 on the light page): a dark ground there.
    logoInk: 'light',
    kind: 'movie',
    title: 'Pendatang',
    synopsis: [
      {
        language: 'en',
        text: 'In a dystopian Malaysia where people of different races are forbidden to mix, a Chinese family is relocated to a house in a rural village — and finds that a young Malay girl is already hiding there.',
      },
      {
        language: 'es',
        text: 'En una Malasia distópica en la que está prohibido que personas de razas distintas se mezclen, una familia china es trasladada a una casa en un pueblo rural… y descubre que una niña malaya ya se esconde allí.',
      },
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
  },
  {
    slug: 'singularity',
    // Its title logo: Blender Studio's own (https://studio.blender.org/files/public/logo/85/77/8577466d4b7170f4cfe1a9933373e84c.webp, published on https://studio.blender.org/projects/singularity/), stored as published (its WebP re-encoded losslessly to PNG). A trademark, outside the film's license.
    logoInk: 'light',
    titleLogos: titleLogo('singularity.png', 'SINGULARITY', 'Singularity', 'official'),
    kind: 'short',
    title: 'Singularity',
    synopsis: [
      {
        language: 'en',
        text: "A painterly space adventure set in a universe before the beginning of our time. When an ominous cosmic event swallows a small space critter's home, he must find refuge among a group of others, watched over by a mysterious celestial being.",
      },
      {
        language: 'es',
        text: 'Una aventura espacial pictórica en un universo anterior al principio de nuestro tiempo. Cuando un siniestro suceso cósmico se traga el hogar de una pequeña criatura espacial, esta debe buscar refugio entre otras como ella, bajo la mirada de un misterioso ser celestial.',
      },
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
    poster: { at: 4272, centerX: 0.45 },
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
    poster: { at: 78, centerX: 0.55 },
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
        "Pepper goes to Komona island to take part in the Potion Contest. She has put a great deal of effort into preparing the best potion ever and is ready to meet the strongest rivals. What could go wrong? An animation of David Revoy's open-source webcomic, by Morevna Project.",
      ),
      es(
        'Pepper viaja a la isla de Komona para participar en el Concurso de Pociones. Se ha esforzado muchísimo en preparar la mejor poción de todos los tiempos y está lista para enfrentarse a los rivales más fuertes. ¿Qué podría salir mal? Una animación del webcómic de código abierto de David Revoy, a cargo de Morevna Project.',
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
  },
];
