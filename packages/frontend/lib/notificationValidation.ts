/**
 * The notification contract validators (`types/validation`), loaded on first use.
 *
 * The only startup reader is the realtime socket bridge, which mounts on every
 * page but validates nothing until the first event arrives, so the module stays
 * out of the startup path. This is its one `import()`: a second one would make
 * Metro share it between chunks. The `deferredSources` entry in
 * `bundle-budgets.json` fails the build if it reaches the startup JavaScript.
 *
 * The validators were built on zod until it cost ~460 KB of the Android bundle
 * (Metro does not split `import()` on native). They are on `lib/shapeCheck` now,
 * with zod's semantics, and zod is in the app as types only.
 */
export type NotificationValidation = typeof import('@/types/validation');

let loading: Promise<NotificationValidation> | null = null;

export function loadNotificationValidation(): Promise<NotificationValidation> {
  loading ??= import('@/types/validation');
  return loading;
}
