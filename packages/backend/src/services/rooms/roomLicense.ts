/**
 * Whether a post that attaches a Syra live room may be promoted. A radio room can broadcast under a
 * licence that forbids commercial use (CC BY-NC-SA), and a Boost is paid advertising.
 *
 * Syra owns the licence. Mention asks Syra when someone wants to buy a Boost, and keeps the answer
 * in `syra_room_licenses` for what cannot wait on another service: the feed and the SQL that
 * delivers a Boost (`activePost`). A room with no confirmed answer is not promoted.
 */
import { inArray } from 'drizzle-orm';
import { z } from 'zod';
import { config } from '../../config';
import { getDb } from '../../db/postgres';
import { syraRoomLicenses } from '../../db/schema/promotions';
import { logger } from '../../utils/logger';

const SYRA_TIMEOUT_MS = 3_000;
/** A station's licence hardly ever changes; a room on screen is asked about this often. */
const RECHECK_AFTER_MS = 60 * 60_000;
/** How long a room Syra could not answer for is left alone. */
const RETRY_AFTER_MS = 60_000;
const ROOM_ID = /^[A-Za-z0-9_-]{1,64}$/;

const syraRoom = z.object({
  room: z.object({
    radio: z
      .object({ licence: z.object({ name: z.string(), url: z.string() }).nullish() })
      .nullish(),
  }),
});

export interface RoomLicense {
  name: string;
  url: string;
}

/** CC BY, BY-SA and BY-ND of any version and country, CC0 and the public domain mark. */
const COMMERCIAL_USE_ALLOWED =
  /^(?:CC BY(?: (?:SA|ND))?(?: \d\.\d)?(?: [A-Z]{2,4})?|CC ?0(?: \d\.\d)?|PUBLIC DOMAIN(?: MARK)?(?: \d\.\d)?)$/;
const NONCOMMERCIAL_URL = /creativecommons\.org\/licenses\/[a-z-]*\bnc\b/i;

/**
 * Whether a licence lets Mention take money to promote what it covers. Only a licence known to allow
 * commercial use does, so an NC one and one we do not recognise both say no. It goes by the name:
 * stations link the licence to a page of their own.
 */
export function licenseAllowsPromotion(license: RoomLicense): boolean {
  const name = license.name
    .trim()
    .toUpperCase()
    .replace(/[\s_-]+/g, ' ');
  return COMMERCIAL_USE_ALLOWED.test(name) && !NONCOMMERCIAL_URL.test(license.url);
}

/** Asks Syra for the room's licence and keeps the answer. Throws when Syra gives none. */
async function askSyra(roomId: string): Promise<boolean> {
  if (!ROOM_ID.test(roomId)) throw new Error('not a Syra room id');
  const response = await fetch(new URL(`/api/rooms/${roomId}`, config.syra.apiUrl), {
    headers: { accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(SYRA_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`Syra answered ${response.status}`);
  const license = syraRoom.parse(await response.json()).room.radio?.licence;
  const answer = {
    licenseName: license?.name ?? null,
    allowsPromotion: !license || licenseAllowsPromotion(license),
    checkedAt: new Date(),
  };
  await getDb()
    .insert(syraRoomLicenses)
    .values({ roomId, ...answer })
    .onConflictDoUpdate({ target: syraRoomLicenses.roomId, set: answer });
  return answer.allowsPromotion;
}

/** Whether a Boost may be bought for a post with this room, asked of Syra now. No answer is a no. */
export async function roomMayBePromoted(roomId: string): Promise<boolean> {
  try {
    return await askSyra(roomId);
  } catch (error) {
    logger.warn('[RoomLicense] Could not confirm the licence of a live room', { roomId, error });
    return false;
  }
}

const asked = new Map<string, number>();

/** Asks again in the background, at most once a minute for each room. */
function recheck(roomIds: readonly string[]): void {
  const now = Date.now();
  for (const [roomId, at] of asked) if (now - at >= RETRY_AFTER_MS) asked.delete(roomId);
  for (const roomId of roomIds) {
    if (asked.has(roomId)) continue;
    asked.set(roomId, now);
    void roomMayBePromoted(roomId);
  }
}

/**
 * Of these rooms, the ones a post must not be promoted with: their licence forbids it, or no answer
 * is stored yet. One primary-key lookup, none for no rooms. Rooms with a missing or old answer are
 * asked about in the background.
 */
export async function roomsBarredFromPromotion(roomIds: readonly string[]): Promise<Set<string>> {
  if (roomIds.length === 0) return new Set();
  const rows = await getDb()
    .select()
    .from(syraRoomLicenses)
    .where(inArray(syraRoomLicenses.roomId, [...roomIds]));
  const known = new Map(rows.map((row) => [row.roomId, row]));
  const oldest = Date.now() - RECHECK_AFTER_MS;
  recheck(roomIds.filter((id) => (known.get(id)?.checkedAt.getTime() ?? 0) < oldest));
  return new Set(roomIds.filter((id) => known.get(id)?.allowsPromotion !== true));
}
