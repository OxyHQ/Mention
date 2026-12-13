import { linkPreviewSubject } from '../../shared/linkPreviews';
import { graphemeLength, truncateGraphemes } from './richText';

/**
 * The link back to mention.org a Bluesky record carries
 * (docs/bluesky-native.md#outbound, "Link back to mention.org").
 *
 * THE OWNER'S DECISION IS STILL PENDING. This module implements the proposed
 * rule: a post links back only when its record cannot carry the whole post, and
 * the profile description ends with the profile's address. The alternative, a
 * link on every post, is one line: make {@link wantsLinkBack} return `true`.
 */

/** What a post has that its Bluesky record may not be able to carry. */
export interface RecordFit {
  /** The text is longer than a record takes and has to be cut. */
  textTooLong: boolean;
  hasPoll: boolean;
  /** Images in the post, uploaded or not. */
  imageCount: number;
  /** Images that could not be uploaded. */
  imagesLeftOut: number;
  hasVideo: boolean;
  /** Anything else a record has no place for (an article, an event, a GIF, a file…). */
  hasUnsupported: boolean;
}

/**
 * Whether the record links back to the post on mention.org. Proposed rule: only
 * when it cannot carry the whole post. The alternative is `return true;`.
 */
export function wantsLinkBack(fit: RecordFit): boolean {
  return (
    fit.textTooLong ||
    fit.hasPoll ||
    fit.imageCount > 4 ||
    fit.imagesLeftOut > 0 ||
    fit.hasVideo ||
    fit.hasUnsupported
  );
}

/** The post's permanent page on mention.org, the link a record carries. */
export function postPageUrl(postId: string): string {
  return linkPreviewSubject(postId);
}

/** The profile's address on mention.org, without the scheme. */
export function profileAddress(webOrigin: string, username: string): string {
  return `${webOrigin.replace(/^https?:\/\//, '').replace(/\/$/, '')}/@${username}`;
}

/** Bluesky's limit on a profile description, in graphemes. */
export const MAX_DESCRIPTION_GRAPHEMES = 256;

/**
 * The profile description: the bio, ending with the profile's address on
 * mention.org (cut to make room for it), within {@link MAX_DESCRIPTION_GRAPHEMES}.
 */
export function profileDescription(bio: string, address: string): string {
  const suffix = bio ? `\n\n${address}` : address;
  const room = MAX_DESCRIPTION_GRAPHEMES - graphemeLength(suffix);
  const text = bio.trim();
  if (!text) return truncateGraphemes(address, MAX_DESCRIPTION_GRAPHEMES);
  const body =
    graphemeLength(text) > room ? `${truncateGraphemes(text, room - 1).trimEnd()}…` : text;
  return `${body}${suffix}`;
}
