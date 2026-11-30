import { useCallback, useEffect, useState } from 'react';
import type { User } from '@oxy.so/core';
import { useAuth } from '@oxy.so/services/ui/client';

type SearchResult = {
  query: string;
  revision: number;
  viewerId: string | undefined;
  accounts: User[] | null;
};

export function useAccountPickerSearch(limit: number) {
  const { oxyServices, user } = useAuth();
  const viewerId = user?.id;
  const [{ search, revision }, setRequest] = useState({ search: '', revision: 0 });
  const [result, setResult] = useState<SearchResult>();
  const query = search.trim();

  useEffect(() => {
    if (!query) return;

    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const { data } = await oxyServices.users.search(query, { limit });
        if (!cancelled) setResult({ query, revision, viewerId, accounts: data });
      } catch {
        if (!cancelled) setResult({ query, revision, viewerId, accounts: null });
      }
    }, 300);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [limit, oxyServices, query, revision, viewerId]);

  const setSearch = useCallback((value: string) => {
    setRequest((current) => ({
      search: value,
      revision: value.trim() === current.search.trim() ? current.revision : current.revision + 1,
    }));
  }, []);
  const retry = useCallback(
    () => setRequest((current) => ({ ...current, revision: current.revision + 1 })),
    [],
  );
  const settled =
    result?.query === query && result.revision === revision && result.viewerId === viewerId
      ? result
      : undefined;

  return {
    search,
    setSearch,
    results: settled?.accounts ?? [],
    loading: Boolean(query && !settled),
    failed: settled?.accounts === null,
    retry,
  };
}
