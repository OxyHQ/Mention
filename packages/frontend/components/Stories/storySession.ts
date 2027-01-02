import { currentAccountId, subscribeAccount } from '@/lib/accountScope';

/** A sheet or read outlives its row, but never its reader. Null is a public read. */
export function storySession(viewer: string | null) {
  if (currentAccountId() !== viewer) return null;
  const controller = new AbortController();
  const unsubscribe = subscribeAccount(() => {
    if (currentAccountId() !== viewer) {
      controller.abort();
      unsubscribe();
    }
  });
  // A menu closes before dispatching the tapped action, even when reduced
  // motion makes the close immediate. Only a session change cancels it.
  return { signal: controller.signal, onClosed: unsubscribe };
}
