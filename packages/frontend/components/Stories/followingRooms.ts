import type { StoryRoom, StoryRoomPerson } from '@oxy.so/bloom/chat-list';
import { currentAccountId } from '@/lib/accountScope';
import { syraLinkedClient } from '@/lib/syraApi';

/** Keep only the identities drawn by the tray, never the list of listeners. */
export type FollowingRoom = Pick<StoryRoom, 'id' | 'title' | 'count'> & { people: string[] };

function ids(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
    : [];
}

/** The service orders these by start time and may match a speaker as well as the host. */
export function followingRooms(response: unknown): FollowingRoom[] {
  const envelope = response as { rooms?: unknown; data?: unknown } | null;
  const list = envelope?.rooms ?? envelope?.data ?? response;
  if (!Array.isArray(list)) throw new Error('Invalid live room listing');
  const rooms = new Map<string, FollowingRoom>();
  for (const value of list) {
    if (!value || typeof value !== 'object') continue;
    const { _id, id: fallbackId, title, host, status, participants, speakers } = value;
    const id = typeof _id === 'string' ? _id : fallbackId;
    if (
      status !== 'live' ||
      typeof id !== 'string' ||
      !id.trim() ||
      rooms.has(id) ||
      typeof title !== 'string' ||
      typeof host !== 'string'
    )
      continue;
    const people = Array.from(new Set([...ids([host]), ...ids(speakers)]));
    rooms.set(id, {
      id,
      title: title.trim(),
      people,
      count: Math.max(people.length, ids(participants).length),
    });
  }
  return [...rooms.values()];
}

export async function readFollowingRooms(viewer: string, signal: AbortSignal) {
  if (signal.aborted || currentAccountId() !== viewer) return [];
  // Unlike the discovery widget, this is neither a public nor a trending listing.
  // Let errors reach React Query so a temporary outage does not clear a good read.
  const response = await syraLinkedClient.get<unknown>('/rooms', {
    params: { status: 'live', following: 'true' },
    signal,
  });
  return !signal.aborted && currentAccountId() === viewer ? followingRooms(response) : [];
}

export function withRoomPeople(
  rooms: readonly FollowingRoom[],
  people: ReadonlyMap<string, StoryRoomPerson>,
): StoryRoom[] {
  return rooms.map((room) => ({
    ...room,
    people: room.people.map((id) => people.get(id) ?? { id, name: '' }),
  }));
}
