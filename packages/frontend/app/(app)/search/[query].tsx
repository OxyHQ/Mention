import { useEffect } from 'react';
import { useRouter, useLocalSearchParams } from '@/lib/navigation/router';

// This route handles direct URLs like /search/cats
// It redirects to the main search page with the query pre-filled
export default function SearchWithQuery() {
  const router = useRouter();
  const params = useLocalSearchParams();
  const query = typeof params.query === 'string' ? params.query.trim() : '';
  const tab = typeof params.tab === 'string' ? params.tab : undefined;

  useEffect(() => {
    // Navigate to main search page with query param
    router.replace({
      pathname: '/search',
      params: { q: query, ...(tab ? { tab } : {}) },
    });
  }, [query, tab]);

  return null;
}
