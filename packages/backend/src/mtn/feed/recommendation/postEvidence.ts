/**
 * The shape of each candidate, from the record when the source assembled it and
 * from the stored rows (`services/quality/store/postShapes.ts`) when it handed
 * over a shell.
 */

import { PostType } from '@mention/shared-types';
import { getPrimaryVariant } from '../../../services/posts/postVariants';
import type { PostShape } from '../../../services/quality/postShape';
import { loadShellShapes, type PostShell } from '../../../services/quality/store/postShapes';
import type { CandidatePost } from '../engine/types';

function isStructured(post: CandidatePost): boolean {
  const content = post.content ?? {};
  return Boolean(
    content.pollId ||
      content.poll ||
      content.article ||
      content.event ||
      content.room ||
      content.podcast,
  );
}

function shapeOfRecord(post: CandidatePost): PostShape {
  const content = post.content ?? {};
  const primary = getPrimaryVariant(content);
  const media = primary?.media ?? content.media ?? [];
  return {
    body: primary?.text ?? '',
    title: content.title,
    structured: isStructured(post),
    hasImage: media.some((item) => item.type === 'image'),
    hasVideo: post.type === PostType.VIDEO || media.some((item) => item.type !== 'image'),
  };
}

/**
 * Shapes keyed by post id. A shell's body and media are child rows it does not
 * carry; its flat columns (title, poll, article…) it does.
 */
export async function loadPostShapes(
  candidates: readonly CandidatePost[],
): Promise<Map<string, PostShape>> {
  const assembled = new Map<string, PostShape>();
  const shells: PostShell[] = [];
  for (const post of candidates) {
    if (!post._unassembled) {
      assembled.set(post.id, shapeOfRecord(post));
      continue;
    }
    shells.push({
      id: post.id,
      title: post.content?.title,
      structured: isStructured(post),
      video: post.type === PostType.VIDEO,
    });
  }
  if (shells.length === 0) return assembled;
  return new Map([...assembled, ...(await loadShellShapes(shells))]);
}
