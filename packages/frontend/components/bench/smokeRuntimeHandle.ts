/**
 * The Oxy SDK's runtime-handle provider, the context `useAuth()` reads its account from, for the
 * batch 1 smoke screen's stand-in sign-in (`SmokeSignedIn` in `Batch1SmokeEntry`).
 *
 * The SDK does not export it, so this reaches the very module its client entry loads. On web the
 * entry is the package's ESM build (`lib/module`); `smokeRuntimeHandle.native.ts` names the
 * source build native bundles take. A file outside `exports` resolves with Metro's file-based
 * fallback (a build warning). If it ever names another copy, the screen says so
 * (`smoke:WARN`) instead of drawing signed-out pages as signed-in ones.
 *
 * Smoke only (`EXPO_PUBLIC_SMOKE=batch1`); never merged.
 */
import type { Provider } from 'react';
import type { OxyRuntime } from '@oxy.so/services/runtime';

export const OxyRuntimeHandleProvider: Provider<OxyRuntime | null> =
  require('@oxy.so/services/lib/module/ui/runtime/runtimeContext.js').OxyRuntimeHandleProvider;
