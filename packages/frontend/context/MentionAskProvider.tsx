import type React from 'react';
import { useCallback, useMemo, useRef } from 'react';
import { usePathname } from '@/lib/navigation/router';
import { useTranslation } from 'react-i18next';
import { GemieAskProvider, type GemieAsk } from '@gemies/sdk/ask/lean';
import { useGemieProposals } from './gemieProposals';
import { insightsChartCards } from '@/components/insights/insightsChartCards';

/** Bridges Oxy's support action to the same Gemies sheet used by the app. */
export function useMentionAskBridge() {
  const askRef = useRef<GemieAsk>(null);
  const openGemies = useCallback(() => askRef.current?.ask(), []);
  return { askRef, openGemies };
}

/**
 * Keep one Ask Gemies sheet under Oxy, the portal provider and the router.
 * The lean SDK entry lets us share the same Bloom charts with Insights.
 */
export const MentionAskProvider: React.FC<{
  children: React.ReactNode;
  askRef?: React.Ref<GemieAsk>;
}> = ({ children, askRef }) => {
  const { t, i18n } = useTranslation();
  const pathname = usePathname() || '/';

  const { cards } = useGemieProposals(t);

  // Let the lazy sheet resolve unhandled keys in its active language. Importing the SDK
  // catalogue here would also load its model and dictionaries before anyone opens Gemies.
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
      clientContext={`${t('gemies.mention.clientContext')} ${t('gemies.mention.onScreen', { path: pathname })}`}
      welcomeCards={cards}
      chartCards={insightsChartCards}
    >
      {children}
    </GemieAskProvider>
  );
};
