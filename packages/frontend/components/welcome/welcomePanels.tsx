import type { AppShellPanelDefinition } from '@oxy.so/bloom/app-shell';
import { feedColumns } from '@/components/shell/feedColumns';
import { DeckColumnContent } from '@/components/deck/DeckColumn';

// Ephemeral. A saved column cannot use a colon in its id.
export const WELCOME_PANEL = 'route:welcome';

/** The URL belongs to the detail. It keeps its identity as Home comes and goes.
 * Only Home needs a post inspector and a history separate from the URL. */
export function welcomePanels(
  page: AppShellPanelDefinition,
  wide: boolean,
  withEngagement: (panel: AppShellPanelDefinition) => AppShellPanelDefinition,
): AppShellPanelDefinition[] {
  const welcome: AppShellPanelDefinition = {
    id: WELCOME_PANEL,
    role: 'detail',
    width: wide ? feedColumns.width : page.width,
    minWidth: wide ? 240 : page.minWidth,
    errorBoundary: page.errorBoundary,
    content: page.content,
  };
  if (!wide) return [welcome];
  return [
    withEngagement({
      id: page.id,
      role: 'main',
      width: page.width,
      minWidth: page.minWidth,
      errorBoundary: page.errorBoundary,
      navigation: {
        initialEntries: [{ key: 'home', name: '/' }],
        render: () => <DeckColumnContent />,
      },
    }),
    welcome,
  ];
}
