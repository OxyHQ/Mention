import { useTranslation } from 'react-i18next';
import { ChipRow } from '@oxy.so/bloom/chip';
import type { PostSearchFilters } from '@/utils/postSearchFilters';

import { Embed, Text, VStack, toElement } from '@oxy.so/bloom-language';
import { Chip as LChip } from '@oxy.so/bloom-language/containers';

const OPTIONS: ReadonlyArray<{ id: keyof PostSearchFilters; labelKey: string }> = [
  { id: 'media', labelKey: 'search.filters.media' },
  { id: 'pastWeek', labelKey: 'search.filters.pastWeek' },
  { id: 'popular', labelKey: 'search.filters.popular' },
];

/** Toggles that narrow the Posts results. */
export function PostSearchFilterChips({
  filters,
  onChange,
}: {
  filters: PostSearchFilters;
  onChange: (filters: PostSearchFilters) => void;
}) {
  const { t } = useTranslation();
  return toElement(VStack(Embed(<ChipRow contentInset={16} accessibilityLabel={t('search.filters.label')}>
    {OPTIONS.map(({ id, labelKey }) => (
      toElement(LChip(Text(t(labelKey))).style('subtle').selected(filters[id]).onPress(() => onChange({ ...filters, [id]: !filters[id] })), id)
    ))}
  </ChipRow>)).padding('vertical', 'sm'));
}
