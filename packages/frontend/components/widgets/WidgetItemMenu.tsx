import { toElement } from '@oxy.so/bloom-language/core';

import { WidgetItemMenu as WidgetItemMenuView } from '@/Sources/MentionTrends/WidgetItemMenu.bloom';

export type { WidgetItemMenuActions } from '@/Sources/MentionTrends/WidgetItemMenu.bloom';

type WidgetItemMenuProps = Parameters<typeof WidgetItemMenuView>[0];

/**
 * The ⋯ menu on the Trends and Live Rooms items, shared so the two are identical ("Not interested"
 * and "Share"): `Sources/MentionTrends/WidgetItemMenu.bloom`, drawn for this file's TS importers.
 */
export function WidgetItemMenu(props: WidgetItemMenuProps) {
  return toElement(WidgetItemMenuView(props));
}
