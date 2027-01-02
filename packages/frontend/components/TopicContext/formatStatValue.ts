import type { TopicContextStat } from '@mention/shared-types';
import { formatCompactNumber } from '@/utils/formatNumber';

/** A configured number is abbreviated like the profile's counts; a string is shown as written. */
export const formatStatValue = (value: TopicContextStat['value']): string =>
  typeof value === 'number' ? formatCompactNumber(value) : value;
