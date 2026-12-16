/**
 * The shape of each candidate, from the record when the source assembled it and
 * from two batched, primary-key-indexed reads when it handed over a shell.
 */

import { PostType } from '@mention/shared-types';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { getDb } from '../../../db/postgres';
import { postContentVariants, postMedia } from '../../../db/schema';
import { getPrimaryVariant } from '../../../services/posts/postVariants';
import { SHAPE_BODY_LIMIT, type PostShape } from '../../../services/quality/postShape';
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

/** One bounded primary text read for the number check, subject policy and
 * quality screen. Never attach these strings to the stored session. */
export async function primaryBodies(
  candidates: readonly CandidatePost[],
): Promise<Map<string, string>> {
  const ids = [...new Set(candidates.filter((post) => post._unassembled).map((post) => post.id))];
  if (!ids.length) return new Map();
  const rows = await getDb()
    .select({
      postId: postContentVariants.postId,
      body: sql<string>`left(${postContentVariants.body}, ${sql.raw(String(SHAPE_BODY_LIMIT + 1))})`,
    })
    .from(postContentVariants)
    .where(and(inArray(postContentVariants.postId, ids), eq(postContentVariants.position, 0)));
  return new Map(rows.map((row) => [row.postId, row.body]));
}

/**
 * Shapes keyed by post id. A shell's body and media are child rows it does not
 * carry; its flat columns (title, poll, article…) it does.
 */
export async function loadPostShapes(
  candidates: readonly CandidatePost[],
  primary?: Promise<ReadonlyMap<string, string>>,
): Promise<Map<string, PostShape>> {
  const shapes = new Map<string, PostShape>();
  const shells: CandidatePost[] = [];
  for (const post of candidates) {
    if (post._unassembled) shells.push(post);
    else shapes.set(post.id, shapeOfRecord(post));
  }
  if (shells.length === 0) return shapes;

  const ids = shells.map((post) => post.id);
  const db = getDb();
  const [bodyById, media] = await Promise.all([
    primary ?? primaryBodies(shells),
    db
      .select({ postId: postMedia.postId, type: postMedia.type })
      .from(postMedia)
      .where(inArray(postMedia.postId, ids)),
  ]);
  const images = new Set<string>();
  const videos = new Set<string>();
  for (const row of media) (row.type === 'image' ? images : videos).add(row.postId);

  for (const post of shells) {
    shapes.set(post.id, {
      body: bodyById.get(post.id) ?? '',
      title: post.content?.title,
      structured: isStructured(post),
      hasImage: images.has(post.id),
      hasVideo: post.type === PostType.VIDEO || videos.has(post.id),
    });
  }
  return shapes;
}
