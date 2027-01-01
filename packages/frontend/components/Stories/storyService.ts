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
    if (signal.aborted || currentAccountId() !== viewer) return;
    const ids = Array.from(pending);
    pending.clear();
    try {
      await authenticatedClient.post('/stories/seen', { ids }, { signal });
      if (!signal.aborted && currentAccountId() === viewer) commit(new Set(ids));
    } catch {
      // A later visit can retry. Never replay a viewer's action under another account.
      for (const id of ids) sent.delete(id);
    }
  }
  return {
    stop,
    add(id: string) {
      if (signal.aborted || sent.has(id) || currentAccountId() !== viewer) return;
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
