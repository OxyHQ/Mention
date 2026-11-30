/**
 * The shapes of stored posts the judge reads, for a caller that holds only their
 * flat columns: two batched reads, keyed by post id, of the primary body and the
 * media.
 */

import { and, eq, inArray, sql } from 'drizzle-orm';
import { getDb } from '../../../db/postgres';
import { postContentVariants, postMedia } from '../../../db/schema/postContent';
import { SHAPE_BODY_LIMIT, type PostShape } from '../postShape';

/** What a post row already says about its shape. */
export interface PostShell {
  id: string;
  title?: string;
  /** Carries a poll, article, event, room or podcast. */
  structured: boolean;
  /** Typed as a video, whatever media rows it has. */
  video: boolean;
}

/** Shapes keyed by post id, one per shell. */
export async function loadShellShapes(
  shells: readonly PostShell[],
): Promise<Map<string, PostShape>> {
  const shapes = new Map<string, PostShape>();
  if (shells.length === 0) return shapes;

  const ids = shells.map((shell) => shell.id);
  const db = getDb();
  const [bodies, media] = await Promise.all([
    db
      .select({
        postId: postContentVariants.postId,
        // One past the limit, so a longer body is still seen to be longer.
        body: sql<string>`left(${postContentVariants.body}, ${sql.raw(String(SHAPE_BODY_LIMIT + 1))})`,
      })
      .from(postContentVariants)
      .where(and(inArray(postContentVariants.postId, ids), eq(postContentVariants.position, 0))),
    db
      .select({ postId: postMedia.postId, type: postMedia.type })
      .from(postMedia)
      .where(inArray(postMedia.postId, ids)),
  ]);
  const bodyById = new Map(bodies.map((row) => [row.postId, row.body]));
  const images = new Set<string>();
  const videos = new Set<string>();
  for (const row of media) (row.type === 'image' ? images : videos).add(row.postId);

  for (const shell of shells) {
    shapes.set(shell.id, {
      body: bodyById.get(shell.id) ?? '',
      title: shell.title,
      structured: shell.structured,
      hasImage: images.has(shell.id),
      hasVideo: shell.video || videos.has(shell.id),
    });
  }
  return shapes;
}
