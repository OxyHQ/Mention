import { EmptyState } from '@/components/common/EmptyState.bloom';
import { memo, useMemo, useState } from 'react';
import { ScrollView } from 'react-native';
import { useTranslation } from 'react-i18next';
import { Dialog } from '@oxy.so/bloom/dialog';
import { Item } from '@oxy.so/bloom/item';
import { Search } from '@oxy.so/bloom/search';
import { foldSearchText } from '@/utils/foldSearchText';
import { toElement } from '@oxy.so/bloom-language/core';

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

  return (
    <Dialog
      open={open}
      onClose={() => {
        setQuery('');
        onClose();
      }}
      title={title}
      label={title}
    >
      <Search
        label={searchLabel}
        value={query}
        onChangeText={setQuery}
        onClearText={() => setQuery('')}
      />
      <ScrollView style={{ maxHeight: 360, marginTop: 8 }} keyboardShouldPersistTaps="handled">
        {filtered.length === 0
          ? toElement(
              EmptyState({
                compact: true,
                illustration: 'search',
                title: t('jobs.create.noMatches', { defaultValue: 'Nothing matches' }),
              }),
            )
          : filtered.map((option) => (
              <Item
                key={option.code}
                onPress={() => {
                  setQuery('');
                  onSelect(option.code);
                }}
                title={option.name ?? option.code}
                subtitle={option.name ? option.code : undefined}
                selected={option.code === selected}
              />
            ))}
      </ScrollView>
    </Dialog>
  );
}

const CodePickerDialog = memo(CodePickerDialogInner) as typeof CodePickerDialogInner;

export default CodePickerDialog;
