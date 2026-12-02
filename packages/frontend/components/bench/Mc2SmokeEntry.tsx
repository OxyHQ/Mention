/**
 * The mc2 smoke screen (`EXPO_PUBLIC_SMOKE=mc2`, mounted by `app/_layout.tsx`): the fourteen views
 * Mention #2341 moves to `.bloom`, in one scrollable column over the app, so a native tester can
 * check a release Hermes build for crashes without signing in. The mc1 screen (`Mc1SmokeEntry`)
 * is the pattern; its pieces are shared (`smokeKit`, `smokeRoute`, `batch4SmokeFixture`).
 *
 * - Each view comes from the module path the app imports it by, so the bundle compiles the real
 *   `.bloom` modules.
 * - The fourteen: AudienceMenu, ComposeCharacterCount, ComposeMediaPreview, VideoPreview,
 *   EntityFollowButton, FeedSubscribeButton, HashtagPicker, MentionPicker, MediaBackdrop (and
 *   PosterWithBackdrop beside it), LocalOrderPreview, AccessibilitySettingsContent,
 *   CommerceSettingsPage, ReelMediaGate and CommunitiesPreviewGate (useCommunitiesPreview's view).
 * - Plus the composer's real text field, MentionTextInput (`SmokeMentionField`), which #2341 keeps
 *   compiled by the React Compiler: type text, then `@a` (people) and `#g` (hashtags), and its
 *   pickers open above it, answered in place.
 * - The views draw as a signed-in viewer that exists only on this screen (`SmokeSignedIn`); every
 *   query they read is answered in this screen's own React Query client, and the entity-follow
 *   store is told the status it would fetch. Images are inline `data:` URIs and the video a local
 *   path that does not exist, so the screen reads no network.
 * - A view that throws draws `smoke:FAIL <Name> <message>` in its place and logs the error; the
 *   rest still draw. Each view has a `smoke:<Name>` caption; the last line is
 *   `smoke:done <drawn>/15`.
 *
 * Smoke only; never merged.
 */
import { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { QueryClientProvider } from '@tanstack/react-query';
import { useStore } from '@oxy.so/bloom-data';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { Embed, toElement } from '@oxy.so/bloom-language/core';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { useEntityFollowStore } from '@/stores/entityFollowStore';

// The fourteen views #2341 moves to `.bloom`.
import { AudienceMenu } from '@/components/Compose/AudienceMenu.bloom';
import { ComposeCharacterCount } from '@/components/Compose/ComposeCharacterCount.bloom';
import { ComposeMediaPreview } from '@/components/Compose/ComposeMediaPreview.bloom';
import { VideoPreview } from '@/components/Compose/VideoPreview.bloom';
import { EntityFollowButton } from '@/components/EntityFollowButton.bloom';
import { FeedSubscribeButton } from '@/components/FeedSubscribeButton.bloom';
import { HashtagPicker } from '@/components/HashtagPicker.bloom';
import { MentionPicker } from '@/components/MentionPicker.bloom';
import { MediaBackdrop, PosterWithBackdrop } from '@/components/common/MediaBackdrop.bloom';
import { LocalOrderPreview } from '@/components/payments/LocalOrderPreview.bloom';
import { AccessibilitySettingsContent } from '@/components/settings/pages/accessibility.bloom';
import { CommerceSettingsPage } from '@/components/settings/pages/commerce.bloom';
import { ReelMediaGate } from '@/components/videos/ReelMediaGate.bloom';
import { CommunitiesPreviewGate } from '@/hooks/useCommunitiesPreview.bloom';

import {
  BATCH4_OXY_ANSWERS,
  SMOKE_VIEWER,
  createBatch4SmokeQueryClient,
  installBatch4StandIns,
} from './batch4SmokeFixture';
import { Section, SmokeOxy, SmokeSignedIn, Variant, failedView, smokeStyles } from './smokeKit';
import { SmokeMentionField } from './SmokeMentionField';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 15;

/** A screen's box: it fills its parent, which a scroll column has not. */
const ROUTE_HEIGHT = 560;
/** A media box. */
const MEDIA_HEIGHT = 220;

const noop = () => undefined;

/** A 2×2 PNG, inline: an image source that reads no network. */
const IMAGE_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAYAAABytg0kAAAAFklEQVR42mNk+M9Qz0AEYBxVSF+FAP5FDvcfRYWgAAAAAElFTkSuQmCC';
/** A local file that is not there: the player fails without reading the network. */
const VIDEO_URI = 'file:///smoke/mc2-missing.mp4';

/** The entity EntityFollowButton draws; its status is set before the first draw. */
const SMOKE_HASHTAG = 'mc2smoke';
/** The posts ReelMediaGate gates: one with no warning, one with the author's content warning. */
const OPEN_POST = { id: 'mc2-open', metadata: {} };
const WARNED_POST = { id: 'mc2-warned', metadata: { spoilerText: 'mc2 content warning' } };

/** The smoke client, plus what CommerceSettingsPage's storefront page reads. */
function createMc2SmokeQueryClient() {
  const client = createBatch4SmokeQueryClient();
  client.setQueryData(viewerQueryKeys.commerceStorefront(SMOKE_VIEWER.id, SMOKE_VIEWER.id), {
    state: 'disconnected',
  });
  return client;
}

export function Mc2SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const store = useStore();
  const [client] = useState(createMc2SmokeQueryClient);
  // Installed during the first draw, before any view reads what it stands in for.
  const [restore] = useState(() => {
    const undo = installBatch4StandIns(store);
    // EntityFollowButton fetches a status it does not hold yet; this one it holds.
    useEntityFollowStore.getState().setStatus('hashtag', SMOKE_HASHTAG, false);
    return undo;
  });
  useEffect(() => restore, [restore]);
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [audience, setAudience] = useState<'public' | 'direct'>('public');
  const [activeIndex, setActiveIndex] = useState(0);

  // A view counts as failed once, however many of its variants throw.
  const onFail = useCallback((name: string) => {
    const view = failedView(name);
    setFailed((previous) => (previous.has(view) ? previous : new Set(previous).add(view)));
  }, []);

  return (
    <View
      testID="mc2-smoke"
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
                <Text style={smokeStyles.title}>Mention #2341 smoke (mc2)</Text>

                <Section name="AudienceMenu" onFail={onFail}>
                  {toElement(
                    AudienceMenu({
                      audience,
                      onAudienceChange: setAudience,
                      children: Embed(<Text>{`mc2 audience: ${audience}`}</Text>),
                    }),
                  )}
                </Section>

                <Section name="ComposeCharacterCount" onFail={onFail}>
                  <Variant name="ComposeCharacterCount" label="room left" onFail={onFail}>
                    {toElement(ComposeCharacterCount({ count: 120 }))}
                  </Variant>
                  <Variant name="ComposeCharacterCount" label="over a max of 50" onFail={onFail}>
                    {toElement(ComposeCharacterCount({ count: 64, max: 50 }))}
                  </Variant>
                </Section>

                <Section name="ComposeMediaPreview" onFail={onFail} height={MEDIA_HEIGHT}>
                  {toElement(
                    ComposeMediaPreview({
                      type: 'image',
                      uri: IMAGE_URI,
                      imageStyle: { width: 160, height: 160 },
                    }),
                  )}
                </Section>

                <Section name="VideoPreview" onFail={onFail} height={MEDIA_HEIGHT}>
                  {toElement(VideoPreview({ src: VIDEO_URI, style: { width: 160, height: 160 } }))}
                </Section>

                <Section name="EntityFollowButton" onFail={onFail}>
                  <Variant name="EntityFollowButton" label="defaults" onFail={onFail}>
                    {toElement(
                      EntityFollowButton({ entityType: 'hashtag', entityId: SMOKE_HASHTAG }),
                    )}
                  </Variant>
                  <Variant name="EntityFollowButton" label="labels, sm" onFail={onFail}>
                    {toElement(
                      EntityFollowButton({
                        entityType: 'hashtag',
                        entityId: SMOKE_HASHTAG,
                        label: 'mc2 follow tag',
                        followingLabel: 'mc2 following tag',
                        size: 'sm',
                      }),
                    )}
                  </Variant>
                </Section>

                <Section name="FeedSubscribeButton" onFail={onFail}>
                  <Variant name="FeedSubscribeButton" label="not subscribed" onFail={onFail}>
                    {toElement(
                      FeedSubscribeButton({
                        isSubscribed: false,
                        isSubscribing: false,
                        onPress: noop,
                      }),
                    )}
                  </Variant>
                  <Variant name="FeedSubscribeButton" label="subscribing" onFail={onFail}>
                    {toElement(
                      FeedSubscribeButton({
                        isSubscribed: true,
                        isSubscribing: true,
                        onPress: noop,
                      }),
                    )}
                  </Variant>
                </Section>

                <Section name="HashtagPicker" onFail={onFail}>
                  {toElement(
                    HashtagPicker({
                      hashtags: [
                        { tag: 'granvia', count: 1280 },
                        { tag: 'bikelanes', count: 42 },
                      ],
                      activeIndex,
                      onActiveIndexChange: setActiveIndex,
                      onSelect: noop,
                    }),
                  )}
                </Section>

                <Section name="MentionPicker" onFail={onFail}>
                  <Variant name="MentionPicker" label="people" onFail={onFail}>
                    {toElement(
                      MentionPicker({
                        users: [
                          { id: 'smoke-ana', username: 'ana', displayName: 'Ana Ruiz' },
                          { id: 'smoke-luis', username: 'luis' },
                        ],
                        loading: false,
                        activeIndex,
                        onActiveIndexChange: setActiveIndex,
                        onSelect: noop,
                        maxHeight: 200,
                      }),
                    )}
                  </Variant>
                  <Variant name="MentionPicker" label="loading" onFail={onFail}>
                    {toElement(
                      MentionPicker({
                        users: [],
                        loading: true,
                        activeIndex: 0,
                        onActiveIndexChange: noop,
                        onSelect: noop,
                      }),
                    )}
                  </Variant>
                </Section>

                {/* #2341's must-check: the composer's real field, its pickers opened by typing. */}
                <Section name="MentionTextInput" onFail={onFail}>
                  <SmokeMentionField />
                </Section>

                <Section name="MediaBackdrop" onFail={onFail} height={MEDIA_HEIGHT}>
                  <Variant name="MediaBackdrop" label="backdrop" onFail={onFail}>
                    <View style={{ height: 96 }}>
                      {toElement(MediaBackdrop({ uri: IMAGE_URI, transition: 0 }))}
                    </View>
                  </Variant>
                  <Variant name="MediaBackdrop" label="poster in a 16:9 box" onFail={onFail}>
                    <View style={{ height: 96, aspectRatio: 16 / 9 }}>
                      {toElement(
                        PosterWithBackdrop({
                          uri: IMAGE_URI,
                          boxAspectRatio: 16 / 9,
                          aspectRatio: 1,
                          transition: 0,
                        }),
                      )}
                    </View>
                  </Variant>
                </Section>

                <Section name="LocalOrderPreview" onFail={onFail} height={ROUTE_HEIGHT}>
                  {toElement(
                    LocalOrderPreview({ paidMinorUnits: 2800, payments: [], onClose: noop }),
                  )}
                </Section>

                <Section name="AccessibilitySettingsContent" onFail={onFail}>
                  {toElement(AccessibilitySettingsContent())}
                </Section>

                <Section name="CommerceSettingsPage" onFail={onFail}>
                  {toElement(CommerceSettingsPage())}
                </Section>

                <Section name="ReelMediaGate" onFail={onFail} height={MEDIA_HEIGHT}>
                  <Variant name="ReelMediaGate" label="no warning" onFail={onFail}>
                    {toElement(
                      ReelMediaGate({
                        post: OPEN_POST,
                        mediaKey: 'video:0',
                        children: Embed(<Text>mc2 reel media is visible</Text>),
                      }),
                    )}
                  </Variant>
                  <Variant name="ReelMediaGate" label="content warning" onFail={onFail}>
                    <View style={{ height: 120 }}>
                      {toElement(
                        ReelMediaGate({
                          post: WARNED_POST,
                          mediaKey: 'video:0',
                          children: Embed(<Text>mc2 warned media</Text>),
                        }),
                      )}
                    </View>
                  </Variant>
                </Section>

                <Section name="CommunitiesPreviewGate" onFail={onFail} height={ROUTE_HEIGHT}>
                  {/* The smoke viewer is not a preview handle: the gate draws its not-found page. */}
                  {toElement(
                    CommunitiesPreviewGate({
                      children: Embed(<Text>mc2 communities preview</Text>),
                    }),
                  )}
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
