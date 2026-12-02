/**
 * The Bluesky posts the stream deleted lately. The AppView the importer reads
 * lags the stream, so it can still serve a post whose delete was just applied;
 * an import started from another collection (a repost) asks here first. Held by
 * the one consumer, in memory and bounded.
 */

/** How long a delete is remembered: well past the AppView's lag. */
const REMEMBER_MS = 30 * 60_000;

/** Most deletes held; the oldest are forgotten first. */
const MAX_REMEMBERED = 100_000;

export interface RecentDeletions {
  note(uris: readonly string[]): void;
  has(uri: string): boolean;
}

export function createRecentDeletions(): RecentDeletions {
  /** `uri → forgotten at`, in insertion order, so the oldest come first. */
  const deleted = new Map<string, number>();
  return {
    note(uris) {
      const now = Date.now();
      for (const uri of uris) {
        deleted.delete(uri);
        deleted.set(uri, now + REMEMBER_MS);
      }
      for (const [uri, until] of deleted) {
        if (until > now && deleted.size <= MAX_REMEMBERED) break;
        deleted.delete(uri);
      }
    },
    has: (uri) => (deleted.get(uri) ?? 0) > Date.now(),
  };
}
