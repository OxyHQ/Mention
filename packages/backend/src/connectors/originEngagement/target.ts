/**
 * Which imported posts have totals of their own, and on which network.
 *
 * Only a PUBLIC, PUBLISHED original: nothing is asked or kept about a post its
 * author limited, and a repost has no counts of its own (its original does).
 *
 * A mirror's or a bridge's copy never speaks for the origin: its own counts are
 * the mirror's. A Bridgy Fed copy therefore reads from Bluesky, a bird.makeup
 * status from X, and any other mirror (and Instagram) has no origin here.
 */

import type { PostOriginSource } from '../../db/schema/engagement';
import { canonicalHost } from '../../utils/federation/canonicalHost';
import { mirrorPostKey, mirrorTransportOf } from '../../utils/federation/mirrorTransports';
import { atUriFromBridgyObjectUri } from '../activitypub/bridgy';
import { FEDERATION_ENABLED, isBlockedDomain } from '../activitypub/constants';
import { ATPROTO_ENABLED, POST_COLLECTION } from '../atproto/constants';

export type OriginTarget =
  /** `uri` is the post's AT-URI, whether it arrived natively or through Bridgy Fed. */
  | { source: 'atproto'; uri: string; host: string }
  /** `tweetId` is X's own post id, read off the mirror's status URL. */
  | { source: 'x'; tweetId: string; host: string }
  /** `uri` is the object id, fetched from its own server. */
  | { source: 'activitypub'; uri: string; host: string };

/** The AppView and the X reader are each one host, whatever post is asked about. */
export const BLUESKY_BUDGET_HOST = 'bluesky';
export const X_BUDGET_HOST = 'api.fxtwitter.com';

/** Where the totals of the object `uri` names come from, or undefined. */
export function originOfObject(uri: string): OriginTarget | undefined {
  if (uri.startsWith('at://')) return blueskyTarget(uri);

  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return undefined;
  }
  if (url.protocol !== 'https:') return undefined;
  const host = canonicalHost(url.hostname);

  if (host === 'brid.gy' || host.endsWith('.brid.gy')) {
    const atUri = atUriFromBridgyObjectUri(uri);
    return atUri ? blueskyTarget(atUri) : undefined;
  }
  if (!FEDERATION_ENABLED) return undefined;
  const mirror = mirrorTransportOf(host);
  if (mirror) {
    // Only a mirror whose status id IS the network's post id names the original.
    const key = mirrorPostKey(uri);
    if (mirror.network !== 'x' || !key?.startsWith('x:')) return undefined;
    return { source: 'x', tweetId: key.slice('x:'.length), host: X_BUDGET_HOST };
  }
  if (isBlockedDomain(host)) return undefined;
  return { source: 'activitypub', uri, host };
}

function blueskyTarget(uri: string): OriginTarget | undefined {
  if (!ATPROTO_ENABLED || !uri.includes(`/${POST_COLLECTION}/`)) return undefined;
  return { source: 'atproto', uri, host: BLUESKY_BUDGET_HOST };
}

/**
 * Whether the totals a payload carries about `uri` are the origin's own: an
 * ActivityPub document from a bridge or a mirror reports the copy's numbers, so
 * its payload is refused even though the post has an origin.
 */
export function payloadSpeaksForOrigin(source: PostOriginSource, uri: string): boolean {
  const target = originOfObject(uri);
  if (target?.source !== source) return false;
  // A Bluesky total comes with an AT-URI, never with a bridge's document.
  return source !== 'atproto' || uri.startsWith('at://');
}

/** The fields of a post that decide whether it can have origin totals at all. */
export interface OriginPost {
  visibility?: unknown;
  status?: unknown;
  boostOf?: unknown;
  federation?: { activityId?: string | null } | null;
}

export function isOriginCountable(post: Omit<OriginPost, 'federation'>): boolean {
  return (
    !post.boostOf && post.visibility === 'public' && (post.status ?? 'published') === 'published'
  );
}

export function originTarget(post: OriginPost): OriginTarget | undefined {
  const activityId = post.federation?.activityId;
  if (!activityId || !isOriginCountable(post)) return undefined;
  return originOfObject(activityId);
}
