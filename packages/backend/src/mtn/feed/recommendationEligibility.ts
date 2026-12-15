import { primaryBodies } from './recommendation/postEvidence';
import { PostType } from '@mention/shared-types';
import { loadPostRecords } from '../../db/posts/postRepository';
import { authorVariants, resolveVariant } from '../../services/posts/postVariants';
import type { CandidatePost } from './engine/types';

/** The owner's calibrated example: a bare number with no independently useful context. */
export function isStandaloneNumber(post: CandidatePost): boolean {
  if (
    post.type !== PostType.TEXT ||
    post.isReply ||
    post.hasLinks ||
    post.parentPostId ||
    post.quoteOf ||
    post.boostOf ||
    post.threadId
  )
    return false;
  const content = post.content;
  const variants = authorVariants(content);
  if (
    content.media?.length ||
    content.attachments?.length ||
    content.sources?.length ||
    content.pollId ||
    content.article ||
    content.event ||
    content.room ||
    content.location ||
    content.podcast ||
    variants.some(
      (variant) =>
        variant.media?.length ||
        variant.article ||
        (variant.text.trim() && !/^\d+$/.test(variant.text.trim())),
    )
  )
    return false;
  return /^\d+$/.test(resolveVariant(content).text.trim());
}

/**
 * Shells omit rendition/attachment rows. Probe only primary numeric bodies in
 * one indexed batch, then fully assemble those few candidates before deciding.
 * This rule never touches ingestion, profiles, or subscription timelines.
 */
export async function standaloneNumberIds(
  candidates: CandidatePost[],
  primary?: Promise<ReadonlyMap<string, string>>,
): Promise<Set<string>> {
  const rejected = new Set(
    candidates
      .filter((post) => !post._unassembled && isStandaloneNumber(post))
      .map((post) => post.id),
  );
  const shells = candidates.filter(
    (post) =>
      post._unassembled &&
      post.type === PostType.TEXT &&
      !post.isReply &&
      !post.threadId &&
      !post.quoteOf &&
      !post.parentPostId &&
      !post.boostOf &&
      !post.hasLinks,
  );
  if (!shells.length) return rejected;
  const bodies = await (primary ?? primaryBodies(shells));
  // A truncated numeric prefix is only a hint. The complete post still
  // decides, including alternate renditions, polls, attachments and media.
  const ids = shells
    .filter((post) => /^\d+$/.test(bodies.get(post.id)?.trim() ?? ''))
    .map((post) => post.id);
  if (!ids.length) return rejected;
  for (const post of await loadPostRecords(ids))
    if (isStandaloneNumber(post)) rejected.add(post.id);
  return rejected;
}
