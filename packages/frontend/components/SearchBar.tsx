import { useRouter } from '@/lib/navigation/router';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { View } from 'react-native';
import { Search } from '@oxy.so/bloom/search';
import { useSurfaceFill } from '@oxy.so/bloom/styles';

/**
 * Right-rail search box — the same Bloom `Search` field the search screen uses, so
 * both entry points share one input chrome (pill radius, magnifier, clear button,
 * focus/hover states) instead of a look-alike pressable.
 *
 * Submitting hands the term to the search screen through `?q=`, which that screen
 * syncs into its own state — so the rail seeds a search from any route, and
 * submitting again while already on `/search` re-runs it.
 *
 * Keep the top and bottom breathing room inside the sticky surface. The panel
 * owns the scrollport, so widgets pass behind the whole row as it pins.
 */
export const SearchBar = () => {
  const router = useRouter();
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  // The sticky bar has to be opaque in the RAIL's colour, and the rail is not
  // the centre panel — it sits on the shell background. `bg-card` named the
  // panel's colour from outside the panel; this asks the surface it is
  // actually on.
  const surfaceFill = useSurfaceFill();

  // Same declarative `{pathname, params}` navigation the `/search/<query>` deep
  // link uses (`app/(app)/search/[query].tsx`) — expo-router owns the encoding.
  // A blank submit goes to the bare route rather than a trailing `?q=`.
  const handleSubmit = () => {
    const term = query.trim();
    router.push(term ? { pathname: '/search', params: { q: term } } : '/search');
  };

  return (
    <View
      className="w-full py-4 z-10 web:sticky web:top-0"
      style={{ backgroundColor: surfaceFill }}
    >
      <Search
        label={t('searchBar.placeholder')}
        value={query}
        onValueChange={setQuery}
        onClearText={() => setQuery('')}
        onSubmitEditing={handleSubmit}
      />
    </View>
  );
};
