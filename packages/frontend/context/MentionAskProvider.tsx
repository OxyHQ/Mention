import type React from 'react';
import { useCallback, useMemo, useRef } from 'react';
import { usePathname } from '@/lib/navigation/router';
import { useTranslation } from 'react-i18next';
import { GemieAskProvider, type GemieAsk } from '@gemies/sdk/ask/lean';
import { insightsChartCards } from '@/components/insights/insightsChartCards';

/** Bridges Oxy's support action to the same Alia sheet used by the app. */
export function useMentionAskBridge() {
  const askRef = useRef<GemieAsk>(null);
  const openAlia = useCallback(() => askRef.current?.ask(), []);
  return { askRef, openAlia };
}

/**
 * Alia's one sheet for the whole app (`@gemies/sdk/ask/lean`). Anything below opens it with
 * `useAskGemie().ask(undefined, turn?)`; signed out, the SDK opens the Oxy sign-in instead. The
 * sheet loads with the first ask, so the chat stays out of the entry bundle (`bundle-budgets.json`
 * holds that). Alia is told which screen the person is on, as the route names it, and the
 * conversations the sheet starts are labelled Mention's (`app`), so its recents are Mention's.
 * Its chart cards are the insights chunk's (`insightsChartCards`), so the cards both draw with load
 * once and stay out of the startup chunks.
 *
 * Must sit inside `OxyProvider` (auth), the portal provider and the router, beside the inert
 * boundary rather than in it: the sheet portals into the outlet.
 */
export const MentionAskProvider: React.FC<{
  children: React.ReactNode;
  askRef?: React.Ref<GemieAsk>;
}> = ({ children, askRef }) => {
  const { t } = useTranslation();
  const pathname = usePathname() || '/';

  const welcomeSuggestions = useMemo(
    () => [
      { id: 'news', text: t('alia.suggestion.news') },
      { id: 'write', text: t('alia.suggestion.write') },
      { id: 'discover', text: t('alia.suggestion.discover') },
    ],
    [t],
  );

  return (
    <GemieAskProvider
      ref={askRef}
      app="mention"
      clientContext={`${t('alia.clientContext')} ${t('alia.onScreen', { path: pathname })}`}
      welcomeSuggestions={welcomeSuggestions}
      chartCards={insightsChartCards}
    >
      {children}
    </GemieAskProvider>
  );
};
