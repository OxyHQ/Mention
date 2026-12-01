/**
 * The mc3b10 smoke screen (`EXPO_PUBLIC_SMOKE=mc3b10`, mounted by `app/_layout.tsx`): the feed-row
 * pieces components batch 10 moves to `.bloom`, over the app, so a native tester can check a
 * release Hermes build for crashes without signing in. The mc3b9 screen is the pattern.
 *
 * - CommunityNoteCard under a post and for a rater; ContentWarning hidden and revealed (its toggle
 *   flips it); PostCorrectionNotice; and showRepostMenu, a function rather than a view: the tester
 *   presses `mc3b10 repost menu` and checks the menu opens with "Repost" and "Quote", then closes
 *   it without choosing (the choices only count here).
 * - PostItem rows, as the feed draws them: one behind a content warning, one with a correction
 *   trail and a community note under it (the row draws the batch's views through its JSX
 *   components, which keep the React Compiler compiling the row). CommunityNoteCard stays .tsx.
 * - A view that throws draws `smoke:FAIL <Name> <message>` in its place; the last line is
 *   `smoke:done <drawn>/5`.
 *
 * Smoke only; never merged.
 */
import { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { QueryClientProvider } from '@tanstack/react-query';
import { useStore } from '@oxy.so/bloom-data';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { toElement } from '@oxy.so/bloom-language/core';

// The pieces batch 10 moves to `.bloom`, and the row that draws them.
import { CommunityNoteCard } from '@/components/CommunityNotes/CommunityNoteCard';
import PostItem from '@/components/Feed/PostItem';
import { ContentWarning } from '@/components/Post/ContentWarning.bloom';
import { PostCorrectionNotice } from '@/components/Post/PostCorrectionNotice.bloom';
import { showRepostMenu } from '@/components/Feed/showRepostMenu.bloom';

import {
  BATCH4_OXY_ANSWERS,
  post,
  SMOKE_NOTES_RATED,
  SMOKE_NOTES_TO_RATE,
  SMOKE_VIEWER,
  createBatch4SmokeQueryClient,
  installBatch4StandIns,
} from './batch4SmokeFixture';
import { ANA, MEI } from './batch1SmokeFixture';
import { Section, SmokeOxy, SmokeSignedIn, Variant, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 5;

const noop = () => undefined;

/** A row behind the author's content warning (its correction trail stays hidden until opened). */
const WARNED_POST = (() => {
  const warned = post('mc3b10-warned', MEI, 'mc3b10 warned body');
  return { ...warned, metadata: { ...warned.metadata, spoilerText: 'mc3b10 row warning' } };
})();

/** A corrected row with a community note under it. */
const NOTED_POST = (() => {
  const noted = post('mc3b10-noted', ANA, 'mc3b10 noted body');
  return {
    ...noted,
    metadata: { ...noted.metadata, corrections: { count: 2 } },
    communityNote: SMOKE_NOTES_TO_RATE[0].note,
  } as typeof noted;
})();

export function Mc3b10SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const store = useStore();
  const [client] = useState(createBatch4SmokeQueryClient);
  // Installed during the first draw, before any view reads what it stands in for.
  const [restore] = useState(() => installBatch4StandIns(store));
  useEffect(() => restore, [restore]);
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [revealed, setRevealed] = useState(false);
  const [chosen, setChosen] = useState('none');

  // A view counts as failed once, however many of its variants throw.
  const onFail = useCallback((name: string) => {
    const view = failedView(name);
    setFailed((previous) => (previous.has(view) ? previous : new Set(previous).add(view)));
  }, []);

  return (
    <View
      testID="mc3b10-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <QueryClientProvider client={client}>
        <SmokeSignedIn viewer={SMOKE_VIEWER}>
          <SmokeOxy answers={BATCH4_OXY_ANSWERS}>
            {/* Every view sits on a route of its own: no press here moves the app. */}
            <SmokeRoute pathname="/smoke">
              <ScrollView
                contentContainerStyle={{
                  paddingTop: insets.top + 12,
                  paddingBottom: insets.bottom + 48,
                }}
              >
                <Text style={smokeStyles.title}>Mention components batch 10 smoke (mc3b10)</Text>

                <Section name="CommunityNoteCard" onFail={onFail}>
                  <Variant name="CommunityNoteCard" label="under a post" onFail={onFail}>
                    <CommunityNoteCard note={SMOKE_NOTES_TO_RATE[0].note} onPressAbout={noop} />
                  </Variant>
                  <Variant name="CommunityNoteCard" label="for a rater" onFail={onFail}>
                    <CommunityNoteCard
                      note={SMOKE_NOTES_RATED[0].note}
                      variant="rate"
                      onRate={noop}
                    />
                  </Variant>
                </Section>

                <Section name="ContentWarning" onFail={onFail}>
                  {toElement(
                    ContentWarning({
                      text: 'mc3b10 warning text',
                      revealed,
                      onToggle: () => setRevealed((previous) => !previous),
                    }),
                  )}
                  <Text>{`mc3b10 revealed ${revealed ? 'yes' : 'no'}`}</Text>
                </Section>

                <Section name="PostCorrectionNotice" onFail={onFail}>
                  {toElement(PostCorrectionNotice({ postId: 'smoke-corrected-post', count: 2 }))}
                </Section>

                <Section name="showRepostMenu" onFail={onFail}>
                  <Button
                    testID="mc3b10-repost-menu"
                    onPress={() =>
                      showRepostMenu({
                        isBoosted: false,
                        quotesDisabled: false,
                        onRepost: () => setChosen('repost'),
                        onQuote: () => setChosen('quote'),
                      })
                    }
                  >
                    mc3b10 repost menu
                  </Button>
                  <Text>{`mc3b10 chosen ${chosen}`}</Text>
                </Section>

                <Section name="PostItem" onFail={onFail}>
                  <Variant name="PostItem" label="behind a warning" onFail={onFail}>
                    <PostItem post={WARNED_POST} />
                  </Variant>
                  <Variant name="PostItem" label="corrected, with a note" onFail={onFail}>
                    <PostItem post={NOTED_POST} />
                  </Variant>
                </Section>

                <Text testID="smoke-done" style={smokeStyles.caption}>
                  {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
                </Text>
              </ScrollView>
            </SmokeRoute>
          </SmokeOxy>
        </SmokeSignedIn>
      </QueryClientProvider>
    </View>
  );
}
