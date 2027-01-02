import type { HydratedStory, StoryTrayUser } from '@mention/shared-types/story';

export type StoryCursor = { author: string; item: string };

const summary = (group: StoryTrayUser, items: HydratedStory[]): StoryTrayUser => ({
  ...group,
  items,
  allSeen: group.isOwn || items.every((item) => item.seen),
  closeFriends: items.some((item) => !item.seen && item.audience === 'close_friends'),
});

/** The API decides access and order. Drop expired items even when offline. */
export function activeStories(groups: readonly StoryTrayUser[], now: number) {
  let nextExpiry = Infinity;
  const users: StoryTrayUser[] = [];
  for (const group of groups) {
    const items = group.items.filter(({ expiresAt }) => {
      const expires = Date.parse(expiresAt);
      if (!(expires > now)) return false;
      nextExpiry = Math.min(nextExpiry, expires);
      return true;
    });
    if (items.length) users.push(summary(group, items));
  }
  return { users, nextExpiry };
}

/**
 * Keep one snapshot until its first expiry. A delayed render can cross several
 * deadlines, so always read the clock when React asks for the current tray.
 */
export function storySchedule(groups: readonly StoryTrayUser[] = []) {
  let snapshot: ReturnType<typeof activeStories> | undefined;
  function read() {
    const now = Date.now();
    if (!snapshot || now >= snapshot.nextExpiry) snapshot = activeStories(groups, now);
    return snapshot;
  }
  function subscribe(notify: () => void) {
    let timer: ReturnType<typeof setTimeout>;
    function schedule() {
      const { nextExpiry } = read();
      if (!Number.isFinite(nextExpiry)) return;
      timer = setTimeout(
        () => {
          schedule();
          notify();
        },
        Math.max(1, nextExpiry - Date.now()),
      );
    }
    schedule();
    return () => clearTimeout(timer);
  }
  return { read, subscribe };
}

export function markSeen(groups: StoryTrayUser[], ids: ReadonlySet<string>) {
  return groups.map((group) => {
    if (group.isOwn || !group.items.some((item) => ids.has(item.id))) return group;
    return summary(
      group,
      group.items.map((item) => (ids.has(item.id) ? { ...item, seen: true } : item)),
    );
  });
}

export function firstStory(group: StoryTrayUser | undefined): StoryCursor | null {
  if (!group) return null;
  const first = group.items.find((item) => !item.seen) ?? group.items[0];
  return first ? { author: group.user.id, item: first.id } : null;
}

export interface StoryNeighbor {
  cursor: StoryCursor;
  /** Highlights can still be fetching this item. A cover isn't access to a story. */
  item?: HydratedStory;
}

/** Swiping changes the person even from the middle of a reel. A tap
 * stays in the reel until it reaches the first or last item. */
export function adjacentStories(groups: readonly StoryTrayUser[], group: StoryTrayUser) {
  const index = groups.indexOf(group);
  const before = groups[index - 1];
  const after = index < 0 ? undefined : groups[index + 1];
  const last = before?.items.at(-1);
  const next = firstStory(after);
  return {
    previousGroup: last
      ? { cursor: { author: before.user.id, item: last.id }, item: last }
      : undefined,
    nextGroup: next
      ? { cursor: next, item: after?.items.find((entry) => entry.id === next.item) }
      : undefined,
  };
}

/** IDs survive a refresh without silently showing an unrelated item at the same index. */
export function storyPosition(groups: readonly StoryTrayUser[], selected: StoryCursor | null) {
  if (!selected) return null;
  const userIndex = groups.findIndex((entry) => entry.user.id === selected.author);
  const group = groups[userIndex];
  if (!group) return null;
  const index = group.items.findIndex((entry) => entry.id === selected.item);
  const item = group.items[index];
  if (!item) return null;
  const previous = index > 0 ? group : groups[userIndex - 1];
  const previousItem = previous?.items[index > 0 ? index - 1 : previous.items.length - 1];
  const next = group.items[index + 1];
  return {
    group,
    index,
    item,
    previous: previous && previousItem ? { author: previous.user.id, item: previousItem.id } : null,
    next: next ? { author: group.user.id, item: next.id } : firstStory(groups[userIndex + 1]),
  };
}

export function storyName(group: StoryTrayUser) {
  return group.user.name?.displayName || group.user.username || group.user.id;
}

/** The viewer and the local preview draw the same content. A local draft has
 * no server id, expiry or receipts. */
export type StoryFrame = Pick<
  HydratedStory,
  | 'kind'
  | 'url'
  | 'posterUrl'
  | 'alt'
  | 'duration'
  | 'text'
  | 'fit'
  | 'background'
  | 'backgroundEnd'
  | 'overlays'
  | 'sharedPost'
  | 'revealed'
  | 'blurUrl'
>;

/** Never substitute an asset id, the shared post or a poster for withheld media. */
export function storyContent(item: StoryFrame) {
  if (item.revealed === false) return { kind: 'hidden' } as const;
  if (item.kind === 'text') return { kind: 'text', text: item.text } as const;
  if (item.kind === 'post') {
    const post = item.sharedPost;
    if (!post?.available || post.media?.withheld) return { kind: 'unavailable' } as const;
    const media = post.media;
    if (!media?.url) return { kind: 'text', text: post.text } as const;
    return {
      kind: media.type === 'image' ? 'image' : 'video',
      url: media.url,
      poster: media.posterUrl,
      alt: media.alt,
    } as const;
  }
  if (!item.url) return { kind: 'unavailable' } as const;
  return { kind: item.kind, url: item.url, poster: item.posterUrl, alt: item.alt } as const;
}
