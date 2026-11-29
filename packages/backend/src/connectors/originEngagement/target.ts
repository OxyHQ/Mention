/**
 * Which imported posts have totals worth asking for, and whom to ask.
 *
 * Only a PUBLIC, PUBLISHED original: nothing is asked about a post its author
 * limited, and a repost has no counts of its own (its original does).
 */

import { mirrorPostKey, mirrorTransportOf } from '../../utils/federation/mirrorTransports';
import { FEDERATION_ENABLED, isBlockedDomain } from '../activitypub/constants';
import { atUriFromBridgyObjectUri } from '../activitypub/bridgy';
import { ATPROTO_ENABLED, POST_COLLECTION } from '../atproto/constants';

export type OriginTarget =
  /** `uri` is the post's AT-URI, whether it arrived natively or through Bridgy Fed. */
  | { network: 'bluesky'; uri: string; host: string }
  /** `tweetId` is X's own post id, read off the mirror's status URL. */
  | { network: 'x'; tweetId: string; host: string }
  /** `uri` is the object id, fetched from its own server. */
  | { network: 'activitypub'; uri: string; host: string };

/** The AppView and the X reader are each one host, whatever post is asked about. */
export const BLUESKY_BUDGET_HOST = 'bluesky';
export const X_BUDGET_HOST = 'api.fxtwitter.com';

/** The fields of a post that decide whether, and where, its totals are read. */
export interface OriginPost {
  visibility?: unknown;
  status?: unknown;
  boostOf?: unknown;
  federation?: { activityId?: string | null } | null;
}

function blueskyTarget(uri: string): OriginTarget | undefined {
  if (!ATPROTO_ENABLED || !uri.includes(`/${POST_COLLECTION}/`)) return undefined;
  return { network: 'bluesky', uri, host: BLUESKY_BUDGET_HOST };
}

export function originTarget(post: OriginPost): OriginTarget | undefined {
  return originTargetFor(post, post.federation?.activityId);
}

/** {@link originTarget} for a caller holding the post's columns, not its record. */
export function originTargetFor(
  post: Omit<OriginPost, 'federation'>,
  activityId: string | null | undefined,
): OriginTarget | undefined {
  if (!activityId || post.boostOf) return undefined;
  if (post.visibility !== 'public' || (post.status ?? 'published') !== 'published')
    return undefined;
  if (activityId.startsWith('at://')) return blueskyTarget(activityId);

  let url: URL;
  try {
    url = new URL(activityId);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:') return undefined;
  const host = url.hostname.toLowerCase();

  // A bridge's copy: its own counts are not the origin's.
  if (host === 'brid.gy' || host.endsWith('.brid.gy')) {
    const atUri = atUriFromBridgyObjectUri(activityId);
    return atUri ? blueskyTarget(atUri) : undefined;
  }
  if (!FEDERATION_ENABLED) return undefined;
  const mirror = mirrorTransportOf(host);
  if (mirror) {
    // Only a mirror whose status id IS the network's post id names the original.
    const key = mirrorPostKey(activityId);
    if (mirror.network !== 'x' || !key?.startsWith('x:')) return undefined;
    return { network: 'x', tweetId: key.slice('x:'.length), host: X_BUDGET_HOST };
  }
  if (isBlockedDomain(host)) return undefined;
  return { network: 'activitypub', uri: activityId, host };
}
