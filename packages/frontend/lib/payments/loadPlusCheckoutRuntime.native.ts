import * as runtime from './plusCheckoutRuntime';

// Native bundles have no async chunks: the runtime is imported directly, as
// before, so native loads exactly what it did.

/** The Plus checkout's runtime, already loaded on native. */
export function loadPlusCheckoutRuntime(): Promise<typeof runtime> {
  return Promise.resolve(runtime);
}
