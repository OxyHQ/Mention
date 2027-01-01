import { currentAccountId, subscribeAccount } from '@/lib/accountScope';

/** A sheet outlives the row that opened it, but never its account. */
export function storySession(viewer: string) {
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
