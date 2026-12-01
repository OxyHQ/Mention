/**
 * Two pieces of the Oxy SDK the smoke screens need and the SDK does not export, reached in the
 * very modules its client entry loads:
 *
 * - the runtime-handle provider, the context `useAuth()` reads its account from, for the stand-in
 *   sign-in (`SmokeSignedIn` in `smokeHarness`);
 * - `userByUsername`, the source behind `useUserByUsername`, so the batch 2 screen can answer the
 *   stand-in viewer's own profile read from its fixture instead of from Oxy.
 *
 * On web the entry is the package's ESM build (`lib/module`); `smokeRuntimeHandle.native.ts` names
 * the source build native bundles take. A file outside `exports` resolves with Metro's file-based
 * fallback (a build warning). If it ever names another copy, the screen says so (`smoke:WARN`)
 * instead of drawing signed-out pages as signed-in ones.
 *
 * Smoke only (`EXPO_PUBLIC_SMOKE=batch1|batch2`); never merged.
 */
import type { Provider } from 'react';
import type { RecordSource } from '@oxy.so/bloom-data';
import type { OxyServices, User } from '@oxy.so/core';
import type { OxyRuntime } from '@oxy.so/services/runtime';

export const OxyRuntimeHandleProvider: Provider<OxyRuntime | null> =
  require('@oxy.so/services/lib/module/ui/runtime/runtimeContext.js').OxyRuntimeHandleProvider;

export const userByUsername: RecordSource<[oxy: OxyServices, username: string], User> =
  require('@oxy.so/services/lib/module/ui/data/account.js').userByUsername;
