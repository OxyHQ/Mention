import { useWindowWidthClass } from '@oxy.so/bloom/hooks';
import { WATCH_RAIL_FROM } from '@/components/watch/watchRoutes';

// The 350px beside the timeline includes the framed gutter. Plain widgets
// already had 14px of inset here, so the gutter counts towards it too.
const gutter = 8;
const context = 350;
export const feedColumns = {
  gutter,
  width: context - gutter,
  widgetInset: { paddingStart: 14 - gutter, paddingEnd: 14 },
  mediaWidth: context,
} as const;

const contextBreakpoints = [WATCH_RAIL_FROM];

export function useContextColumnAvailable() {
  return useWindowWidthClass(contextBreakpoints) > 0;
}
