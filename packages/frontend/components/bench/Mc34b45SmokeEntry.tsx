/**
 * Smoke screen for components batch 45, `EXPO_PUBLIC_SMOKE=mc34b45`: the event attachment card
 * (`PostAttachmentEvent.bloom`) and the community note card (`CommunityNoteCard.bloom`), for crash
 * checks on a release build. A view that throws draws `smoke:FAIL <Name> <message>` in its place;
 * the last line is `smoke:done <drawn>/2`. Smoke only, never merged.
 */
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { CommunityNoteSummary } from '@mention/shared-types';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { toElement } from '@oxy.so/bloom-language/core';

import { CommunityNoteCard } from '@/components/CommunityNotes/CommunityNoteCard.bloom';
import { PostAttachmentEvent } from '@/components/Post/Attachments/PostAttachmentEvent.bloom';

import { Section, Variant, failedView, smokeStyles } from './smokeKit';

export const SMOKE_VIEW_COUNT = 2;

const noop = () => undefined;

const note = (over: Partial<CommunityNoteSummary>): CommunityNoteSummary => ({
  id: 'mc34b45-note',
  text: 'mc34b45 short note',
  sourceUrls: ['https://www.example.com/mc34b45-a'],
  status: 'shown',
  createdAt: '2026-12-01T10:00:00.000Z',
  ...over,
});

export function Mc34b45SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [hidden, setHidden] = useState(false);
  const [rated, setRated] = useState('none');

  const onFail = useCallback((name: string) => {
    const view = failedView(name);
    setFailed((previous) => (previous.has(view) ? previous : new Set(previous).add(view)));
  }, []);

  if (hidden) return null;

  return (
    <View
      testID="mc34b45-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <ScrollView
        contentContainerStyle={{ paddingTop: insets.top + 12, paddingBottom: insets.bottom + 48 }}
      >
        <Text style={smokeStyles.title}>Mention components batch 45 smoke (mc34b45)</Text>

        <Section name="PostAttachmentEvent" onFail={onFail}>
          <Variant
            name="PostAttachmentEvent"
            label="dated, pressable, with a place"
            onFail={onFail}
          >
            {toElement(
              PostAttachmentEvent({
                name: 'mc34b45 event',
                date: '2026-12-24T19:30:00.000Z',
                location: 'mc34b45 hall',
                onPress: noop,
              }),
            )}
          </Variant>
          <Variant name="PostAttachmentEvent" label="unparseable date, full row" onFail={onFail}>
            {toElement(
              PostAttachmentEvent({
                name: 'mc34b45 undated',
                date: 'not a date',
                style: { width: '100%' },
              }),
            )}
          </Variant>
        </Section>

        <Section name="CommunityNoteCard" onFail={onFail}>
          <Variant name="CommunityNoteCard" label="under a post, long, two sources" onFail={onFail}>
            {toElement(
              CommunityNoteCard({
                note: note({
                  text: `mc34b45 long note ${'z'.repeat(200)}`,
                  sourceUrls: ['https://a.example/mc34b45', 'https://b.example/mc34b45'],
                }),
                onPressAbout: noop,
              }),
            )}
          </Variant>
          <Variant name="CommunityNoteCard" label="for a rater" onFail={onFail}>
            {toElement(
              CommunityNoteCard({
                note: note({ status: 'needs_ratings' }),
                variant: 'rate',
                onRate: (rating) => setRated(rating),
              }),
            )}
          </Variant>
          <Variant name="CommunityNoteCard" label="already rated" onFail={onFail}>
            {toElement(
              CommunityNoteCard({
                note: note({ viewerRating: 'helpful' }),
                variant: 'rate',
                onRate: noop,
              }),
            )}
          </Variant>
          <Text style={smokeStyles.caption}>{`mc34b45 rated ${rated}`}</Text>
        </Section>

        <Text testID="smoke-done" style={smokeStyles.caption}>
          {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
        </Text>

        <Button testID="mc34b45-show-app" onPress={() => setHidden(true)}>
          mc34b45 show app
        </Button>
      </ScrollView>
    </View>
  );
}
