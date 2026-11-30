/**
 * The batch 1 smoke screen (`EXPO_PUBLIC_SMOKE=batch1`, mounted by `app/_layout.tsx`): all 16 of
 * Mention's batch 1 `.bloom` views (`docs/bloom-shipped.txt`) in one scrollable column over the
 * app, so a native tester can check a release Hermes build for crashes without signing in.
 *
 * - Each view comes from the module path the app imports it by, so the bundle compiles the real
 *   `.bloom` modules.
 * - The views draw as a signed-in viewer (`SMOKE_VIEWER`) that exists only on this screen: a
 *   stand-in Oxy runtime whose snapshot is the app's own with that account in it. The app itself
 *   stays signed out; nothing is signed in, and no token exists.
 * - Every query they read is answered from `batch1SmokeFixture`, in this screen's own React Query
 *   client, which never refetches: the screen reads no network.
 * - The plural strings draw both forms: DraftPreview and FollowedByRow twice, count 1 and 3.
 * - A view that throws draws `smoke:FAIL <Name> <message>` in its place and logs the error
 *   (`console.error`, logcat's ReactNativeJS); the rest still draw.
 * - Each view has a `smoke:<Name>` caption; the last line is `smoke:done <drawn>/16`.
 *
 * Smoke only; never merged.
 */
import { Component, type ReactNode, useCallback, useMemo, useState } from 'react';
import { ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { QueryClientProvider } from '@tanstack/react-query';
import { useTheme } from '@oxy.so/bloom/theme';
import { Text } from '@oxy.so/bloom/typography';
import { useAuth } from '@oxy.so/services/ui/client';
import { useOxyRuntime, type OxyRuntime } from '@oxy.so/services/runtime';
import { toElement } from '@oxy.so/bloom-language/core';
import type { VideoFeedTab } from '@/hooks/useVideoFeed';

import { DraftPreview } from '@/components/Compose/DraftPreview.bloom';
import { FollowedByRow } from '@/components/Profile/FollowedByRow.bloom';
import { ProfileMovedNotice } from '@/components/Profile/ProfileMovedNotice.bloom';
import { ProfileWriters } from '@/components/Profile/ProfileWriters.bloom';
import { DeckAddPanel } from '@/components/deck/DeckAddPanel.bloom';
import { LocalCheckoutCardEntry } from '@/components/payments/LocalCheckoutCardEntry.bloom';
import { VideoFeedTabs } from '@/components/videos/VideoFeedTabs.bloom';
import { WhoToFollowWidget } from '@/components/widgets/WhoToFollowWidget.bloom';
import { InterestsSettingsScreen } from '@/components/settings/pages/interests.bloom';
import { OnlineStatusScreen } from '@/components/settings/pages/privacy/online-status.bloom';
import { AvailableProfileVisibilityScreen } from '@/components/settings/pages/privacy/profile-visibility.bloom';
import { HideCountsScreen } from '@/components/settings/pages/privacy/hide-counts.bloom';
import { TagsMentionsScreen } from '@/components/settings/pages/privacy/tags-mentions.bloom';
import { DeckSettingsPage } from '@/components/settings/pages/deck.bloom';
import { ExternalMediaSettingsScreen } from '@/components/settings/pages/external-media.bloom';
import { ThreadSortGroup } from '@/components/settings/ThreadSortGroup.bloom';

import {
  SMOKE_CHANNEL_ID,
  SMOKE_MOVED_TO,
  SMOKE_VIEWER,
  createSmokeQueryClient,
  smokeDraft,
  smokeFollowedByProfile,
} from './batch1SmokeFixture';
import { OxyRuntimeHandleProvider } from './smokeRuntimeHandle';

export const SMOKE_VIEW_COUNT = 16;

const noop = () => undefined;

// ---------------------------------------------------------------------------------------------
// The stand-in sign-in.

/** The app's runtime, its snapshot carrying `SMOKE_VIEWER` with a usable private API. */
function signedInRuntime(real: OxyRuntime): OxyRuntime {
  let last: {
    from: ReturnType<OxyRuntime['getSnapshot']>;
    to: ReturnType<OxyRuntime['getSnapshot']>;
  } | null = null;
  return {
    ...real,
    getSnapshot() {
      const from = real.getSnapshot();
      if (last?.from !== from) {
        last = {
          from,
          to: {
            ...from,
            status: 'authenticated',
            account: SMOKE_VIEWER,
            principal: SMOKE_VIEWER,
            authResolved: true,
            isLoading: false,
            tokenReady: true,
            hasAccessToken: true,
            error: null,
          },
        };
      }
      return last.to;
    },
    getAccountSessionIdentity() {
      return { ...real.getAccountSessionIdentity(), accountId: SMOKE_VIEWER.id };
    },
  };
}

function SmokeSignedIn({ children }: { children: ReactNode }) {
  const real = useOxyRuntime();
  const runtime = useMemo(() => signedInRuntime(real), [real]);
  return <OxyRuntimeHandleProvider value={runtime}>{children}</OxyRuntimeHandleProvider>;
}

/** Says so when the stand-in did not reach `useAuth()` (another copy of the SDK's context). */
function SignInProbe() {
  const { user, canUsePrivateApi } = useAuth();
  if (user?.id === SMOKE_VIEWER.id && canUsePrivateApi) return null;
  const message = 'smoke:WARN stand-in sign-in not applied; settings pages draw signed out';
  console.error(message);
  return <Text style={styles.fail}>{message}</Text>;
}

// ---------------------------------------------------------------------------------------------
// One view: caption, error boundary.

interface BoundaryProps {
  name: string;
  onFail: (name: string) => void;
  children: ReactNode;
}

class SmokeBoundary extends Component<BoundaryProps, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: unknown) {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: unknown, info: { componentStack?: string | null }) {
    console.error(
      `smoke:FAIL ${this.props.name}`,
      error instanceof Error ? (error.stack ?? error.message) : error,
      info.componentStack ?? '',
    );
    this.props.onFail(this.props.name);
  }

  render() {
    const { error } = this.state;
    if (error) {
      return (
        <Text testID={`smoke-fail-${this.props.name}`} style={styles.fail}>
          {`smoke:FAIL ${this.props.name} ${error.message}`}
        </Text>
      );
    }
    return this.props.children;
  }
}

