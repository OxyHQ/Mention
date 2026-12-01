/**
 * The Oxy SDK's runtime-handle provider on native, where the client entry is the package's
 * source build (its `react-native` export condition). See `smokeRuntimeHandle.ts`.
 *
 * Smoke only (`EXPO_PUBLIC_SMOKE=batch1`); never merged.
 */
import type { Provider } from 'react';
import type { OxyRuntime } from '@oxy.so/services/runtime';

export const OxyRuntimeHandleProvider: Provider<OxyRuntime | null> =
  require('@oxy.so/services/src/ui/runtime/runtimeContext').OxyRuntimeHandleProvider;
