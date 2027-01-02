/** The existing notifications socket receives aggregate updates for the author.
 * Keep the story viewer and its validation code out of the app startup path.
 * Nothing is replayed or retained between views. */
type Listener = (author: string, event: unknown) => void;
const listeners = new Set<Listener>();

export function emitStorySticker(author: string, event: unknown) {
  for (const listener of listeners) listener(author, event);
}

export function subscribeToStoryStickers(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
