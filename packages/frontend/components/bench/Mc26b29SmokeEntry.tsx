/**
 * Smoke screen for components batch 29 (#2434), `EXPO_PUBLIC_SMOKE=mc26b29`: three leaves of the
 * feed row in the forms the row draws them: the crosspost line (`PostCrosspostRow.bloom`), the
 * place line (`PostLocation.bloom`) and the thread hover wash (`ThreadHoverOverlay.bloom`), for
 * crash checks on a release build. The rows that hold them (PostItem, the feed's thread rows) are
 * drawn by the app's own feed behind "mc26b29 show app". A view that throws draws
 * `smoke:FAIL <Name> <message>` in its place; the last line is `smoke:done <drawn>/3`. Smoke only,
 * never merged.
 *
 * - PostCrosspostRow: two variants (this one and a link to the other), three, and one (none drawn).
 *   A link here goes to the smoke route's router, which stays put.
 * - PostLocation: an address, bare coordinates, and the empty (0, 0) point (none drawn).
 * - ThreadHoverOverlay: drawn and hidden, over a row-sized box.
 */
import type { CrosspostProvenance, GeoJSONPoint } from '@mention/shared-types';
import { useCallback, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { toElement } from '@oxy.so/bloom-language/core';

import { ThreadHoverOverlay } from '@/components/Feed/ThreadHoverOverlay.bloom';
import { PostCrosspostRow } from '@/components/Post/PostCrosspostRow.bloom';
import { PostLocation } from '@/components/Post/PostLocation.bloom';

import { Section, Variant, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 3;

function crosspost(...labels: string[]): CrosspostProvenance {
  return {
    variants: labels.map((label, index) => ({
      network: label.toLowerCase(),
      label,
      postId: `mc26b29-${index}`,
      rendered: index === 0,
    })),
  };
}

const ADDRESS: GeoJSONPoint = {
  type: 'Point',
  coordinates: [2.1734, 41.3851],
  address: 'mc26b29 Plaça de Catalunya',
};
const COORDINATES: GeoJSONPoint = { type: 'Point', coordinates: [-3.70379, 40.41678] };
const EMPTY_POINT: GeoJSONPoint = { type: 'Point', coordinates: [0, 0] };

/** The hover store's owner for this screen's rows. */
const HOVER_OWNER = {};

export function Mc26b29SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [hidden, setHidden] = useState(false);

  const onFail = useCallback((name: string) => {
    const view = failedView(name);
    setFailed((previous) => (previous.has(view) ? previous : new Set(previous).add(view)));
  }, []);

  if (hidden) return null;

  return (
    <View
      testID="mc26b29-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      {/* Every view sits on a route of its own: no press here moves the app. */}
      <SmokeRoute pathname="/smoke">
        <ScrollView
          contentContainerStyle={{ paddingTop: insets.top + 12, paddingBottom: insets.bottom + 48 }}
        >
          <Text style={smokeStyles.title}>Mention components batch 29 smoke (mc26b29)</Text>

          <Section name="PostCrosspostRow" onFail={onFail}>
            <Variant name="PostCrosspostRow" label="two variants" onFail={onFail}>
              {toElement(PostCrosspostRow({ crosspost: crosspost('mc26b29 Mention', 'Bluesky') }))}
            </Variant>
            <Variant name="PostCrosspostRow" label="three variants" onFail={onFail}>
              {toElement(
                PostCrosspostRow({
                  crosspost: crosspost('mc26b29 Mention', 'Bluesky', 'Mastodon'),
                }),
              )}
            </Variant>
            <Variant name="PostCrosspostRow" label="one variant" onFail={onFail}>
              {toElement(PostCrosspostRow({ crosspost: crosspost('mc26b29 alone') }))}
            </Variant>
          </Section>

          <Section name="PostLocation" onFail={onFail}>
            <Variant name="PostLocation" label="address" onFail={onFail}>
              {toElement(PostLocation({ location: ADDRESS }))}
            </Variant>
            <Variant name="PostLocation" label="coordinates" onFail={onFail}>
              {toElement(PostLocation({ location: COORDINATES }))}
            </Variant>
            <Variant name="PostLocation" label="empty point" onFail={onFail}>
              {toElement(PostLocation({ location: EMPTY_POINT }))}
            </Variant>
          </Section>

          <Section name="ThreadHoverOverlay" onFail={onFail}>
            <Variant name="ThreadHoverOverlay" label="drawn" onFail={onFail}>
              <View style={styles.row}>
                {toElement(ThreadHoverOverlay({ sliceKey: 'mc26b29-a', owner: HOVER_OWNER }))}
              </View>
            </Variant>
            <Variant name="ThreadHoverOverlay" label="hidden" onFail={onFail}>
              <View style={styles.row}>
                {toElement(
                  ThreadHoverOverlay({ sliceKey: 'mc26b29-b', owner: HOVER_OWNER, visible: false }),
                )}
              </View>
            </Variant>
          </Section>

          <Text testID="smoke-done" style={smokeStyles.caption}>
            {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
          </Text>

          <Button testID="mc26b29-show-app" onPress={() => setHidden(true)}>
            mc26b29 show app
          </Button>
        </ScrollView>
      </SmokeRoute>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { height: 48, position: 'relative' },
});
