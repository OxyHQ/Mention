/**
 * The composer's real text field (`MentionTextInput`, React Compiler compiled since #2341's fix)
 * for a smoke screen, with its pickers answered in place: typing `@a` offers Ana (`@l` Luis, `@m` Mei)
 * from a local mention search, and `#g` offers two hashtags from a stand-in hashtag search. The
 * value under the field is what the composer would store (`[mention:<id>]` for a picked person).
 *
 * Smoke only; never merged.
 */
import { useEffect, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Text } from '@oxy.so/bloom/typography';
import MentionTextInput, { type MentionTextValue } from '@/components/MentionTextInput';
import { MentionSearchContext } from '@/context/MentionSearchContext';
import { type SearchHashtagResult, searchService } from '@/services/searchService';
import { createMentionSearchCache, type MentionUser } from '@/utils/mentionSearch';
import { smokeStyles } from './smokeKit';

const PEOPLE: MentionUser[] = [
  { id: 'smoke-ana', username: 'ana', displayName: 'Ana Ruiz' },
  { id: 'smoke-luis', username: 'luis', displayName: 'Luis Pérez' },
  { id: 'smoke-mei', username: 'mei', displayName: 'Mei Chen' },
];

const HASHTAGS: SearchHashtagResult[] = [
  { tag: 'granvia', count: 1280 },
  { tag: 'gardens', count: 42 },
];

/** Every person whose handle or name holds the query; no request. */
async function searchPeople(query: string): Promise<MentionUser[]> {
  const q = query.toLowerCase();
  return PEOPLE.filter(
    (person) => person.username.includes(q) || (person.displayName ?? '').toLowerCase().includes(q),
  );
}

/** The hashtag search, answered in place; returns the undo. */
export function installMentionFieldStandIns(): () => void {
  const saved = searchService.searchHashtagsPage;
  searchService.searchHashtagsPage = (async (query: string) => ({
    hashtags: HASHTAGS.filter((entry) => entry.tag.startsWith(query.toLowerCase())),
    hasMore: false,
    nextOffset: 0,
  })) as never;
  return () => {
    searchService.searchHashtagsPage = saved;
  };
}

export function SmokeMentionField() {
  const cache = useMemo(() => createMentionSearchCache(searchPeople), []);
  const [restore] = useState(installMentionFieldStandIns);
  useEffect(() => restore, [restore]);
  const [value, setValue] = useState<MentionTextValue>({ text: '', mentions: [] });

  return (
    <MentionSearchContext.Provider value={cache}>
      {/* The pickers open above the field, as in the composer: room for them. */}
      <View style={styles.field}>
        <MentionTextInput
          testID="smoke-mention-field"
          value={value.text}
          mentions={value.mentions}
          onValueChange={setValue}
          placeholder="Type text, then @a and #g"
        />
      </View>
      <Text testID="smoke-mention-value" style={smokeStyles.caption}>
        {`value: ${value.text} (${value.mentions.length} mention${value.mentions.length === 1 ? '' : 's'})`}
      </Text>
    </MentionSearchContext.Provider>
  );
}

const styles = StyleSheet.create({
  field: { marginTop: 240, minHeight: 80, borderWidth: 1, borderRadius: 8, padding: 8 },
});
