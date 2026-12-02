/**
 * The mc9b20 smoke screen (`EXPO_PUBLIC_SMOKE=mc9b20`, mounted by `app/_layout.tsx`): the views
 * components batch 20 moves to `.bloom`, over the app, so a native tester can check a release
 * Hermes build for crashes without signing in. The mc9b19 screen is the pattern.
 *
 * - CaptureReview draws a still capture (the default avatar) three ways: ready, uploading at 40%, and
 *   after a failed upload. Its buttons do nothing here.
 * - LessLikeThisSection lists two posts the viewer asked to see less of (Ana's and Luis's); its
 *   undo answers success without a request.
 * - A view that throws draws `smoke:FAIL <Name> <message>` in its place; the last line is
 *   `smoke:done <drawn>/2`.
 *
 * Smoke only; never merged.
 */
import { useCallback, useEffect, useState } from 'react';
import { Image, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { QueryClientProvider } from '@tanstack/react-query';
import { useStore } from '@oxy.so/bloom-data';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { toElement } from '@oxy.so/bloom-language/core';

// The views batch 20 moves to `.bloom`.
import { CaptureReview } from '@/components/Camera/CaptureReview.bloom';
import { LessLikeThisSection } from '@/components/settings/LessLikeThisSection.bloom';

import type { LocalCapture } from '@/components/Camera/useCaptureUpload';
import { lessLikeThisService } from '@/services/lessLikeThisService';
import { ANA, LUIS } from './batch1SmokeFixture';
import {
  BATCH4_OXY_ANSWERS,
  SMOKE_VIEWER,
  createBatch4SmokeQueryClient,
  installBatch4StandIns,
  post,
} from './batch4SmokeFixture';
import { Section, SmokeOxy, SmokeSignedIn, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 2;

const noop = () => undefined;

/** A still the app already ships (the default avatar), as the camera would have written it. */
const CAPTURE: LocalCapture = {
  uri:
    Image.resolveAssetSource(require('@/assets/images/default-avatar.jpg'))?.uri ??
    'file:///smoke/capture.jpg',
  kind: 'image',
  mimeType: 'image/png',
};

const LESS_LIKE_THIS_PAGE = {
  items: [
    {
      postId: 'smoke-less-1',
      saidAt: '2026-11-29T12:00:00Z',
      post: post('less-1', ANA, 'A thread about the city budget'),
    },
    {
      postId: 'smoke-less-2',
      saidAt: '2026-11-28T12:00:00Z',
      post: post('less-2', LUIS, 'Ten photos from the match'),
    },
  ],
};

/** The less-like-this list and its undo, answered in place; returns the undo. */
function installBatch20StandIns(): () => void {
  const saved = { list: lessLikeThisService.list, takeBack: lessLikeThisService.takeBack };
  lessLikeThisService.list = (async () => LESS_LIKE_THIS_PAGE) as never;
  lessLikeThisService.takeBack = (async () => true) as never;
  return () => {
    lessLikeThisService.list = saved.list;
    lessLikeThisService.takeBack = saved.takeBack;
  };
}

/** The review at its full height: it fills its parent, as on the camera page. */
function ReviewFrame({ children }: { children: React.ReactNode }) {
  return <View style={{ height: 520 }}>{children}</View>;
}

export function Mc9b20SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const store = useStore();
  const [client] = useState(createBatch4SmokeQueryClient);
  // Installed during the first draw, before any view reads what it stands in for.
  const [restore] = useState(() => {
    const batch4 = installBatch4StandIns(store);
    const batch20 = installBatch20StandIns();
    return () => {
      batch20();
      batch4();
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

  const review = {
    capture: CAPTURE,
    onPublish: noop,
    onAddText: noop,
    onRetake: noop,
    busy: false,
    uploadFailed: false,
    publishFailed: false,
  };

  return (
    <View
      testID="mc9b20-smoke"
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
                <Text style={smokeStyles.title}>Mention components batch 20 smoke (mc9b20)</Text>

                <Section name="CaptureReview" onFail={onFail} height={1600}>
                  <ReviewFrame>{toElement(CaptureReview(review))}</ReviewFrame>
                  <ReviewFrame>
                    {toElement(
                      CaptureReview({
                        ...review,
                        busy: true,
                        uploadProgress: { phase: 'upload', loaded: 40, total: 100 },
                      }),
                    )}
                  </ReviewFrame>
                  <ReviewFrame>
                    {toElement(CaptureReview({ ...review, uploadFailed: true }))}
                  </ReviewFrame>
                </Section>

                <Section name="LessLikeThisSection" onFail={onFail}>
                  {toElement(LessLikeThisSection())}
                </Section>

                <Text testID="smoke-done" style={smokeStyles.caption}>
                  {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
                </Text>

                <Button testID="mc9b20-show-app" onPress={() => setHidden(true)}>
                  mc9b20 show app
                </Button>
              </ScrollView>
            </SmokeRoute>
          </SmokeOxy>
        </SmokeSignedIn>
      </QueryClientProvider>
    </View>
  );
}
