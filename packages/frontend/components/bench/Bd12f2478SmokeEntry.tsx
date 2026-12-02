/**
 * Smoke screen for the feeds' session store (#2478), `EXPO_PUBLIC_SMOKE=bd12f2478`: the `.bloom`
 * `FeedSessionStore` (MentionFeedSession) as the native feed drives it, signed out, on fixture
 * feeds only (nothing reaches the network). The screen, by itself:
 *
 * - Remount: a feed reports an offset as it scrolls, unmounts (a post was opened) and mounts again:
 *   it starts from that offset; another feed starts from 0; a negative offset is kept as 0.
 * - OwnPost: the viewer publishes (`advanceLocalPostRevision`, as `publishNewLocalPost` does): the
 *   mounted feed brings the top into view once, through the app's `useRevealOwnNewPost`, and its
 *   offset is 0; mounted again, it does not answer the same post twice.
 * - AccountSwitch: a new viewer (`clearFeedScrollOffsets`) starts every feed from 0.
 *
 * Each case draws `smoke:FeedSession(<case>) ok` or `smoke:FAIL FeedSession(<case>) <why>`; the
 * last line is `smoke:done <passed>/3`. No outbound links. Smoke only, never merged.
 */
import { useCallback, useEffect, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';

import { useRevealOwnNewPost } from '@/hooks/useRevealOwnNewPost';
import {
  advanceLocalPostRevision,
  clearFeedScrollOffsets,
  getFeedScrollOffset,
  getLocalPostRevision,
  setFeedScrollOffset,
} from '@/stores/feedScrollStore';

export const SMOKE_VIEW_COUNT = 3;

const FEED_A = JSON.stringify(['anon', 'bd12-smoke-a', '', {}]);
const FEED_B = JSON.stringify(['anon', 'bd12-smoke-b', '', {}]);

const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** What each mounted feed started from, and how many times it brought its top into view. */
const startedFrom = new Map<string, number>();
const reveals = new Map<string, number>();

/** A fixture feed on screen: starts from its remembered offset, answers the viewer's new post. */
function FixtureFeed({ feedKey }: { feedKey: string }) {
  const [start] = useState(() => getFeedScrollOffset(feedKey));
  useEffect(() => {
    startedFrom.set(feedKey, start);
  }, [feedKey, start]);
  const scrollToTop = useCallback(() => {
    setFeedScrollOffset(feedKey, 0);
    reveals.set(feedKey, (reveals.get(feedKey) ?? 0) + 1);
  }, [feedKey]);
  useRevealOwnNewPost({ feedKey, enabled: true, scrollToTop });
  return <Text style={styles.state}>{`feed ${JSON.parse(feedKey)[1]} started at ${start}`}</Text>;
}

type Outcome = 'ok' | `fail ${string}`;
type Mount = (keys: readonly string[]) => Promise<void>;

async function runRemount(mount: Mount): Promise<Outcome> {
  await mount([FEED_A]);
  // Feed.native's scroll reporting.
  setFeedScrollOffset(FEED_A, 1200);
  await mount([]); // a post was opened
  await mount([FEED_A, FEED_B]); // and closed
  if (startedFrom.get(FEED_A) !== 1200) {
    return `fail the feed came back at ${startedFrom.get(FEED_A)}, not 1200`;
  }
  if (startedFrom.get(FEED_B) !== 0) {
    return `fail another feed started at ${startedFrom.get(FEED_B)}`;
  }
  setFeedScrollOffset(FEED_B, -5);
  if (getFeedScrollOffset(FEED_B) !== 0) return 'fail a negative offset was kept';
  return 'ok';
}

async function runOwnPost(mount: Mount): Promise<Outcome> {
  setFeedScrollOffset(FEED_A, 900);
  await mount([FEED_A]);
  const revealsBefore = reveals.get(FEED_A) ?? 0;
  const revisionBefore = getLocalPostRevision();
  advanceLocalPostRevision();
  await later(100); // the hook answers a frame later
  if (getLocalPostRevision() !== revisionBefore + 1) return 'fail the revision did not move';
  if ((reveals.get(FEED_A) ?? 0) !== revealsBefore + 1) {
    return `fail the feed brought its top into view ${(reveals.get(FEED_A) ?? 0) - revealsBefore} times`;
  }
  if (getFeedScrollOffset(FEED_A) !== 0) return 'fail the feed did not keep its top';
  await mount([]);
  await mount([FEED_A]);
  await later(100);
  if ((reveals.get(FEED_A) ?? 0) !== revealsBefore + 1) {
    return 'fail a remounted feed answered the same post again';
  }
  return 'ok';
}

async function runAccountSwitch(mount: Mount): Promise<Outcome> {
  setFeedScrollOffset(FEED_A, 700);
  setFeedScrollOffset(FEED_B, 300);
  await mount([]);
  clearFeedScrollOffsets();
  await mount([FEED_A, FEED_B]);
  if (startedFrom.get(FEED_A) !== 0 || startedFrom.get(FEED_B) !== 0) {
    return `fail a new viewer's feeds started at ${startedFrom.get(FEED_A)} and ${startedFrom.get(FEED_B)}`;
  }
  return 'ok';
}

export function Bd12f2478SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [outcomes, setOutcomes] = useState<Readonly<Record<string, Outcome>>>({});
  const [feeds, setFeeds] = useState<{ keys: readonly string[]; generation: number }>({
    keys: [],
    generation: 0,
  });
  const [hidden, setHidden] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const fail = (error: unknown): Outcome =>
      `fail ${error instanceof Error ? error.message : String(error)}`;
    const mount: Mount = async (keys) => {
      setFeeds((previous) => ({ keys, generation: previous.generation + 1 }));
      await later(50);
    };
    const run = async () => {
      clearFeedScrollOffsets();
      const cases: [string, (m: Mount) => Promise<Outcome>][] = [
        ['FeedSession(Remount)', runRemount],
        ['FeedSession(OwnPost)', runOwnPost],
        ['FeedSession(AccountSwitch)', runAccountSwitch],
      ];
      for (const [name, body] of cases) {
        const outcome = await body(mount).catch(fail);
        if (cancelled) return;
        setOutcomes((previous) => ({ ...previous, [name]: outcome }));
      }
      await mount([]);
    };
    void run();
    return () => {
      cancelled = true;
      clearFeedScrollOffsets();
    };
  }, []);

  if (hidden) return null;
  const names = ['FeedSession(Remount)', 'FeedSession(OwnPost)', 'FeedSession(AccountSwitch)'];
  const finished = names.filter((name) => outcomes[name] !== undefined).length;
  const passed = names.filter((name) => outcomes[name] === 'ok').length;

  return (
    <View
      testID="bd12f2478-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <ScrollView
        contentContainerStyle={{ paddingTop: insets.top + 12, paddingBottom: insets.bottom + 48 }}
      >
        <Text style={styles.title}>Mention feed-session store smoke (bd12f2478)</Text>
        {feeds.keys.map((key) => (
          <FixtureFeed key={`${feeds.generation}:${key}`} feedKey={key} />
        ))}
        {names.map((name) => {
          const outcome = outcomes[name];
          return (
            <View key={name} style={styles.section}>
              <Text style={styles.caption}>
                {outcome === undefined
                  ? `smoke:${name} running`
                  : outcome === 'ok'
                    ? `smoke:${name} ok`
                    : `smoke:FAIL ${name} ${outcome.slice(5)}`}
              </Text>
            </View>
          );
        })}
        {finished === SMOKE_VIEW_COUNT ? (
          <Text testID="smoke-done" style={styles.caption}>
            {`smoke:done ${passed}/${SMOKE_VIEW_COUNT}`}
          </Text>
        ) : null}
        <Button testID="bd12f2478-show-app" onPress={() => setHidden(true)}>
          bd12f2478 show app
        </Button>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 20, fontWeight: '700', paddingHorizontal: 16, paddingBottom: 8 },
  section: { paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  caption: { fontFamily: 'monospace', fontSize: 13, paddingHorizontal: 16, paddingBottom: 6 },
  state: { fontSize: 15, paddingHorizontal: 16 },
});
