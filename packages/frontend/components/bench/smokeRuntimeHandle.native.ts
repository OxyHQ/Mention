/**
 * The Oxy SDK's runtime-handle provider and `userByUsername` source on native, where the client
 * entry is the package's source build (its `react-native` export condition). See
 * `smokeRuntimeHandle.ts`.
 *
 * Smoke only (`EXPO_PUBLIC_SMOKE=batch1|batch2`); never merged.
 */
import type { Provider } from 'react';
import type { RecordSource } from '@oxy.so/bloom-data';
import type { OxyServices, User } from '@oxy.so/core';
import type { OxyRuntime } from '@oxy.so/services/runtime';

export const OxyRuntimeHandleProvider: Provider<OxyRuntime | null> =
  require('@oxy.so/services/src/ui/runtime/runtimeContext').OxyRuntimeHandleProvider;

export const userByUsername: RecordSource<[oxy: OxyServices, username: string], User> =
  require('@oxy.so/services/src/ui/data/account').userByUsername;
