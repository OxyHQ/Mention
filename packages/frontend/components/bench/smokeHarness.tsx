/**
 * The pieces every Bloom smoke screen (`Batch1SmokeEntry`, `Batch2SmokeEntry`) draws its views
 * with: the stand-in sign-in, a caption and error boundary per view, and the failure tally behind
 * the `smoke:done` line.
 *
 * - `SmokeSignedIn` draws its children as a signed-in viewer that exists only on the smoke
 *   screen: a stand-in Oxy runtime whose snapshot is the app's own with that account in it. The
 *   app itself stays signed out; nothing is signed in, and no token exists.
 * - A view that throws draws `smoke:FAIL <Name> <message>` in its place and logs the error
 *   (`console.error`, logcat's ReactNativeJS); the rest still draw.
 *
 * Smoke only (`EXPO_PUBLIC_SMOKE=batch1|batch2`); never merged.
 */
import { Component, type ReactNode, useCallback, useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import type { User } from '@oxy.so/core';
import { Text } from '@oxy.so/bloom/typography';
import { useAuth } from '@oxy.so/services/ui/client';
import { useOxyRuntime, type OxyRuntime } from '@oxy.so/services/runtime';
import { OxyRuntimeHandleProvider } from './smokeRuntimeHandle';

// ---------------------------------------------------------------------------------------------
// The stand-in sign-in.

/** The app's runtime, its snapshot carrying `viewer` with a usable private API. */
function signedInRuntime(real: OxyRuntime, viewer: User): OxyRuntime {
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
            account: viewer,
            principal: viewer,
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
      return { ...real.getAccountSessionIdentity(), accountId: viewer.id };
    },
  };
}

export function SmokeSignedIn({ viewer, children }: { viewer: User; children: ReactNode }) {
  const real = useOxyRuntime();
  const runtime = useMemo(() => signedInRuntime(real, viewer), [real, viewer]);
  return <OxyRuntimeHandleProvider value={runtime}>{children}</OxyRuntimeHandleProvider>;
}

/** Says so when the stand-in did not reach `useAuth()` (another copy of the SDK's context). */
export function SignInProbe({ viewer }: { viewer: User }) {
  const { user, canUsePrivateApi } = useAuth();
  if (user?.id === viewer.id && canUsePrivateApi) return null;
  const message = 'smoke:WARN stand-in sign-in not applied; signed-in views draw signed out';
  console.error(message);
  return <Text style={smokeStyles.fail}>{message}</Text>;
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
        <Text testID={`smoke-fail-${this.props.name}`} style={smokeStyles.fail}>
          {`smoke:FAIL ${this.props.name} ${error.message}`}
        </Text>
      );
    }
    return this.props.children;
  }
}

export interface SectionProps {
  name: string;
  onFail: (name: string) => void;
  /** Fixed height for a view that fills its parent (`flex: 1`), which a scroll column has not. */
  height?: number;
  children: ReactNode;
}

export function Section({ name, onFail, height, children }: SectionProps) {
  return (
    <View style={smokeStyles.section} testID={`smoke-section-${name}`}>
      <Text testID={`smoke-caption-${name}`} style={smokeStyles.caption}>{`smoke:${name}`}</Text>
      <View style={height ? { height } : undefined}>
        <SmokeBoundary name={name} onFail={onFail}>
          {children}
        </SmokeBoundary>
      </View>
    </View>
  );
}

/** A labelled variant inside a section, with its own boundary (so one form failing shows). */
export function Variant({
  name,
  label,
  onFail,
  height,
  children,
}: SectionProps & { label: string }) {
  return (
    <View style={smokeStyles.variant}>
      <Text style={smokeStyles.variantLabel}>{label}</Text>
      <View style={height ? { height } : undefined}>
        <SmokeBoundary name={`${name}(${label})`} onFail={onFail}>
          {children}
        </SmokeBoundary>
      </View>
    </View>
  );
}

// ---------------------------------------------------------------------------------------------
// The tally.

/** The views that failed; a view counts once, however many of its variants throw. */
export function useSmokeFailures() {
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const onFail = useCallback((name: string) => {
    const view = name.replace(/\(.*\)$/, '');
    setFailed((previous) => (previous.has(view) ? previous : new Set(previous).add(view)));
  }, []);
  return { failed, onFail };
}

/** The screen's last line: `smoke:done <drawn>/<total>`. */
export function SmokeDone({ total, failed }: { total: number; failed: ReadonlySet<string> }) {
  return (
    <Text testID="smoke-done" style={smokeStyles.caption}>
      {`smoke:done ${total - failed.size}/${total}`}
    </Text>
  );
}

export const smokeStyles = StyleSheet.create({
  title: { fontSize: 20, fontWeight: '700', paddingHorizontal: 16, paddingBottom: 8 },
  section: { paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  caption: { fontFamily: 'monospace', fontSize: 13, paddingHorizontal: 16, paddingBottom: 6 },
  variant: { paddingTop: 4 },
  variantLabel: { fontSize: 12, opacity: 0.7, paddingHorizontal: 16, paddingBottom: 4 },
  fail: { color: '#dc2626', fontFamily: 'monospace', fontSize: 13, paddingHorizontal: 16 },
});
