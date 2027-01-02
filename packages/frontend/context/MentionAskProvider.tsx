import type React from 'react';
import { useCallback, useMemo, useRef } from 'react';
import { usePathname } from '@/lib/navigation/router';
import { useTranslation } from 'react-i18next';
import { GemieAskProvider, type GemieAsk } from '@gemies/sdk/ask/lean';
import { useAliaProposals } from './aliaProposals';
import { insightsChartCards } from '@/components/insights/insightsChartCards';

/** Bridges Oxy's support action to the same Alia sheet used by the app. */
export function useMentionAskBridge() {
  const askRef = useRef<GemieAsk>(null);
  const openAlia = useCallback(() => askRef.current?.ask(), []);
  return { askRef, openAlia };
}

/**
 * Keep one Ask Alia sheet under Oxy, the portal provider and the router.
 * The lean SDK entry lets us share the same Bloom charts with Insights.
 */
export const MentionAskProvider: React.FC<{
  children: React.ReactNode;
  askRef?: React.Ref<GemieAsk>;
}> = ({ children, askRef }) => {
  const { t, i18n } = useTranslation();
  const pathname = usePathname() || '/';

  const { cards } = useAliaProposals(t);

  // Let the lazy sheet resolve unhandled keys in its active language. Importing the SDK
  // catalogue here would also load its model and dictionaries before anyone opens Alia.
  const labels = useMemo(
    () => ({
      sendFailed: t('gemies.sendFailed'),
      t: (key: string, params?: Record<string, unknown>) =>
        i18n.exists(`gemies.${key}`) ? String(i18n.t(`gemies.${key}`, params)) : key,
    }),
    // `t` changes with the language, which is what the labels follow.
    [t, i18n],
  );

  return (
    <GemieAskProvider
      labels={labels}
      ref={askRef}
      app="mention"
      preload={false}
      clientContext={`${t('alia.clientContext')} ${t('alia.onScreen', { path: pathname })}`}
      welcomeCards={cards}
      chartCards={insightsChartCards}
    >
      {children}
    </GemieAskProvider>
  );
};
