/**
 * The mc10b23 smoke screen (`EXPO_PUBLIC_SMOKE=mc10b23`, mounted by `app/_layout.tsx`): the view
 * components batch 23 moves to `.bloom`, over the app, so a native tester can check a release
 * Hermes build for crashes without signing in. The mc9b20 screen is the pattern.
 *
 * - ComposeToolbar draws three ways: every control offered and nothing attached; every control
 *   attached (tinted), with a poll and a source error (the sources glyph in the error colour) and the
 *   location lookup running (a spinner in its place); and disabled. A press only buzzes.
 * - A view that throws draws `smoke:FAIL <Name> <message>` in its place; the last line is
 *   `smoke:done <drawn>/1`.
 *
 * Smoke only; never merged.
 */
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { toElement } from '@oxy.so/bloom-language/core';

// The view batch 23 moves to `.bloom`.
import { ComposeToolbar } from '@/components/ComposeToolbar.bloom';

import { Section, Variant, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 1;

const noop = () => undefined;

/** Every control the row can offer. */
const EVERY_HANDLER = {
  onMediaPress: noop,
  onPollPress: noop,
  onLocationPress: noop,
  onGifPress: noop,
  onEmojiPress: noop,
  onSourcesPress: noop,
  onArticlePress: noop,
  onEventPress: noop,
  onRoomPress: noop,
  onPodcastPress: noop,
  onCommercePress: noop,
  onJobPress: noop,
  onCollaboratorsPress: noop,
  onLanePress: noop,
};

const EVERYTHING_ATTACHED = {
  hasLocation: true,
  isGettingLocation: true,
  hasPoll: true,
  hasSources: true,
  hasSourceErrors: true,
  hasArticle: true,
  hasEvent: true,
  hasRoom: true,
  hasPodcast: true,
  hasJob: true,
  hasCollaborators: true,
  hasLane: true,
};

export function Mc10b23SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [hidden, setHidden] = useState(false);

  // A view counts as failed once, however many of its variants throw.
  const onFail = useCallback((name: string) => {
    const view = failedView(name);
    setFailed((previous) => (previous.has(view) ? previous : new Set(previous).add(view)));
  }, []);

  if (hidden) return null;

  return (
    <View
      testID="mc10b23-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      {/* Every view sits on a route of its own: no press here moves the app. */}
      <SmokeRoute pathname="/smoke">
        <ScrollView
          contentContainerStyle={{
            paddingTop: insets.top + 12,
            paddingBottom: insets.bottom + 48,
          }}
        >
          <Text style={smokeStyles.title}>Mention components batch 23 smoke (mc10b23)</Text>

          <Section name="ComposeToolbar" onFail={onFail}>
            <Variant name="ComposeToolbar" label="every control, nothing attached" onFail={onFail}>
              <View style={styles.row}>
                {toElement(ComposeToolbar({ ...EVERY_HANDLER, contentPaddingLeft: 16 }))}
              </View>
            </Variant>
            <Variant
              name="ComposeToolbar"
              label="everything attached, location busy"
              onFail={onFail}
            >
              <View style={styles.row}>
                {toElement(
                  ComposeToolbar({
                    ...EVERY_HANDLER,
                    ...EVERYTHING_ATTACHED,
                    contentPaddingLeft: 16,
                  }),
                )}
              </View>
            </Variant>
            <Variant name="ComposeToolbar" label="disabled" onFail={onFail}>
              <View style={styles.row}>
                {toElement(
                  ComposeToolbar({ ...EVERY_HANDLER, disabled: true, contentPaddingLeft: 16 }),
                )}
              </View>
            </Variant>
          </Section>

          <Text testID="smoke-done" style={smokeStyles.caption}>
            {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
          </Text>

          <Button testID="mc10b23-show-app" onPress={() => setHidden(true)}>
            mc10b23 show app
          </Button>
        </ScrollView>
      </SmokeRoute>
    </View>
  );
}

/** The composer puts the row in a `flexDirection: 'row'` wrapper; so does this screen. */
const styles = StyleSheet.create({ row: { flexDirection: 'row' } });
