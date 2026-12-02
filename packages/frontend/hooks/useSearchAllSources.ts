import { useCallback } from 'react';
import { useQueries, type UseQueryResult } from '@tanstack/react-query';
import { logger } from '@oxy.so/core/logger';

import { viewerQueryKeys, type ViewerId } from '@/lib/viewerQueryKeys';
import {
  isAbortError,
  mergeSearchResults,
  searchAllSources,
  searchService,
  type SearchResults,
} from '@/services/searchService';

export interface SearchAllSourcesOptions {
  viewerId: ViewerId;
  /** The committed (debounced, trimmed) query. */
  query: string;
  canUsePrivateApi: boolean;
  /** False off the "All" tab or with no query; nothing is fetched. */
  enabled: boolean;
  staleTime: number;
  gcTime: number;
}

export interface SearchAllSourcesState {
  /** All available sections for the committed search. */
  results: Required<SearchResults>;
  /** The first set of results is waiting for one or more sources. */
  loading: boolean;
  /** One or more sources are fetching. */
  fetching: boolean;
  /** Every source that ran failed, and there is nothing to show. */
  failed: boolean;
  retry: () => void;
}

/**
 * The "All" tab runs its sources in parallel and presents their first results
 * together so sections do not shift underneath the reader as requests finish.
 */
export function useSearchAllSources({
  viewerId,
  query,
  canUsePrivateApi,
  enabled,
  staleTime,
  gcTime,
}: SearchAllSourcesOptions): SearchAllSourcesState {
  const sources = searchAllSources(canUsePrivateApi);

  // Stable, so React Query can keep returning the SAME combined object while no
  // source changed — an inline `combine` would rebuild it (and every memo the
  // screen keys on `results`) on each render.
  const combine = useCallback(
    (queries: UseQueryResult<SearchResults>[]): SearchAllSourcesState => {
      const answered = queries.flatMap((q) => (q.data === undefined ? [] : [q.data]));
      const loading = enabled && queries.some((q) => q.isPending);
      const failed =
        enabled && queries.length > 0 && queries.every((q) => q.isError && q.data === undefined);
      return {
        results: mergeSearchResults(answered),
        loading,
        fetching: enabled && queries.some((q) => q.isFetching),
        failed,
        retry: () => queries.forEach((q) => void q.refetch()),
      };
    },
    [enabled],
  );

  return useQueries({
    queries: sources.map((source) => ({
      queryKey: viewerQueryKeys.searchAllSource(viewerId, source, query),
      queryFn: ({ signal }: { signal: AbortSignal }) =>
        searchService.searchAllSource(source, query, signal).catch((error: unknown) => {
          if (!isAbortError(error)) logger.warn('A search source failed', { source, error });
          throw error;
        }),
      enabled,
      staleTime,
      gcTime,
      // Fail to the section being absent (or, if every source fails, the
      // error state and its Retry) rather than stacking React Query retries on
      // the transport's own bounded timeout.
      retry: false,
    })),
    combine,
  });
}
