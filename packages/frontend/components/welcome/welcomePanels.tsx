import type { AppShellPanelDefinition } from '@oxy.so/bloom/app-shell';
import { DeckColumnContent } from '@/components/deck/DeckColumn';

// Saved Deck IDs cannot contain a colon. The temporary panel must never share one.
export const WELCOME_HOME = 'welcome:home';

/** Keep Expo's one Slot in its keyed panel. Moving it into a different React
 * parent on resize would discard the current step and keyboard focus. Only
 * Home has a local Bloom history, so finishing still replaces the page URL. */
export function welcomePanels(
  page: AppShellPanelDefinition,
  contextWidth: number | undefined,
  wide: boolean,
  withEngagement: (panel: AppShellPanelDefinition) => AppShellPanelDefinition,
): AppShellPanelDefinition[] {
  if (!wide) return [page];
  return [
    withEngagement({
      id: WELCOME_HOME,
      role: 'main',
      width: page.width,
      minWidth: 0,
      navigation: {
        initialEntries: [{ key: 'home', name: '/' }],
        render: () => <DeckColumnContent />,
      },
    }),
    // The shell already chose the wide layout. Its default context breakpoint
    // must never hide the page while the viewport crosses that boundary.
    { ...page, role: 'context', hideBelow: 0, width: contextWidth, minWidth: 320 },
  ];
}
