import { and, eq } from 'drizzle-orm';
import { getDb } from '../postgres';
import { posts } from '../schema/posts';

/**
 * Whether the post is PUBLIC and published now: what a reader with no session may hear
 * about live (`services/events/PublicPostRooms.ts`).
 */
export async function isPublicPost(postId: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ id: posts.id })
    .from(posts)
    .where(and(eq(posts.id, postId), eq(posts.visibility, 'public'), eq(posts.status, 'published')))
    .limit(1);
  return row !== undefined;
}
