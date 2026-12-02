/**
 * Smoke screen for the entity-follow store (#2463), `EXPO_PUBLIC_SMOKE=bd11e2463`: the
 * `.bloom` `EntityFollowStore` as the app's follow button drives it, signed out, on fixture data
 * (the store's three server calls answer from a map here; nothing reaches the network). For each
 * entity kind the store serves (a topic, i.e. a hashtag, and a list) the screen, by itself:
 *
 * 1. draws `EntityFollowButton` and a probe on `useFollowEntity`, whose first read is the fixture's
 *    "not following";
 * 2. follows through the hook's `toggle` (what the button's press calls);
 * 3. goes away (unmounts both) and returns: the new hook reads "following" on its first render,
 *    and the store did not ask the server again;
 * 4. unfollows, goes away and returns: "not following" holds the same way.
 *
 * Each case draws `smoke:EntityFollow(<kind>) ok` or `smoke:FAIL EntityFollow(<kind>) <why>`; the
 * last line is `smoke:done <passed>/2`. No outbound links. Smoke only, never merged.
 */
import { Component, type ReactNode, useEffect, useRef, useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Button } from '@oxy.so/bloom/button';
import { useTheme } from '@oxy.so/bloom/theme';

import { EntityFollowButton } from '@/components/EntityFollowButton';
import { useFollowEntity } from '@/hooks/useFollowEntity';
import type { EntityFollowType } from '@/services/entityFollowService';
import { EntityFollowStore$$shared as store } from '@/Sources/MentionFollows/EntityFollowStore.bloom';
import { useEntityFollowStore } from '@/stores/entityFollowStore';

export const SMOKE_VIEW_COUNT = 2;

const CASES: readonly { type: EntityFollowType; id: string; label: string }[] = [
  { type: 'hashtag', id: 'bd11-smoke-topic', label: '#bloomsmoke' },
  { type: 'list', id: 'bd11-smoke-list', label: 'Smoke list' },
];

/** The fixture server: what each entity's follow state is, and how often the store read it. */
interface FixtureServer {
  following: Map<string, boolean>;
  reads: Map<string, number>;
}

const key = (type: EntityFollowType, id: string) => `${type}:${id}`;
const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Points the store's server calls at `server`; returns what puts the app's own back. */
function installFixture(server: FixtureServer): () => void {
  const saved = { readStatus: store.readStatus, follow: store.follow, unfollow: store.unfollow };
  store.readStatus = async (type, id) => {
    const k = key(type, id);
    server.reads.set(k, (server.reads.get(k) ?? 0) + 1);
    await later(20);
    return server.following.get(k) ?? false;
  };
  store.follow = async (type, id) => {
    await later(20);
    server.following.set(key(type, id), true);
  };
  store.unfollow = async (type, id) => {
    await later(20);
    server.following.set(key(type, id), false);
  };
  useEntityFollowStore.getState().reset();
  return () => {
    store.readStatus = saved.readStatus;
    store.follow = saved.follow;
    store.unfollow = saved.unfollow;
    useEntityFollowStore.getState().reset();
  };
}

interface ProbeProps {
  type: EntityFollowType;
  id: string;
  label: string;
  onMount: (firstRead: boolean, toggle: () => Promise<void>) => void;
}

/** The button and the hook it reads; reports the hook's first answer when it mounts. */
function Probe({ type, id, label, onMount }: ProbeProps) {
  const { isFollowing, isLoading, toggle } = useFollowEntity(type, id);
  const first = useRef(isFollowing);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reports the first render once
  useEffect(() => onMount(first.current, toggle), []);
  return (
    <View style={styles.row}>
      <Text style={styles.label}>{label}</Text>
      <EntityFollowButton entityType={type} entityId={id} size="sm" />
      <Text style={styles.state}>
        {isLoading ? 'loading' : isFollowing ? 'following' : 'not following'}
      </Text>
    </View>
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

type Outcome = 'ok' | `fail ${string}`;

/** One entity kind's follow, away, return, unfollow, away, return. */
function FollowCase({
  type,
  id,
  label,
  onDone,
}: {
  type: EntityFollowType;
  id: string;
  label: string;
  onDone: (outcome: Outcome) => void;
}) {
  const [present, setPresent] = useState(true);
  const mounts = useRef<{ firstRead: boolean; toggle: () => Promise<void> }[]>([]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: the script runs once
  useEffect(() => {
    let cancelled = false;
    const k = key(type, id);
    const stored = () => useEntityFollowStore.getState().following[k];
    const waitFor = async (check: () => boolean) => {
      for (let i = 0; i < 200 && !cancelled; i += 1) {
        if (check()) return true;
        await later(10);
      }
      return false;
    };
    const awayAndBack = async () => {
      const before = mounts.current.length;
      setPresent(false);
      await later(50);
      setPresent(true);
      return waitFor(() => mounts.current.length > before);
    };
    const run = async (): Promise<Outcome> => {
      if (!(await waitFor(() => mounts.current.length > 0 && stored() !== undefined))) {
        return 'fail the first read never came';
      }
      if (stored() !== false) return 'fail the first read is not "not following"';
      await mounts.current[mounts.current.length - 1].toggle();
      if (stored() !== true || server.following.get(k) !== true) return 'fail follow';
      if (!(await awayAndBack())) return 'fail did not return after follow';
      if (mounts.current[mounts.current.length - 1].firstRead !== true) {
        return 'fail "following" did not hold after back-and-return';
      }
      await mounts.current[mounts.current.length - 1].toggle();
      if (stored() !== false || server.following.get(k) !== false) return 'fail unfollow';
      if (!(await awayAndBack())) return 'fail did not return after unfollow';
      if (mounts.current[mounts.current.length - 1].firstRead !== false) {
        return 'fail "not following" did not hold after back-and-return';
      }
      if (server.reads.get(k) !== 1)
        return `fail the store read the server ${server.reads.get(k)} times`;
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
    <Probe
      type={type}
      id={id}
      label={label}
      onMount={(firstRead, toggle) => {
        mounts.current.push({ firstRead, toggle });
      }}
    />
  ) : (
    <Text style={styles.state}>away</Text>
  );
}

/** The fixture server the store talks to while the screen is up. */
const server: FixtureServer = { following: new Map(), reads: new Map() };

export function Bd11e2463SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [restore] = useState(() => installFixture(server));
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
      testID="bd11e2463-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <ScrollView
        contentContainerStyle={{ paddingTop: insets.top + 12, paddingBottom: insets.bottom + 48 }}
      >
        <Text style={styles.title}>Mention entity-follow store smoke (bd11e2463)</Text>
        {active.map(({ type, id, label }) => {
          const name = `EntityFollow(${type})`;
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
                <FollowCase
                  type={type}
                  id={id}
                  label={label}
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
        <Button testID="bd11e2463-show-app" onPress={() => setHidden(true)}>
          bd11e2463 show app
        </Button>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 20, fontWeight: '700', paddingHorizontal: 16, paddingBottom: 8 },
  section: { paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  caption: { fontFamily: 'monospace', fontSize: 13, paddingHorizontal: 16, paddingBottom: 6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16 },
  label: { fontSize: 15 },
  state: { fontSize: 13, opacity: 0.7, paddingHorizontal: 16 },
  fail: { color: '#dc2626', fontFamily: 'monospace', fontSize: 13, paddingHorizontal: 16 },
});
