import type React from 'react';
import { useCallback, useRef } from 'react';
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
  const { t } = useTranslation();
  const pathname = usePathname() || '/';

  const { cards } = useAliaProposals(t);

  return (
    <GemieAskProvider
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
