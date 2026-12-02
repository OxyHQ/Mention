/**
 * The Oxy SDK's contexts a smoke screen stands in for, on native, where the client entry is the
 * package's source build (its `react-native` export condition). See `smokeRuntimeHandle.ts`.
 *
 * Smoke only (`EXPO_PUBLIC_SMOKE=batch<N>`); never merged.
 */
import type { Context, Provider } from 'react';
import type { OxyRuntime } from '@oxy.so/services/runtime';
import type { useOxy } from '@oxy.so/services/ui/client';

type OxyContextState = ReturnType<typeof useOxy>;
type OxyAuthActionsState = Pick<OxyContextState, 'oxyServices' | 'signIn' | 'openAccountDialog'> &
  Record<string, unknown>;

export const OxyRuntimeHandleProvider: Provider<OxyRuntime | null> =
  require('@oxy.so/services/src/ui/runtime/runtimeContext').OxyRuntimeHandleProvider;

const contexts = require('@oxy.so/services/src/ui/context/oxyRuntimeContext');
export const OxyRuntimeContext: Context<OxyContextState | null> = contexts.OxyRuntimeContext;
export const OxyAuthActionsContext: Context<OxyAuthActionsState | null> =
  contexts.OxyAuthActionsContext;
