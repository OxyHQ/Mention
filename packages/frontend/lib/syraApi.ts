import type { LinkedHttpClient } from '@oxy.so/core';
import { oxyServices } from '@/lib/oxyServices';
import { SYRA_API_URL } from '@/config';
import { createLogger } from '@oxy.so/core/logger';

/** Lightweight authenticated Syra HTTP client; no LiveKit or UI imports. */
export const syraLinkedClient: LinkedHttpClient['client'] = oxyServices.createLinkedClient({
  baseURL: SYRA_API_URL,
}).client;

const logger = createLogger('SyraApi');

/** What a room is about: the set Syra's `rooms.category` holds. */
export const ROOM_CATEGORIES = [
  'news',
  'music',
  'talk',
  'sports',
  'culture',
  'education',
  'technology',
  'business',
  'entertainment',
  'lifestyle',
  'other',
] as const;
export type RoomCategory = (typeof ROOM_CATEGORIES)[number];

/**
 * The radio a room broadcasts: whose stream it is and where its own site is. Syra
 * sends it only on an official radio room, and never with the stream URL.
 */
export interface RoomRadio {
  id: string;
  stationName: string;
  officialSiteUrl: string;
  /**
   * How a listener hears it. `direct`: the app plays `streamUrl` (an https stream)
   * straight from the station, signed in or not. Anything else (`ingress`, or a
   * Syra that does not say): the station is in the room on LiveKit and a signed-in
   * listener joins it.
   */
  playback?: 'direct' | 'ingress';
  streamUrl?: string;
  /** The licence the station broadcasts under, for one that asks to be credited. */
  licence?: { name: string; url: string };
}

/** The server-side filters and ranking hint of a room listing. */
export interface RoomListFilters {
  category?: RoomCategory;
  /** Only rooms in this language (a primary subtag such as `es`). */
  language?: string;
  /** Rank rooms in this language higher; never hides the others. */
  preferLanguage?: string;
  sort?: 'trending';
  /** Only rooms of this type: a signed-out reader is shown the public broadcasts. */
  type?: 'broadcast';
}

export interface Room {
  /** The room's identifier. Syra sends it as `id`; older payloads sent `_id`. Both are filled in. */
  _id: string;
  id: string;
  title: string;
  description?: string | null;
  ownerType?: 'profile' | 'house' | 'agora';
  host: string;
  type: 'talk' | 'stage' | 'broadcast';
  status: 'scheduled' | 'live' | 'ended';
  scheduledStart?: string | null;
  startedAt?: string | null;
  endedAt?: string | null;
  speakerPermission?: 'everyone' | 'followers' | 'invited' | null;
  participants: string[];
  speakers: string[];
  maxParticipants?: number;
  topic?: string | null;
  category?: RoomCategory | null;
  language?: string | null;
  radio?: RoomRadio | null;
  stats?: {
    peakListeners: number;
    totalJoined: number;
  };
  createdAt?: string;
}

export interface LiveUserEntry {
  userId: string;
  roomId: string;
}

export type LiveVisibility = 'active' | 'speaking';

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' ? (value as Record<string, unknown>) : undefined;
}

function parseCategory(value: unknown): RoomCategory | null {
  return typeof value === 'string' && (ROOM_CATEGORIES as readonly string[]).includes(value)
    ? (value as RoomCategory)
    : null;
}

/** A radio needs all three fields; anything less is no radio, not a half-labelled one. */
function parseRadio(value: unknown): RoomRadio | null {
  const radio = asRecord(value);
  if (
    !radio ||
    typeof radio.id !== 'string' ||
    typeof radio.stationName !== 'string' ||
    typeof radio.officialSiteUrl !== 'string'
  ) {
    return null;
  }
  const licence = asRecord(radio.licence);
  // Only an https stream is ever played inline: a page over https refuses http audio.
  const streamUrl =
    radio.playback === 'direct' &&
    typeof radio.streamUrl === 'string' &&
    /^https:\/\//i.test(radio.streamUrl)
      ? radio.streamUrl
      : undefined;
  return {
    id: radio.id,
    stationName: radio.stationName,
    officialSiteUrl: radio.officialSiteUrl,
    playback: streamUrl ? 'direct' : 'ingress',
    ...(streamUrl ? { streamUrl } : {}),
    ...(typeof licence?.name === 'string' && typeof licence.url === 'string'
      ? { licence: { name: licence.name, url: licence.url } }
      : {}),
  };
}

