import { useMemo } from 'react';
import {
  SuggestionList,
  type ChatComposerSuggestion,
  type SuggestionListProps,
} from '@oxy.so/bloom/chat-composer';
import { useTranslation } from 'react-i18next';
import type { SearchHashtagResult } from '@/services/searchService';
import { cashtagIcon, type CashtagDefinition } from '@/utils/cashtags';

/** The tag picker shows usage for hashtags and the registered names of symbols. */
export function HashtagPicker({
  panel,
  hashtags,
  cashtags,
  activeIndex,
  onActiveIndexChange,
  onSelect,
}: {
  panel?: Pick<SuggestionListProps, 'anchor' | 'listboxId' | 'onOpenChange'>;
  hashtags: readonly SearchHashtagResult[];
  cashtags?: readonly CashtagDefinition[];
  /** The highlighted row. The input owns it: its arrow keys move it. */
  activeIndex: number;
  onActiveIndexChange: (index: number) => void;
  onSelect: (tag: string) => void;
}) {
  const { t } = useTranslation();
  const suggestions = useMemo<ChatComposerSuggestion[]>(
    () =>
      cashtags?.map((entry) => ({
        id: entry.symbol,
        label: `$${entry.symbol}`,
        description: entry.name,
        icon: cashtagIcon(entry),
      })) ??
      hashtags.map(({ tag, count }) => ({
        id: tag,
        label: `#${tag}`,
        description: t('compose.hashtagPosts', { count }),
      })),
    [hashtags, cashtags, t],
  );

  return (
    <SuggestionList
      {...panel}
      kind="command"
      accessibilityLabel={
        cashtags
          ? t('compose.cashtagSuggestions', { defaultValue: 'Cashtag suggestions' })
          : t('compose.hashtagSuggestions')
      }
      suggestions={suggestions}
      activeIndex={activeIndex}
      onActiveIndexChange={onActiveIndexChange}
      onSelectSuggestion={(suggestion) => onSelect(suggestion.id)}
    />
  );
}
