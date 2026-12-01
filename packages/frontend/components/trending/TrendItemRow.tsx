import { memo } from 'react';
import { toElement } from '@oxy.so/bloom-language/core';

import {
  TrendItemRow as TrendItemRowView,
  TrendItemRowSkeleton as TrendItemRowSkeletonView,
} from '@/Sources/MentionTrends/TrendItemRow.bloom';

type TrendItemRowProps = Parameters<typeof TrendItemRowView>[0];
type TrendItemRowSkeletonProps = NonNullable<Parameters<typeof TrendItemRowSkeletonView>[0]>;

/**
 * One trend, shared by every surface that lists them (the right-rail widget, Explore › Trending, the
 * in-feed card): `Sources/MentionTrends/TrendItemRow.bloom`, the same row on the web and on Android,
 * drawn for this file's TS importers. `ordinal` is the 1-based position in the rendered list, never
 * `trend.rank`; `getMenuActions` omitted hides the ⋯ button.
 */
export const TrendItemRow = memo(function TrendItemRow(props: TrendItemRowProps) {
  return toElement(TrendItemRowView(props));
});

/** The loading placeholder in the row's shape. */
export function TrendItemRowSkeleton(props: TrendItemRowSkeletonProps) {
  return toElement(TrendItemRowSkeletonView(props));
}
