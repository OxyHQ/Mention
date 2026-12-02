/**
 * The mc6b16 smoke screen (`EXPO_PUBLIC_SMOKE=mc6b16`, mounted by `app/_layout.tsx`): the views
 * components batch 16 moves to `.bloom`, over the app, so a native tester can check a release
 * Hermes build for crashes without signing in. The mc5b14 screen is the pattern.
 *
 * - RoomCard draws twice: a live room that opens, and a compact scheduled one.
 * - PostPodcastAttachment draws a Syra card with its save button (the card read is stood in
 *   for, so nothing reaches the API).
 * - WatchVideoDetails draws a video post's details, and WatchVideoRail draws the same post
 *   through `lazyVideoContext`, as JSX, the way the Watch route and the shell draw it.
 * - CollaboratorPicker draws open, with two collaborators already on the post.
 * - A view that throws draws `smoke:FAIL <Name> <message>` in its place; the last line is
 *   `smoke:done <drawn>/5`.
 * - Then `mc6b16 show app`: compose (a room, a podcast, collaborators), a post with a room or a
 *   podcast, and the Videos tab's Watch page are the same views on the app.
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

// The views batch 16 moves to `.bloom`.
import {
  CollaboratorPicker,
  type CollaboratorUser,
} from '@/components/Compose/CollaboratorPicker.bloom';
import { PostPodcastAttachment } from '@/components/Podcast/PostPodcastAttachment.bloom';
import { RoomCard } from '@/components/RoomCard.bloom';
import { WatchVideoDetails } from '@/components/videos/WatchVideoDetails.bloom';
// The rail as the routes draw it: a React component from the loader (native: no async chunk).
import { WatchVideoRail } from '@/components/videos/lazyVideoContext';
import { usePublishWatchDetails } from '@/components/videos/videoContextRailState';

import { syraPodcastCards } from '@/lib/references/syraPodcastCards';
import { ANA, LUIS } from './batch1SmokeFixture';
import {
  BATCH4_OXY_ANSWERS,
  SMOKE_VIEWER,
  createBatch4SmokeQueryClient,
  installBatch4StandIns,
  post,
} from './batch4SmokeFixture';
import { Section, SmokeOxy, SmokeSignedIn, Variant, failedView, smokeStyles } from './smokeKit';
import { SmokeRoute } from './smokeRoute';

export const SMOKE_VIEW_COUNT = 5;

const noop = () => undefined;

const VIDEO = {
  ...post('mc6b16-watch', ANA, 'mc6b16 the video post\nA second line of its description'),
  content: {
    title: 'mc6b16 the video title',
    text: 'mc6b16 the video post\nA second line of its description',
  },
} as ReturnType<typeof post>;

const PODCAST_ID = 'mc6b16-podcast';

const COLLABORATORS: CollaboratorUser[] = [ANA, LUIS].map((person) => ({
  id: person.id,
  username: person.username ?? '',
  displayName: person.name?.displayName,
}));

type CardLoader = (ids: readonly string[]) => Promise<{
  items: { id: string; title: string; author: string; showUrl: string }[];
  unavailableIds: string[];
}>;

/** The Syra card read; returns the undo. */
function installBatch16StandIns(): () => void {
  const store = syraPodcastCards as unknown as { load: CardLoader };
  const load = store.load;
  store.load = async (ids) => ({
    items: ids.map((id) => ({
      id,
      title: 'mc6b16 the podcast',
      author: 'Ana Ruiz',
      showUrl: `https://syra.fm/podcasts/${id}`,
    })),
    unavailableIds: [],
  });
  return () => {
    store.load = load;
  };
}

/** The rail reads the post the Watch route publishes. */
function WatchRailScene() {
  usePublishWatchDetails(VIDEO, true);
  return <WatchVideoRail />;
}

export function Mc6b16SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const store = useStore();
  const [client] = useState(createBatch4SmokeQueryClient);
  // Installed during the first draw, before any view reads what it stands in for.
  const [restore] = useState(() => {
    const undoBatch4 = installBatch4StandIns(store);
    const undoBatch16 = installBatch16StandIns();
    return () => {
      undoBatch16();
      undoBatch4();
    };
  });
  useEffect(() => restore, [restore]);
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [hidden, setHidden] = useState(false);
  const [selected, setSelected] = useState(COLLABORATORS);

  // A view counts as failed once, however many of its variants throw.
  const onFail = useCallback((name: string) => {
    const view = failedView(name);
    setFailed((previous) => (previous.has(view) ? previous : new Set(previous).add(view)));
  }, []);

  if (hidden) return null;

  return (
    <View
      testID="mc6b16-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <QueryClientProvider client={client}>
        <SmokeSignedIn viewer={SMOKE_VIEWER}>
          <SmokeOxy answers={BATCH4_OXY_ANSWERS}>
            <ScrollView
              contentContainerStyle={{
                paddingTop: insets.top + 12,
                paddingBottom: insets.bottom + 48,
              }}
            >
              <Text style={smokeStyles.title}>Mention components batch 16 smoke (mc6b16)</Text>

              {/* Every view sits on a route of its own: no press here moves the app. */}
              <SmokeRoute pathname="/smoke">
                <Section name="RoomCard" onFail={onFail}>
                  <Variant name="RoomCard" label="live" onFail={onFail}>
                    {toElement(
                      RoomCard({
                        room: {
                          _id: 'mc6b16-room-live',
                          title: 'mc6b16 the live room',
                          status: 'live',
                          topic: 'Design',
                          participants: [ANA.id, LUIS.id],
                          host: ANA.id,
                        },
                        onPress: noop,
                      }),
                    )}
                  </Variant>
                  <Variant name="RoomCard" label="compact, scheduled" onFail={onFail}>
                    {toElement(
                      RoomCard({
                        room: {
                          _id: 'mc6b16-room-later',
                          title: 'mc6b16 the scheduled room',
                          status: 'scheduled',
                          participants: [],
                          host: LUIS.id,
                        },
                        variant: 'compact',
                      }),
                    )}
                  </Variant>
                </Section>

                <Section name="PostPodcastAttachment" onFail={onFail} height={240}>
                  {toElement(
                    PostPodcastAttachment({
                      podcast: { syraPodcastId: PODCAST_ID },
                      width: '100%',
                    }),
                  )}
                </Section>

                <Section name="CollaboratorPicker" onFail={onFail} height={360}>
                  {toElement(
                    CollaboratorPicker({
                      selected,
                      onChange: setSelected,
                      expanded: true,
                      onExpandedChange: noop,
                    }),
                  )}
                </Section>
              </SmokeRoute>

              <SmokeRoute pathname="/watch/[id]" params={{ id: VIDEO.id }}>
                <Section name="WatchVideoDetails" onFail={onFail} height={520}>
                  {toElement(WatchVideoDetails({ post: VIDEO }))}
                </Section>
                <Section name="WatchVideoRail" onFail={onFail} height={520}>
                  <WatchRailScene />
                </Section>
              </SmokeRoute>

              <Text testID="smoke-done" style={smokeStyles.caption}>
                {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
              </Text>

              <Button testID="mc6b16-show-app" onPress={() => setHidden(true)}>
                mc6b16 show app
              </Button>
            </ScrollView>
          </SmokeOxy>
        </SmokeSignedIn>
      </QueryClientProvider>
    </View>
  );
}
