/**
 * The rooms of PUBLIC posts on the public namespace (`publicPostRoom`): how a reader with no
 * session hears that a post's replies changed (`post:replied`), as a signed-in reader hears it
 * in the post's own room (`ContentRoomLifecycle.ts`).
 *
 * The post id comes from the client, so a join is decided by the server: the post is PUBLIC
 * and published, and its read gate (`canViewerReadPostId`, the one every read asks) answers
 * yes for an anonymous reader. A private, followers-only, draft or withheld post is never a
 * room here, and a notice is sent only while the post is still public. Fails closed.
 *
 * Bounds: the socket rate limiter's `joinPost` (20 per 10 s per socket),
 * {@link MAX_PUBLIC_POST_ROOMS_PER_SOCKET} rooms per socket (the oldest is left for a new
 * one), and {@link JOINS_PER_ADDRESS_PER_MINUTE} joins per client address in each process
 * (keyed by its salted hash, never the address).
 */

import type { Socket } from 'socket.io';
import { resolveClientIp } from '@oxy.so/core/server';
import { publicPostRoom } from '@mention/shared-types';
import { isPublicPost } from '../../db/posts/publicPost';
import { hashedAddressKey } from '../../utils/ipKey';
import { logger } from '../../utils/logger';
import { postHydrationService } from '../posts/PostHydrationService';

export const MAX_PUBLIC_POST_ROOMS_PER_SOCKET = 20;
export const JOINS_PER_ADDRESS_PER_MINUTE = 60;
const MINUTE_MS = 60_000;
/** Addresses tracked at once; past it the oldest windows go (they are a minute long anyway). */
const MAX_TRACKED_ADDRESSES = 50_000;
const ROOM_PREFIX = publicPostRoom('');

interface RateLimiter {
  wrap<A extends unknown[]>(
    socket: { id: string },
    eventName: string,
    handler: (...args: A) => unknown,
  ): (...args: A) => void;
}

const joinsByAddress = new Map<string, { count: number; resetAt: number }>();

/** Whether one more join from this address fits its minute. */
export function admitAddressJoin(key: string, now: number = Date.now()): boolean {
  const entry = joinsByAddress.get(key);
  if (!entry || now >= entry.resetAt) {
    joinsByAddress.delete(key);
    // The map keeps insertion order: the first entry is the oldest window.
    if (joinsByAddress.size >= MAX_TRACKED_ADDRESSES) {
      const oldest = joinsByAddress.keys().next().value;
      if (oldest !== undefined) joinsByAddress.delete(oldest);
    }
    joinsByAddress.set(key, { count: 1, resetAt: now + MINUTE_MS });
    return true;
  }
  entry.count += 1;
  return entry.count <= JOINS_PER_ADDRESS_PER_MINUTE;
}

/** Test seam. */
export function resetPublicPostRooms(): void {
  joinsByAddress.clear();
}

/** Whether a reader with no session may hear this post's room. */
async function anonymousMayJoin(postId: string): Promise<boolean> {
  if (!(await isPublicPost(postId))) return false;
  return postHydrationService.canViewerReadPostId(postId, '', {
    safetyRequester: { accessToken: null },
  });
}

function joinedRooms(socket: Socket): string[] {
  return Array.from(socket.rooms).filter((room) => room.startsWith(ROOM_PREFIX));
}

/** `joinPost` / `leavePost` on the public namespace. */
export function registerPublicPostRoomHandlers(socket: Socket, rateLimiter: RateLimiter): void {
  const address = hashedAddressKey(resolveClientIp(socket.request));
  const pending = new Map<string, number>();
  let attempts = 0;

  socket.on(
    'joinPost',
    rateLimiter.wrap(socket, 'joinPost', (postId: unknown) => {
      if (typeof postId !== 'string' || !postId || postId.length > 64) return;
      const room = publicPostRoom(postId);
      if (socket.rooms.has(room) || pending.has(postId)) return;
      if (!admitAddressJoin(address)) return;
      const token = ++attempts;
      pending.set(postId, token);
      void anonymousMayJoin(postId)
        .then((allowed) => {
          // A leave, or a closed socket, while the gate was asked wins.
          if (!allowed || !socket.connected || pending.get(postId) !== token) return;
          const occupied = joinedRooms(socket);
          if (occupied.length >= MAX_PUBLIC_POST_ROOMS_PER_SOCKET) {
            for (const stale of occupied.slice(
              0,
              occupied.length - MAX_PUBLIC_POST_ROOMS_PER_SOCKET + 1,
            )) {
              socket.leave(stale);
            }
          }
          socket.join(room);
        })
        .catch((error) => {
          logger.warn('Refusing public post room join: read gate failed', {
            error: error instanceof Error ? error.message : String(error),
          });
        })
        .finally(() => {
          if (pending.get(postId) === token) pending.delete(postId);
        });
    }),
  );

  socket.on(
    'leavePost',
    rateLimiter.wrap(socket, 'leavePost', (postId: unknown) => {
      if (typeof postId !== 'string' || !postId) return;
      pending.delete(postId);
      socket.leave(publicPostRoom(postId));
    }),
  );
}
