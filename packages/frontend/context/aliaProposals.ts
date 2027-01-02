import { useMemo } from 'react';
import type { TFunction } from 'i18next';

// Both the rotating label and the empty conversation index the same drafts.
// Opening a proposal fills the editor without submitting a message.
export function useAliaProposals(t: TFunction) {
  return useMemo(() => {
    const actionLabel = t('header.alia.useSuggestion');
    const cards = (['idea', 'start'] as const).map((key, index) => {
      const prompt = t(`header.alia.suggestions.${key}.draft`);
      return {
        id: `proposal-${index}`,
        icon: key === 'idea' ? '💡' : '🧭',
        title: t(`header.alia.suggestions.${key}.text`),
        body: prompt,
        actionLabel,
        prompt,
      };
    });
    return { cards, titles: cards.map((card) => card.title) };
  }, [t]);
}