interface SectionProps {
  name: string;
  onFail: (name: string) => void;
  /** Fixed height for a view that fills its parent (`flex: 1`), which a scroll column has not. */
  height?: number;
  children: ReactNode;
}

function Section({ name, onFail, height, children }: SectionProps) {
  return (
    <View style={styles.section} testID={`smoke-section-${name}`}>
      <Text testID={`smoke-caption-${name}`} style={styles.caption}>{`smoke:${name}`}</Text>
      <View style={height ? { height } : undefined}>
        <SmokeBoundary name={name} onFail={onFail}>
          {children}
        </SmokeBoundary>
      </View>
    </View>
  );
}

/** A labelled variant inside a section, with its own boundary (so one form failing shows). */
function Variant({ name, label, onFail, height, children }: SectionProps & { label: string }) {
  return (
    <View style={styles.variant}>
      <Text style={styles.variantLabel}>{label}</Text>
      <View style={height ? { height } : undefined}>
        <SmokeBoundary name={`${name}(${label})`} onFail={onFail}>
          {children}
        </SmokeBoundary>
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------------------------
// The screen.

export function Batch1SmokeEntry() {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const [client] = useState(createSmokeQueryClient);
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const [videoTab, setVideoTab] = useState<VideoFeedTab>('videos');

  // A view counts as failed once, however many of its variants throw.
  const onFail = useCallback((name: string) => {
    const view = name.replace(/\(.*\)$/, '');
    setFailed((previous) => (previous.has(view) ? previous : new Set(previous).add(view)));
  }, []);

  return (
    <View
      testID="batch1-smoke"
      style={[StyleSheet.absoluteFill, { backgroundColor: theme.colors.background }]}
    >
      <QueryClientProvider client={client}>
        <SmokeSignedIn>
          <ScrollView
            contentContainerStyle={{
              paddingTop: insets.top + 8,
              paddingBottom: insets.bottom + 48,
            }}
          >
            <Text style={styles.title}>Bloom batch 1 smoke</Text>
            <SignInProbe />

            <Section name="DraftPreview" onFail={onFail}>
              <Variant name="DraftPreview" label="count 1" onFail={onFail} height={420}>
                {toElement(DraftPreview({ draft: smokeDraft(1), onBack: noop, onEdit: noop }))}
              </Variant>
              <Variant name="DraftPreview" label="count 3" onFail={onFail} height={420}>
                {toElement(DraftPreview({ draft: smokeDraft(3), onBack: noop, onEdit: noop }))}
              </Variant>
            </Section>

            <Section name="FollowedByRow" onFail={onFail}>
              <Variant name="FollowedByRow" label="count 1" onFail={onFail}>
                {toElement(FollowedByRow(smokeFollowedByProfile(3)))}
              </Variant>
              <Variant name="FollowedByRow" label="count 3" onFail={onFail}>
                {toElement(FollowedByRow(smokeFollowedByProfile(5)))}
              </Variant>
            </Section>

            <Section name="ProfileMovedNotice" onFail={onFail}>
              {toElement(ProfileMovedNotice({ movedTo: SMOKE_MOVED_TO }))}
            </Section>

            <Section name="ProfileWriters" onFail={onFail}>
              {toElement(ProfileWriters({ channelOxyUserId: SMOKE_CHANNEL_ID }))}
            </Section>

            <Section name="DeckAddPanel" onFail={onFail}>
              {toElement(DeckAddPanel())}
            </Section>

            <Section name="LocalCheckoutCardEntry" onFail={onFail}>
              {toElement(LocalCheckoutCardEntry({ card: undefined, onCard: noop, onDone: noop }))}
            </Section>

            <Section name="VideoFeedTabs" onFail={onFail}>
              {/* The tabs draw white on the reel's black. */}
              <View style={styles.reel}>
                {toElement(VideoFeedTabs({ value: videoTab, onValueChange: setVideoTab }))}
              </View>
            </Section>

            <Section name="WhoToFollowWidget" onFail={onFail}>
              {toElement(WhoToFollowWidget())}
            </Section>

            <Section name="interests" onFail={onFail}>
              {toElement(InterestsSettingsScreen())}
            </Section>

            <Section name="online-status" onFail={onFail}>
              {toElement(OnlineStatusScreen())}
            </Section>

            <Section name="profile-visibility" onFail={onFail}>
              {toElement(AvailableProfileVisibilityScreen())}
            </Section>

            <Section name="hide-counts" onFail={onFail}>
              {toElement(HideCountsScreen())}
            </Section>

            <Section name="tags-mentions" onFail={onFail}>
              {toElement(TagsMentionsScreen())}
            </Section>

            <Section name="deck" onFail={onFail}>
              {toElement(DeckSettingsPage())}
            </Section>

            <Section name="external-media" onFail={onFail}>
              {toElement(ExternalMediaSettingsScreen())}
            </Section>

            <Section name="ThreadSortGroup" onFail={onFail}>
              {toElement(ThreadSortGroup({ title: 'Sort replies' }))}
            </Section>

            <Text testID="smoke-done" style={styles.caption}>
              {`smoke:done ${SMOKE_VIEW_COUNT - failed.size}/${SMOKE_VIEW_COUNT}`}
            </Text>
          </ScrollView>
        </SmokeSignedIn>
      </QueryClientProvider>
    </View>
  );
}

const styles = StyleSheet.create({
  title: { fontSize: 20, fontWeight: '700', paddingHorizontal: 16, paddingBottom: 8 },
  section: { paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  caption: { fontFamily: 'monospace', fontSize: 13, paddingHorizontal: 16, paddingBottom: 6 },
  variant: { paddingTop: 4 },
  variantLabel: { fontSize: 12, opacity: 0.7, paddingHorizontal: 16, paddingBottom: 4 },
  fail: { color: '#dc2626', fontFamily: 'monospace', fontSize: 13, paddingHorizontal: 16 },
  reel: { backgroundColor: '#000000', paddingVertical: 8 },
});
