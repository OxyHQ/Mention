import type { CatalogFilmDetail, FilmCatalogResponse } from '@mention/shared-types/film';
import type { WatchHistoryPage, WatchPositionsResponse } from '@mention/shared-types/watch';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@oxy.so/services/ui/client';
import { useTranslation } from 'react-i18next';
import { useTrendsStore } from '@/stores/trendsStore';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { authenticatedClient, publicClient } from '@/utils/api';
import { normalizeApiError } from '@/utils/apiError';
import { rememberWatchFilms } from './watchFilmIds';

/** Catalog availability is viewer-specific. An expired session must never retry as a guest. */
async function readFilmData<T>(
  path: string,
  params: Record<string, string>,
  viewerId: string | undefined,
  signal: AbortSignal,
): Promise<T> {
  const response = viewerId
    ? await authenticatedClient.get<T>(path, { params, signal, retry: false })
    : await publicClient.get<T>(path, { params, signal });
  return response.data;
}

export function useWatchCatalog(enabled: boolean) {
  const { i18n } = useTranslation();
  const language = i18n.resolvedLanguage || i18n.language;
  const { user, isAuthResolved } = useAuth();
  const languages = useTrendsStore((state) => state.readerLanguages.join(',')) || language;
  return useQuery({
    queryKey: viewerQueryKeys.watchFilms(user?.id, language, languages),
    enabled: enabled && isAuthResolved,
    queryFn: ({ signal }) => readCatalog(language, languages, user?.id, signal),
    staleTime: 60000,
  });
}

export async function readCatalog(
  language: string,
  languages: string,
  viewerId: string | undefined,
  signal: AbortSignal,
) {
  const catalog = await readFilmData<FilmCatalogResponse>(
    '/watch/films',
    { lang: language, langs: languages },
    viewerId,
    signal,
  );
  // The request can resolve in the same turn that the route releases it.
  // An abandoned screen must not update the shell's navigation state.
  if (!signal.aborted) {
    rememberWatchFilms([
      ...(catalog.featured ? [catalog.featured.id] : []),
      ...catalog.rows.flatMap(({ films }) => films.map(({ id }) => id)),
      ...(catalog.sections ?? []).flatMap(({ films }) => films.map(({ id }) => id)),
    ]);
  }
  return catalog;
}

export async function readFilm(
  id: string,
  language: string,
  viewerId: string | undefined,
  signal: AbortSignal,
) {
  try {
    const film = await readFilmData<CatalogFilmDetail>(
      `/watch/films/${encodeURIComponent(id)}`,
      { lang: language },
      viewerId,
      signal,
    );
    if (!film.video?.hlsUrl) return { kind: 'missing' } as const;
    if (!signal.aborted) rememberWatchFilms([film.id]);
    return { kind: 'film', film } as const;
  } catch (error) {
    const { status } = normalizeApiError(error);
    if (status === 451) return { kind: 'blocked' } as const;
    if (status === 404) return { kind: 'missing' } as const;
    throw error;
  }
}

export async function readHistory(signal: AbortSignal, language: string, cursor?: string) {
  const response = await authenticatedClient.get<WatchHistoryPage>('/watch/history', {
    signal,
    retry: false,
    params: { lang: language, ...(cursor ? { cursor } : {}) },
  });
  const { items } = response.data;
  if (!signal.aborted) rememberWatchFilms(items.flatMap(({ film }) => (film ? [film.id] : [])));
  return response.data;
}

/** A catalog film doesn't carry the post's hydrated viewerState. */
export async function readWatchPosition(id: string, signal: AbortSignal) {
  const { data } = await authenticatedClient.get<WatchPositionsResponse>(
    '/watch/history/positions',
    {
      params: { postIds: id },
      signal,
      retry: false,
    },
  );
  return data.positions[id] ?? null;
}
