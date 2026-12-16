/**
 * The films of Mention Watch's catalog, as the editor (Oxy) sets them: what each title page
 * states, its rights record, where its original file is, and the frames of the film its artwork
 * is cut from (`scripts/seedCatalogFilms.ts` writes them; docs/film-catalog.md).
 *
 * Artwork is only ever frames of the film itself or made by Mention: never a third party's
 * poster or logo. A title with no title logo of Mention's own is drawn as text.
 */

import type { FilmCatalogStatus, FilmKind, FilmLocalizedText } from '@mention/shared-types';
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
  ageRating?: '0' | '8' | '13' | '15' | '18';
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
   * with `audioUrl` when the master keeps its sound in a file of its own.
   */
  download: { url: string; mime: string; master?: true; audioUrl?: string };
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
      /** An SRT the publisher serves at its own address. */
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

/** Commons' TimedText tracks of a file, by their page codes (their tag is the code's BCP 47 form). */
const commonsTracks = (file: string, codes: string): FilmSubtitleDefinition[] =>
  codes.split(' ').map((code) => {
    const [language = code] = Intl.getCanonicalLocales(code);
    return commons(language, languageName(language), code, file);
  });

/** The files the Dominion team publishes (one per language); no license of their own is stated. */
const DOMINION_SUBTITLES = 'https://www.dominionmovement.com/subtitles';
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
      credit: 'Dominion volunteer translators',
      creditUrl: DOMINION_SUBTITLES,
      license: { name: 'Dominion team download', url: DOMINION_SUBTITLES },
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
        'License reviewed on the Wikimedia Commons file page: {{CC-BY-4.0}}, with the producer\'s confirmation by email ("Yes CCBY for Dominion is intentional – it belongs to the movement"). Mention stores Wikimedia\'s 1080p transcode. Subtitles en and es (Latin America; translation by Jacqueline Guzmán and Nicolás Fassi) from https://www.dominionmovement.com/subtitles, which states no separate license. 18+: graphic animal cruelty; the artwork and preview avoid it.',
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
];
