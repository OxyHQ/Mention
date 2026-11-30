import type { ManagerOptions } from 'socket.io-client';

/**
 * How every Mention Socket.IO connection retries after it drops.
 *
 * A backend deploy closes every socket on the old tasks inside a few seconds,
 * and Socket.IO's own defaults bring them all back inside the next second and a
 * half (a 1 s first delay, randomized by half). That lands the whole audience's
 * handshakes, room joins and catch-up reads on the new tasks at the moment they
 * are coldest. These settings spread the first retry over 0.5 to 7.5 s and back
 * off exponentially from there, so a deploy is a ripple rather than a spike.
 *
 * The three clients (`socketService`, the notifications namespace and the
 * public namespace) share ONE Manager: same origin and path, one WebSocket.
 * Whichever `io()` call runs first creates it with ITS options, so all three
 * must pass these, or the first to run silently decides for the others.
 */

/** The first retry's base delay is drawn once per Manager from this range. */
export const RECONNECT_BASE_DELAY_MIN_MS = 1_000;
export const RECONNECT_BASE_DELAY_MAX_MS = 5_000;
/** Exponential backoff stops growing here. */
export const RECONNECT_DELAY_MAX_MS = 30_000;
/** Each retry's delay is moved by up to this fraction of itself, either way. */
export const RECONNECT_RANDOMIZATION_FACTOR = 0.5;

type ReconnectOptions = Required<
  Pick<
    ManagerOptions,
    | 'reconnection'
    | 'reconnectionAttempts'
    | 'reconnectionDelay'
    | 'reconnectionDelayMax'
    | 'randomizationFactor'
  >
>;

/** The reconnection options for a Mention socket, with this client's own base delay. */
export function socketReconnectOptions(random: () => number = Math.random): ReconnectOptions {
  const spread = RECONNECT_BASE_DELAY_MAX_MS - RECONNECT_BASE_DELAY_MIN_MS;
  return {
    reconnection: true,
    reconnectionAttempts: Number.POSITIVE_INFINITY,
    reconnectionDelay: Math.round(RECONNECT_BASE_DELAY_MIN_MS + random() * spread),
    reconnectionDelayMax: RECONNECT_DELAY_MAX_MS,
    randomizationFactor: RECONNECT_RANDOMIZATION_FACTOR,
  };
}
