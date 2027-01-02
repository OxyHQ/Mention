import type { StoryResponse, StoryTrayUser, StoryUserResponse } from '@mention/shared-types/story';
import { storyPath } from './storyActionService';
import { readStory } from './storyRead';

export type StoryRequest =
  | { source: 'profile'; viewer: string; author: string }
  | { source: 'link'; viewer: string | null; id: string };

/** One opaque path segment. A link must never read a signed-in collection. */
export function storyLinkId(id: unknown) {
  if (
    typeof id !== 'string' ||
    !id ||
    id.length > 128 ||
    /[\s/\\%?#]/.test(id) ||
    ['.', '..', 'archive', 'tray', 'users', 'highlights', 'mutes'].includes(id.toLowerCase())
  )
    return null;
  return id;
}

export async function readStoryReel(
  request: StoryRequest,
  signal: AbortSignal,
): Promise<StoryTrayUser[]> {
  const { viewer } = request;
  let reel: StoryTrayUser | null | undefined;
  if (request.source === 'profile') {
    const { author } = request;
    if (!author || author === '.' || author === '..') return [];
    const path = `/stories/users/${encodeURIComponent(author)}`;
    reel = (await readStory<StoryUserResponse>(viewer, signal, path)).stories;
    if (reel?.user?.id !== author) return [];
  } else {
    const id = storyLinkId(request.id);
    if (!id) return [];
    const data = await readStory<StoryResponse>(viewer, signal, storyPath(id));
    if (data.story?.id !== id || (viewer === null && data.story.audience !== 'everyone')) return [];
    reel = data.reel;
  }
  if (!reel?.user?.id || reel.isOwn !== (viewer === reel.user.id) || !Array.isArray(reel.items))
    return [];
  // A public address can never grant access to a private sibling. Never
  // substitute the first available story for a missing or expired target.
  const items = reel.items.filter(
    (item) => item?.id && (viewer !== null || item.audience === 'everyone'),
  );
  if (!items.length || (request.source === 'link' && !items.some((item) => item.id === request.id)))
    return [];
  return [{ ...reel, items }];
}
