import { MAX_STORY_SEEN_BATCH, type StoryTrayResponse } from '@mention/shared-types/story';
import { currentAccountId, subscribeAccount } from '@/lib/accountScope';
import { authenticatedClient } from '@/utils/api';

export async function readStoryTray(viewer: string, signal: AbortSignal) {
  if (signal.aborted || currentAccountId() !== viewer) return [];
  const { data } = await authenticatedClient.get<StoryTrayResponse>('/stories/tray', { signal });
  return !signal.aborted && currentAccountId() === viewer ? data.users : [];
}

/** Seen receipts belong to one live session. Drop the batch if that session changes. */
export function storyReceipts(viewer: string, commit: (ids: ReadonlySet<string>) => void) {
  const controller = new AbortController();
  const { signal } = controller;
  const pending = new Set<string>();
  const sent = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closing = false;
  let inFlight = 0;
  const stop = () => {
    clearTimeout(timer);
    controller.abort();
    unsubscribe();
  };
  const unsubscribe = subscribeAccount(() => {
    if (currentAccountId() !== viewer) stop();
  });
  async function flush() {
    timer = undefined;
    if (signal.aborted || currentAccountId() !== viewer || !pending.size) return;
    const ids = Array.from(pending);
    pending.clear();
    inFlight++;
    try {
      await authenticatedClient.post('/stories/seen', { ids }, { signal });
      if (!signal.aborted && currentAccountId() === viewer) commit(new Set(ids));
    } catch {
      // A later visit can retry. Never replay a viewer's action under another account.
      for (const id of ids) sent.delete(id);
    } finally {
      inFlight--;
      if (closing && !inFlight) unsubscribe();
    }
  }
  return {
    stop,
    // Closing a link navigates away. Keep account cancellation active through
    // the last response, including a batch already dispatched by the timer.
    finish() {
      if (closing || signal.aborted) return;
      closing = true;
      clearTimeout(timer);
      void flush();
      if (!inFlight) unsubscribe();
    },
    add(id: string) {
      if (closing || signal.aborted || sent.has(id) || currentAccountId() !== viewer) return;
      pending.add(id);
      sent.add(id);
      if (pending.size === MAX_STORY_SEEN_BATCH) {
        clearTimeout(timer);
        void flush();
      } else {
        timer ??= setTimeout(() => void flush(), 1500);
      }
    },
  };
}
