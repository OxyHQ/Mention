import type { PostUser } from '@mention/shared-types/post';
import type { StoryPeopleResponse } from '@mention/shared-types/story';
import { getNormalizedUserHandle, type User } from '@oxy.so/core';
import { authenticatedClient } from '@/utils/api';
import { findPeople } from './stickerSearchService';
import { readStory } from './storyRead';
import { storySession } from './storySession';

const path = '/stories/close-friends';

export interface CloseFriend {
  id: string;
  account: Pick<PostUser, 'id' | 'avatar' | 'kind' | 'character' | 'username' | 'name'>;
  handle?: string;
}

function validMember(id: string): boolean {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(id);
}

// Keep only the identity shown here. A returned ID is enough for removal
// even if the profile has no display name or handle.
function people(users: (PostUser | User)[]): CloseFriend[] {
  const ids = new Set<string>();
  return users.flatMap((user) => {
    const { id, avatar, kind, character, username, name } = user;
    if (!validMember(id) || ids.has(id)) return [];
    ids.add(id);
    const handle = getNormalizedUserHandle(user);
    return [
      {
        id,
        handle: handle ? `@${handle}` : undefined,
        account: {
          id,
          avatar,
          kind,
          character,
          username,
          name: { displayName: name?.displayName },
        },
      },
    ];
  });
}

export async function readCloseFriends(viewer: string, signal: AbortSignal) {
  const response = await readStory<StoryPeopleResponse>(viewer, signal, path);
  return people(response.users).filter((person) => person.id !== viewer);
}

export async function searchCloseFriends(term: string, signal: AbortSignal) {
  return people((await findPeople(term, signal)).map(({ user }) => user));
}

/** Never retry a change under a different account, even if its request resolves late. */
export async function setCloseFriend(viewer: string, id: string, include: boolean) {
  if (!validMember(id) || viewer === id) throw new Error('Invalid close friend');
  const session = storySession(viewer);
  if (!session) throw new Error('Story reader changed');
  const { signal } = session;
  const url = `${path}/${encodeURIComponent(id)}`;
  try {
    if (include) await authenticatedClient.post(url, undefined, { signal });
    else await authenticatedClient.delete(url, { signal });
    if (signal.aborted) throw new Error('Story reader changed');
  } finally {
    session.onClosed();
  }
}
