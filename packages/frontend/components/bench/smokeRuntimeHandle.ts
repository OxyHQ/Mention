/**
 * The Oxy SDK's contexts a smoke screen stands in for, reached through the very modules its
 * client entry loads:
 *
 * - the runtime-handle provider, the context `useAuth()` reads its account from (the stand-in
 *   sign-in, `SmokeSignedIn` in `smokeKit`);
 * - `OxyRuntimeContext` (`useOxy()`) and `OxyAuthActionsContext` (`useAuth()`'s commands), where
 *   a screen answers the SDK reads its views make and keeps the account dialog shut.
 *
 * The SDK does not export them. On web the entry is the package's ESM build (`lib/module`);
 * `smokeRuntimeHandle.native.ts` names the source build native bundles take. A file outside
 * `exports` resolves with Metro's file-based fallback (a build warning). If it ever names another
 * copy, the screen says so (`smoke:WARN`) instead of drawing signed-out pages as signed-in ones.
 *
 * Smoke only (`EXPO_PUBLIC_SMOKE=batch<N>`); never merged.
 */
import type { Context, Provider } from 'react';
import type { OxyRuntime } from '@oxy.so/services/runtime';
import type { useOxy } from '@oxy.so/services/ui/client';

type OxyContextState = ReturnType<typeof useOxy>;
/** Typed for the members a smoke screen replaces; the rest pass through untouched. */
type OxyAuthActionsState = Pick<OxyContextState, 'oxyServices' | 'signIn' | 'openAccountDialog'> &
  Record<string, unknown>;

export const OxyRuntimeHandleProvider: Provider<OxyRuntime | null> =
  require('@oxy.so/services/lib/module/ui/runtime/runtimeContext.js').OxyRuntimeHandleProvider;

const contexts = require('@oxy.so/services/lib/module/ui/context/oxyRuntimeContext.js');
export const OxyRuntimeContext: Context<OxyContextState | null> = contexts.OxyRuntimeContext;
export const OxyAuthActionsContext: Context<OxyAuthActionsState | null> =
  contexts.OxyAuthActionsContext;
