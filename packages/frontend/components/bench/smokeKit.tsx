/**
 * What every batch smoke screen (`Batch<N>SmokeEntry`) is built from: the stand-in sign-in, the
 * per-view caption and error boundary, and the column's styles.
 *
 * - `SmokeSignedIn` draws its children as a signed-in viewer that exists only there: a stand-in
 *   Oxy runtime whose snapshot is the app's own with that account in it. The app itself stays
 *   signed out; nothing is signed in, and no token exists. `SmokeSignedOut` is the same stand-in
 *   with no account, for a view whose real content is the signed-out one.
 * - `SmokeOxy` answers the SDK reads a screen's views make (`oxyServices.users.byUsername`) and,
 *   with `quiet`, keeps the account dialog shut.
 * - `SignInProbe` says so (`smoke:WARN`) when the stand-in did not reach `useAuth()`.
 * - A view that throws draws `smoke:FAIL <Name> <message>` in its place and logs the error
 *   (`console.error`, logcat's ReactNativeJS); the rest still draw.
 *
 * Smoke only (`EXPO_PUBLIC_SMOKE=batch<N>`); never merged.
 */
import { Component, type ReactNode, useContext, useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import type { User } from '@oxy.so/core';
import { Text } from '@oxy.so/bloom/typography';
import { useAuth } from '@oxy.so/services/ui/client';
import { useOxyRuntime, type OxyRuntime } from '@oxy.so/services/runtime';

import {
  OxyAuthActionsContext,
  OxyRuntimeContext,
  OxyRuntimeHandleProvider,
} from './smokeRuntimeHandle';

// ---------------------------------------------------------------------------------------------
// The stand-in sign-in.

type Snapshot = ReturnType<OxyRuntime['getSnapshot']>;

/** The app's runtime, its snapshot carrying `account` (or none) with a usable private API. */
export function standInRuntime(real: OxyRuntime, account: User | null): OxyRuntime {
  let last: { from: Snapshot; to: Snapshot } | null = null;
  return {
    ...real,
    getSnapshot() {
      const from = real.getSnapshot();
      if (last?.from !== from) {
        last = {
          from,
          to: account
            ? {
                ...from,
                status: 'authenticated',
                account,
                principal: account,
                authResolved: true,
                isLoading: false,
                tokenReady: true,
                hasAccessToken: true,
                error: null,
              }
            : {
                ...from,
                status: 'signed_out',
                account: null,
                principal: null,
                authResolved: true,
                isLoading: false,
                tokenReady: false,
                hasAccessToken: false,
                error: null,
              },
        };
      }
      return last.to;
    },
    getAccountSessionIdentity() {
      return { ...real.getAccountSessionIdentity(), accountId: account?.id ?? null };
    },
  };
}

/** Its children see `viewer` signed in. */
export function SmokeSignedIn({ viewer, children }: { viewer: User; children: ReactNode }) {
  const real = useOxyRuntime();
  const runtime = useMemo(() => standInRuntime(real, viewer), [real, viewer]);
  return <OxyRuntimeHandleProvider value={runtime}>{children}</OxyRuntimeHandleProvider>;
}

/** Its children see a resolved signed-out session, whatever the app's own is doing. */
export function SmokeSignedOut({ children }: { children: ReactNode }) {
  const real = useOxyRuntime();
  const runtime = useMemo(() => standInRuntime(real, null), [real]);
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
// The SDK's services, answered in place.

/** Answers by member path: `{ users: { byUsername } }` answers `oxyServices.users.byUsername`. */
export type OxyAnswers = { [member: string]: OxyAnswers | ((...args: never[]) => unknown) };

/** `real`, with the members `answers` names replaced; every other member is `real`'s own. */
function answering<T extends object>(real: T, answers: OxyAnswers): T {
  return new Proxy(real, {
    get(target, key) {
      const answer = typeof key === 'string' ? answers[key] : undefined;
      const value: unknown = Reflect.get(target, key, target);
      if (typeof answer === 'function') return answer;
      if (answer && value && (typeof value === 'object' || typeof value === 'function')) {
        return answering(value, answer);
      }
      // A class method keeps its own `this` (private fields do not resolve through a proxy).
      return typeof value === 'function' && typeof target !== 'function'
        ? value.bind(target)
        : value;
    },
  });
}

interface SmokeOxyProps {
  answers?: OxyAnswers;
  /** Opening the account dialog or signing in does nothing (a view that opens it on mount). */
  quiet?: boolean;
  children: ReactNode;
}

/** Its children's `useOxy()` and `useAuth()` reach `oxyServices` through `answers`. */
export function SmokeOxy({ answers, quiet, children }: SmokeOxyProps) {
  const wide = useContext(OxyRuntimeContext);
  const actions = useContext(OxyAuthActionsContext);
  const services = useMemo(
    () => (wide && answers ? answering(wide.oxyServices, answers) : wide?.oxyServices),
    [wide, answers],
  );
  const commands = useMemo(
    () =>
      quiet ? { openAccountDialog: () => undefined, signIn: async () => undefined } : undefined,
    [quiet],
  );
  const wideValue = useMemo(
    () => (wide && services ? { ...wide, ...commands, oxyServices: services } : wide),
    [wide, services, commands],
  );
  const actionsValue = useMemo(
    () => (actions && services ? { ...actions, ...commands, oxyServices: services } : actions),
    [actions, services, commands],
  );
  return (
    <OxyRuntimeContext.Provider value={wideValue as typeof wide}>
      <OxyAuthActionsContext.Provider value={actionsValue as typeof actions}>
        {children}
      </OxyAuthActionsContext.Provider>
    </OxyRuntimeContext.Provider>
  );
}

// ---------------------------------------------------------------------------------------------
// One view: caption, error boundary.

interface BoundaryProps {
  name: string;
  onFail: (name: string) => void;
  children: ReactNode;
}

export class SmokeBoundary extends Component<BoundaryProps, { error: Error | null }> {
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

/** The view a failure counts against: a variant's failure is its view's. */
export function failedView(name: string): string {
  return name.replace(/\(.*\)$/, '');
}

export const smokeStyles = StyleSheet.create({
  title: { fontSize: 20, fontWeight: '700', paddingHorizontal: 16, paddingBottom: 8 },
  section: { paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth },
  caption: { fontFamily: 'monospace', fontSize: 13, paddingHorizontal: 16, paddingBottom: 6 },
  variant: { paddingTop: 4 },
  variantLabel: { fontSize: 12, opacity: 0.7, paddingHorizontal: 16, paddingBottom: 4 },
  fail: { color: '#dc2626', fontFamily: 'monospace', fontSize: 13, paddingHorizontal: 16 },
});
