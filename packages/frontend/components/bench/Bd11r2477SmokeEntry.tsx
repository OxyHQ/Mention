/**
 * Smoke screen for the reader-state store (#2477), `EXPO_PUBLIC_SMOKE=bd11r2477`: the `.bloom`
 * `ReaderStateStore` through the facade calls the feed's rows make, signed out, on fixture post
 * ids only (nothing reaches the network). For each thing a reader does to a post or a card, the
 * screen, by itself:
 *
 * 1. draws a row on a post that reads "off";
 * 2. does it, with the row's own write (PostItem's content-warning toggle, useExpandableText's
 *    expand, usePostLanguage's landed translation, an interstitial's dismiss): the row reads "on";
 * 3. scrolls away and back as FlashList does (the same row recycled to another post, which reads
 *    "off", then back): "on" holds;
 * 4. scrolls away and back as the web feed does (the row unmounted, then a new one): its first
 *    read is "on".
 *
 * Each case draws `smoke:ReaderState(<what>) ok` or `smoke:FAIL ReaderState(<what>) <why>`; the
 * last line is `smoke:done <passed>/4`. No outbound links. Smoke only, never merged.
 */
import { Component, type ReactNode, useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';

import {
  currentReaderEpoch,
  dismissInterstitialItem,
  patchPostReader,
  patchPostTranslation,
  resetReaderState,
  useDismissedInterstitialItems,
  usePostReader,
} from '@/stores/readerStateStore';

export const SMOKE_VIEW_COUNT = 4;

const TRANSLATED = 'Hola, esto es una prueba.';

interface ReaderCase {
  name: string;
  /** What the row shows, on or off. */
  useRead: (id: string) => boolean;
  /** The row's own write. */
  write: (id: string) => void;
  shown: (on: boolean) => string;
}

const CASES: readonly ReaderCase[] = [
  {
    name: 'ContentWarning',
    useRead: (id) => usePostReader(id, (entry) => entry.contentWarningOpen === true),
    // PostItem's reveal.
    write: (id) =>
      patchPostReader(id, (entry) => ({ ...entry, contentWarningOpen: !entry.contentWarningOpen })),
    shown: (on) => (on ? 'warning revealed: the post shows' : 'content warning: hidden'),
  },
  {
    name: 'LongPost',
    useRead: (id) => usePostReader(id, (entry) => entry.textExpanded === true),
    // useExpandableText's "Show more".
    write: (id) =>
      patchPostReader(id, (entry) => ({ ...entry, textExpanded: !entry.textExpanded })),
    shown: (on) => (on ? 'long post: expanded' : 'long post: truncated'),
  },
  {
    name: 'Translation',
    useRead: (id) =>
      usePostReader(
        id,
        (entry) =>
          entry.translation?.selectedTag === 'es' &&
          entry.translation.fetchedBodies.es === TRANSLATED,
      ),
    // usePostLanguage's landed translation, under the epoch it started in.
    write: (id) => {
      const epoch = currentReaderEpoch();
      patchPostTranslation(id, () => ({ isTranslating: true }), epoch);
      patchPostTranslation(
        id,
        (previous) => ({
          fetchedBodies: { ...previous.fetchedBodies, es: TRANSLATED },
          selectedTag: 'es',
          isTranslating: false,
        }),
        epoch,
      );
    },
    shown: (on) => (on ? `translation: ${TRANSLATED}` : 'translation: original'),
  },
  {
    name: 'Interstitial',
    useRead: (id) => useDismissedInterstitialItems('suggestedUsers').has(id),
    // SuggestedUsersInterstitial's dismiss.
    write: (id) => dismissInterstitialItem('suggestedUsers', id),
    shown: (on) => (on ? 'suggestion card: dismissed' : 'suggestion card: shown'),
  },
];

const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

interface Reading {
  mount: number;
  id: string;
  on: boolean;
  firstOfMount: boolean;
}

let mountCount = 0;

/** One feed row on `id`; tells the script what it reads after every render. */
function Row({
  kase,
  id,
  report,
}: {
  kase: ReaderCase;
  id: string;
  report: (reading: Reading) => void;
}) {
  const on = kase.useRead(id);
  const [mount] = useState(() => {
    mountCount += 1;
    return mountCount;
  });
  const first = useRef(true);
  useEffect(() => {
    report({ mount, id, on, firstOfMount: first.current });
    first.current = false;
  });
  return (
    <View style={styles.row}>
      <Text style={styles.label}>{id}</Text>
      <Text style={styles.state}>{kase.shown(on)}</Text>
    </View>
  );
}

type Outcome = 'ok' | `fail ${string}`;

function ReaderCaseRun({ kase, onDone }: { kase: ReaderCase; onDone: (outcome: Outcome) => void }) {
  const post = `bd11-smoke-${kase.name}-post`;
  const other = `bd11-smoke-${kase.name}-other`;
  const [id, setId] = useState(post);
  const [present, setPresent] = useState(true);
  const last = useRef<Reading | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the script runs once
  useEffect(() => {
    let cancelled = false;
    const sees = async (check: (reading: Reading) => boolean) => {
      for (let i = 0; i < 200 && !cancelled; i += 1) {
        if (last.current && check(last.current)) return true;
        await later(10);
      }
      return false;
    };
    const run = async (): Promise<Outcome> => {
      if (!(await sees((r) => r.id === post && !r.on))) return 'fail the row did not start "off"';
      kase.write(post);
      if (!(await sees((r) => r.id === post && r.on))) return 'fail the row did not turn "on"';
      const recycled = (last.current as Reading).mount;
      setId(other);
      if (!(await sees((r) => r.id === other))) return 'fail the row was not recycled';
      if ((last.current as Reading).on) return 'fail the recycled row carried it to another post';
      setId(post);
      if (!(await sees((r) => r.id === post && r.mount === recycled))) {
        return 'fail the recycled row did not come back';
      }
      if (!(last.current as Reading).on)
        return 'fail it did not hold when the recycled row came back';
      setPresent(false);
      await later(50);
      setPresent(true);
      if (!(await sees((r) => r.mount !== recycled && r.firstOfMount))) {
        return 'fail no new row after scrolling back';
      }
      if (!(last.current as Reading).on) return 'fail it did not hold in a new row';
      return 'ok';
    };
    run().then(
      (outcome) => {
        if (!cancelled) onDone(outcome);
      },
      (error: unknown) => {
        if (!cancelled) onDone(`fail ${error instanceof Error ? error.message : String(error)}`);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  return present ? (
    <Row
      kase={kase}
      id={id}
      report={(reading) => {
        last.current = reading;
      }}
    />
  ) : (
    <Text style={styles.state}>scrolled away</Text>
  );
}

class Boundary extends Component<{ name: string; children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null };
  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
  componentDidCatch(error: unknown) {
    console.error(`smoke:FAIL ${this.props.name}`, error);
  }
  render() {
    if (this.state.error) {
      return <Text style={styles.fail}>{`smoke:FAIL ${this.props.name} ${this.state.error}`}</Text>;
    }
    return this.props.children;
  }
}

export function Bd11r2477SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [restore] = useState(() => {
    resetReaderState();
    return () => resetReaderState();
  });
  useEffect(() => restore, [restore]);
  const [outcomes, setOutcomes] = useState<Readonly<Record<string, Outcome>>>({});
  const [hidden, setHidden] = useState(false);

  if (hidden) return null;
  const finished = Object.keys(outcomes).length;
  const passed = Object.values(outcomes).filter((outcome) => outcome === 'ok').length;
  // One case at a time, in order: the next starts when the one before it is done.
  const active = CASES.slice(0, finished + 1);

  return (
    <View
      testID="bd11r2477-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <ScrollView
        contentContainerStyle={{ paddingTop: insets.top + 12, paddingBottom: insets.bottom + 48 }}
      >
        <Text style={styles.title}>Mention reader-state store smoke (bd11r2477)</Text>
        {active.map((kase) => {
          const name = `ReaderState(${kase.name})`;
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
              <Boundary name={name}>
                <ReaderCaseRun
                  kase={kase}
                  onDone={(result) => setOutcomes((previous) => ({ ...previous, [name]: result }))}
                />
              </Boundary>
            </View>
          );
        })}
        {finished === SMOKE_VIEW_COUNT ? (
          <Text testID="smoke-done" style={styles.caption}>
            {`smoke:done ${passed}/${SMOKE_VIEW_COUNT}`}
          </Text>
        ) : null}
        <Button testID="bd11r2477-show-app" onPress={() => setHidden(true)}>
          bd11r2477 show app
        </Button>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 20, fontWeight: '700', paddingHorizontal: 16, paddingBottom: 8 },
  section: { paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  caption: { fontFamily: 'monospace', fontSize: 13, paddingHorizontal: 16, paddingBottom: 6 },
  row: { gap: 4, paddingHorizontal: 16 },
  label: { fontSize: 12, opacity: 0.6 },
  state: { fontSize: 15, paddingHorizontal: 16 },
  fail: { color: '#dc2626', fontFamily: 'monospace', fontSize: 13, paddingHorizontal: 16 },
});