function parseRoom(value: unknown): Room | null {
  const room = asRecord(value);
  // Syra identifies a room by `id` (a UUID); `_id` is the older spelling. Accept either and
  // expose both, so a payload with only one of them is never dropped as malformed.
  const roomId = typeof room?.id === 'string' && room.id ? room.id : room?._id;
  if (
    !room ||
    typeof roomId !== 'string' ||
    !roomId ||
    typeof room.title !== 'string' ||
    typeof room.host !== 'string' ||
    (room.status !== 'scheduled' && room.status !== 'live' && room.status !== 'ended')
  ) {
    return null;
  }

  // A category outside the known set, or a half-described radio, is dropped rather
  // than passed through: the screens key translations and links off them.
  const { category: rawCategory, radio: rawRadio, ...rest } = room;
  const category = parseCategory(rawCategory);
  const radio = parseRadio(rawRadio);
  return {
    ...(rest as unknown as Room),
    _id: roomId,
    id: roomId,
    ...(category ? { category } : {}),
    ...(radio ? { radio } : {}),
    type: room.type === 'stage' || room.type === 'broadcast' ? room.type : 'talk',
    participants: Array.isArray(room.participants)
      ? room.participants.filter((id): id is string => typeof id === 'string')
      : [],
    speakers: Array.isArray(room.speakers)
      ? room.speakers.filter((id): id is string => typeof id === 'string')
      : [],
  };
}

async function getRooms(status?: string, filters: RoomListFilters = {}): Promise<Room[]> {
  const params: Record<string, string> = {};
  if (status) params.status = status;
  if (filters.category) params.category = filters.category;
  if (filters.language) params.language = filters.language;
  if (filters.preferLanguage) params.preferLanguage = filters.preferLanguage;
  if (filters.sort) params.sort = filters.sort;
  if (filters.type) params.type = filters.type;
  try {
    const response = await syraLinkedClient.get<unknown>('/rooms', {
      params: Object.keys(params).length > 0 ? params : undefined,
    });
    const envelope = asRecord(response);
    const raw = envelope?.rooms ?? envelope?.data ?? response;
    return Array.isArray(raw)
      ? raw.map(parseRoom).filter((room): room is Room => room !== null)
      : [];
  } catch (error) {
    logger.warn('Failed to fetch live rooms', { error });
    return [];
  }
}

async function getRoom(id: string): Promise<Room | null> {
  if (!id) return null;
  try {
    const response = await syraLinkedClient.get<unknown>(`/rooms/${id}`);
    const envelope = asRecord(response);
    return parseRoom(envelope?.room ?? envelope?.data ?? response);
  } catch (error) {
    logger.warn('Failed to fetch live room', { error });
    return null;
  }
}

async function runRoomCommand(id: string, command: 'start' | 'end' | 'leave'): Promise<boolean> {
  if (!id) return false;
  try {
    await syraLinkedClient.post(`/rooms/${id}/${command}`);
    return true;
  } catch (error) {
    logger.warn('Live room command failed', { command, error });
    return false;
  }
}

export const roomsService = {
  getRooms,
  getRoom,
  startRoom: (id: string) => runRoomCommand(id, 'start'),
  endRoom: (id: string) => runRoomCommand(id, 'end'),
  leaveRoom: (id: string) => runRoomCommand(id, 'leave'),
};

export async function getLiveRooms(status = 'live', filters?: RoomListFilters): Promise<Room[]> {
  return getRooms(status, filters);
}

export async function getLiveUsers(): Promise<LiveUserEntry[]> {
  const data = await syraLinkedClient.get<{ liveUsers?: LiveUserEntry[] }>('/rooms/live-users');
  return Array.isArray(data.liveUsers) ? data.liveUsers : [];
}

export async function getLivePresencePreference(): Promise<LiveVisibility> {
  const data = await syraLinkedClient.get<{ liveVisibility: LiveVisibility }>(
    '/rooms/me/presence-preference',
  );
  return data.liveVisibility;
}

export async function updateLivePresencePreference(
  liveVisibility: LiveVisibility,
): Promise<LiveVisibility> {
  const data = await syraLinkedClient.put<{ liveVisibility?: LiveVisibility }>(
    '/rooms/me/presence-preference',
    { liveVisibility },
  );
  return data.liveVisibility ?? liveVisibility;
}
