import { useEffect } from 'react';
import { useRouter, useLocalSearchParams } from '@/lib/navigation/router';
import { readVideoSearchFilters } from '@/components/search/videoSearchOptions';

// This route handles direct URLs like /search/cats
// It redirects to the main search page with the query pre-filled
export default function SearchWithQuery() {
  const router = useRouter();
  const params = useLocalSearchParams();
  const query = typeof params.query === 'string' ? params.query.trim() : '';
  const tab = typeof params.tab === 'string' ? params.tab : undefined;
  const { duration, uploadDate, orientation, sort } = params;

  useEffect(() => {
    // Navigate to main search page with query param
    router.replace({
      pathname: '/search',
      params: {
        q: query,
        ...(tab ? { tab } : {}),
        ...readVideoSearchFilters({ tab, duration, uploadDate, orientation, sort }),
      },
    });
  }, [query, tab, duration, uploadDate, orientation, sort]);

  return null;
}
