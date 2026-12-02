/**
 * The mc5b13 smoke screen (`EXPO_PUBLIC_SMOKE=mc5b13`, mounted by `app/_layout.tsx`): the views
 * components batch 13 moves to `.bloom`, over the app, so a native tester can check a release
 * Hermes build for crashes without signing in. The mc5b12 screen is the pattern.
 *
 * - VariantEditor draws one Spanish rendition of a post, with a toolbar stand-in.
 * - CommercePickerSheet lists two sample products (the catalog read is stood in for, so nothing
 *   reaches Mercaria). The tester types into its search: after a moment the list asks again
 *   (the hand-written debounce) and shows the same two products.
 * - PodcastPickerSheet draws its empty search; it reads nothing until the tester types.
 * - A view that throws draws `smoke:FAIL <Name> <message>` in its place; the last line is
 *   `smoke:done <drawn>/3`.
 * - Then `mc5b13 show app`, the Write tab, and its podcast and commerce attachments open the two
 *   sheets inside the real composer.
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
import { Embed, toElement } from '@oxy.so/bloom-language/core';

// The views batch 13 moves to `.bloom`.
import { CommercePickerSheet } from '@/components/Compose/CommercePickerSheet.bloom';
import { PodcastPickerSheet } from '@/components/Compose/PodcastPickerSheet.bloom';
import { VariantEditor } from '@/components/Compose/VariantEditor.bloom';

import { commerceService } from '@/services/commerceService';
import {
  BATCH4_OXY_ANSWERS,
  SMOKE_VIEWER,
  createBatch4SmokeQueryClient,
  installBatch4StandIns,
} from './batch4SmokeFixture';
import { Section, SmokeOxy, SmokeSignedIn, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 3;

const noop = () => undefined;

const product = (id: string, title: string) => ({ ref: { kind: 'product', id }, title });

/** The products the commerce picker lists, whatever the search; returns the undo. */
function installBatch13StandIns(): () => void {
  const products = commerceService.products;
  commerceService.products = (async () => ({
    items: [
      product('smoke-product-1', 'mc5b13 product one'),
      product('smoke-product-2', 'mc5b13 product two'),
    ],
    nextCursor: null,
  })) as never;
  return () => {
    commerceService.products = products;
  };
}

const EMPTY_ITEM = { text: '', media: { mode: 'inherit' as const, alt: {} }, article: null };

export function Mc5b13SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const store = useStore();
  const [client] = useState(createBatch4SmokeQueryClient);
  // Installed during the first draw, before any view reads what it stands in for.
  const [restore] = useState(() => {
    const undoBatch4 = installBatch4StandIns(store);
    const undoBatch13 = installBatch13StandIns();
    return () => {
      undoBatch13();
      undoBatch4();
    };
  });
  useEffect(() => restore, [restore]);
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
      testID="mc5b13-smoke"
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
                keyboardShouldPersistTaps="handled"
              >
                <Text style={smokeStyles.title}>Mention components batch 13 smoke (mc5b13)</Text>

                <Section name="VariantEditor" onFail={onFail}>
                  {toElement(
                    VariantEditor({
                      itemId: 'main',
                      tag: 'es',
                      item: EMPTY_ITEM,
                      primaryText: 'mc5b13 the post in its own language',
                      sharedMedia: [],
                      hasArticle: false,
                      userAvatar: undefined,
                      isFocused: true,
                      isPosting: false,
                      isTranslating: false,
                      getFileDownloadUrl: (id: string) => id,
                      mentions: [],
                      onMentionValueChange: noop,
                      onFocus: noop,
                      onTranslate: noop,
                      onSharedAltPress: noop,
                      onOwnAltPress: noop,
                      onPickOwnMedia: noop,
                      onRemoveOwnMedia: noop,
                      onUseSharedMedia: noop,
                      onArticlePress: noop,
                      onArticleReset: noop,
                      toolbar: Embed(<Text>mc5b13 toolbar</Text>),
                    }),
                  )}
                </Section>

                <Section name="CommercePickerSheet" onFail={onFail} height={520}>
                  {toElement(CommercePickerSheet({ selected: [], onSelect: noop, onClose: noop }))}
                </Section>

                <Section name="PodcastPickerSheet" onFail={onFail} height={420}>
                  {toElement(PodcastPickerSheet({ onSelect: noop, onClose: noop }))}
                </Section>

                <Text testID="smoke-done" style={smokeStyles.caption}>
                  {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
                </Text>

                <Button testID="mc5b13-show-app" onPress={() => setHidden(true)}>
                  mc5b13 show app
                </Button>
              </ScrollView>
            </SmokeRoute>
          </SmokeOxy>
        </SmokeSignedIn>
      </QueryClientProvider>
    </View>
  );
}
