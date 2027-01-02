import type React from 'react';
import { useCallback, useMemo, useRef } from 'react';
import { usePathname } from '@/lib/navigation/router';
import { useTranslation } from 'react-i18next';
import { GemieAskProvider, type GemieAsk } from '@gemies/sdk/ask/lean';
import { englishCopy } from '@gemies/sdk/model';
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

  const welcomeSuggestions = useMemo(
    () => [
      { id: 'news', text: t('alia.suggestion.news') },
      { id: 'write', text: t('alia.suggestion.write') },
      { id: 'discover', text: t('alia.suggestion.discover') },
    ],
    [t],
  );

  // The words the sheet draws itself (a refused turn, the usage limit) in the person's language:
  // Mention's catalogue answers the keys it has under `gemies.*`, the SDK's English the rest.
  const labels = useMemo(
    () => ({
      sendFailed: t('gemies.sendFailed'),
      t: (key: string, params?: Record<string, unknown>) =>
        i18n.exists(`gemies.${key}`)
          ? String(i18n.t(`gemies.${key}`, params))
          : englishCopy(key, params),
    }),
    // `t` changes with the language, which is what the labels follow.
    [t, i18n],
  );

  return (
    <GemieAskProvider
      labels={labels}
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
