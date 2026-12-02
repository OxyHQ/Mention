/**
 * The Plus checkout's runtime (billing calls, checkout keys, request ids), one
 * chunk on the web, fetched the first time the checkout or the Plus settings
 * page needs it. A plain `import()`: callers await it in their own handlers.
 */
export function loadPlusCheckoutRuntime(): Promise<typeof import('./plusCheckoutRuntime')> {
  return import('./plusCheckoutRuntime');
}
