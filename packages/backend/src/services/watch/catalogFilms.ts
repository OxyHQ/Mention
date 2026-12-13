/**
 * The films of Mention Watch's catalog, as the editor (Oxy) sets them: what each title page
 * states, its rights record, where its original file is, and the frames of the film its artwork
 * is cut from (`scripts/seedCatalogFilms.ts` writes them; docs/film-catalog.md).
 *
 * Artwork is only ever frames of the film itself or made by Mention: never a third party's
 * poster or logo. A title with no title logo of Mention's own is drawn as text.
 */

import type { FilmKind, FilmLocalizedText } from '@mention/shared-types';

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
  license: { name: string; url: string };
  /** The credit shown beside the player. */
  attribution: string;
  rights: { sourceUrl: string; licensor: string; license: string; notes: string };
  /** ISO 3166-1 alpha-2 codes; null: worldwide. */
  allowedCountries: string[] | null;
  /** The hero's order (lowest first); null: never the hero. */
  featuredRank: number | null;
  /** The file Mention downloads and stores in the official account's Oxy Files. */
  download: { url: string; mime: string };
  /** The 16:9 backdrop and the 2:3 poster, cut from these frames. */
  backdrop: FilmFrame;
  poster: FilmFrame;
  /** The muted preview played on hover or focus: `seconds` from `at`. */
  trailer: { at: number; seconds: number };
}

export const CATALOG_FILMS: readonly CatalogFilmDefinition[] = [
  {
    slug: 'pendatang',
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
    license: {
      name: 'CC BY 3.0',
      url: 'https://creativecommons.org/licenses/by/3.0/',
    },
    attribution:
      'Pendatang (2023) by Kuman Pictures, in association with Sunstrong Entertainment & Tapir Films. Directed by Ken Kin. Licensed under CC BY 3.0. Re-encoded for streaming, with frames and a preview cut by Mention.',
    rights: {
      sourceUrl: 'https://commons.wikimedia.org/wiki/File:PENDATANG_(2023)_full_movie.webm',
      licensor: 'Kuman Pictures',
      license: 'CC BY 3.0',
      notes:
        'Original file: https://upload.wikimedia.org/wikipedia/commons/6/62/PENDATANG_%282023%29_full_movie.webm (3840x2160 VP9, 5902 s). First published by Kuman Pictures on YouTube (https://www.youtube.com/watch?v=yI50AwTDpiU) under CC BY 3.0; license reviewed on Wikimedia Commons on 2026-04-20 (YouTubeReview). Commons credit: "Kuman Pictures". Mention stores Wikimedia\'s 1080p transcode of that file in @mention\'s Oxy Files.',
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
  },
  {
    slug: 'singularity',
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
    license: {
      name: 'CC BY 4.0',
      url: 'https://creativecommons.org/licenses/by/4.0/',
    },
    attribution:
      '(CC) Blender Foundation | studio.blender.org — Singularity (2026), directed by Andy Goralczyk. Licensed under CC BY 4.0. Re-encoded for streaming, with frames and a preview cut by Mention.',
    rights: {
      sourceUrl: 'https://studio.blender.org/projects/singularity/',
      licensor: 'Blender Foundation (Blender Studio)',
      license: 'CC BY 4.0',
      notes:
        "License and credit: https://studio.blender.org/projects/singularity/pages/licensing/ — attribution \"(CC) Blender Foundation | studio.blender.org\". Excluded from the license: all logos (the Blender logo, the Singularity logo, the Creative Commons logo, sponsor logos) and associated trademarks; Mention uses none of them, and its frames and preview avoid the film's title and credit cards. File: the Wikimedia Commons copy https://commons.wikimedia.org/wiki/File:SINGULARITY_-_Blender_Open_Movie-full_movie.webm (from Blender Studio's YouTube upload https://www.youtube.com/watch?v=l5OZu-IrXpw); Mention stores Wikimedia's 1080p transcode in @mention's Oxy Files.",
    },
    allowedCountries: null,
    featuredRank: 2,
    download: {
      url: 'https://upload.wikimedia.org/wikipedia/commons/transcoded/f/f2/SINGULARITY_-_Blender_Open_Movie-full_movie.webm/SINGULARITY_-_Blender_Open_Movie-full_movie.webm.1080p.vp9.webm',
      mime: 'video/webm',
    },
    backdrop: { at: 40 },
    poster: { at: 160, centerX: 0.4 },
    trailer: { at: 125, seconds: 15 },
  },
];
