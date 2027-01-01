import type { CatalogFilm } from '@mention/shared-types/film';

export function title(id: string, patch: Partial<CatalogFilm> = {}): CatalogFilm {
  return {
    id,
    slug: id,
    title: id,
    year: 2026,
    synopsis: '',
    spokenAudioLanguages: ['en'],
    director: '',
    genres: ['animation'],
    runtimeMinutes: 62,
    url: `https://mention.example/watch/${id}`,
    kind: 'movie',
    backdrop: { url: `${id}.jpg`, width: 1920 },
    titleLogo: { url: `${id}.png` },
    permissions: {
      allowsAds: false,
      allowsPaywall: false,
      allowsPromotion: false,
      allowsDerivatives: true,
      requiresAttribution: true,
      requiresShareAlike: false,
    },
    ...patch,
  };
}
