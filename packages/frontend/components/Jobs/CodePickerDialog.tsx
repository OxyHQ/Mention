import { EmptyState } from '@/components/common/EmptyState';
import { memo, useMemo, useState } from 'react';
import { ScrollView } from 'react-native';
import { useTranslation } from 'react-i18next';
import { foldSearchText } from '@/utils/foldSearchText';

import { Embed, toElement } from '@oxy.so/bloom-language';
import { Row } from '@oxy.so/bloom-language/containers';
import { Search as LSearch } from '@oxy.so/bloom-language/inputs';
import { Dialog as LDialog } from '@oxy.so/bloom-language/overlays';

export interface CodePickerOption<Code extends string> {
  code: Code;
  /** The localized name, when the platform has one (see `utils/jobVocabulary.ts`). */
  name?: string;
}

interface CodePickerDialogProps<Code extends string> {
  open: boolean;
  title: string;
  searchLabel: string;
  options: readonly CodePickerOption<Code>[];
  selected: Code | null;
  onSelect: (code: Code) => void;
  onClose: () => void;
}

/**
 * Pick one code from a closed list (ISO countries, ISO currencies) — the only
 * way the job form accepts one. Searches code and name; a code the list does
 * not hold cannot be entered at all.
 */
function CodePickerDialogInner<Code extends string>({
  open,
  title,
  searchLabel,
  options,
  selected,
  onSelect,
  onClose,
}: CodePickerDialogProps<Code>) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const needle = foldSearchText(query.trim());
    if (!needle) return options;
    return options.filter(
      (option) =>
        foldSearchText(option.code).startsWith(needle) ||
        (option.name ? foldSearchText(option.name).includes(needle) : false),
    );
  }, [options, query]);

  return toElement(LDialog(LSearch([query, setQuery]).label(searchLabel).onClearText(() => setQuery('')), Embed(<ScrollView style={{ maxHeight: 360, marginTop: 8 }} keyboardShouldPersistTaps="handled">
    {filtered.length === 0 ? (
      <EmptyState
        compact
        illustration="search"
        title={t('jobs.create.noMatches', { defaultValue: 'Nothing matches' })}
      />
    ) : (
      filtered.map((option) => (
        toElement(Row(option.name ?? option.code).onPress(() => {
          setQuery('');
          onSelect(option.code);
        }).subtitle(option.name ? option.code : undefined).selected(option.code === selected), option.code)
      ))
    )}
  </ScrollView>)).title(title).label(title).presented([open, () => {
    setQuery('');
    onClose();
  }]));
}

const CodePickerDialog = memo(CodePickerDialogInner) as typeof CodePickerDialogInner;

export default CodePickerDialog;
