/** The accounts a reader asked to be told about (their bell). */

import { eq } from 'drizzle-orm';
import { getDb } from '../../db/postgres';
import { postSubscriptions } from '../../db/schema';

export async function findActivitySubscribedAuthorIds(subscriberId: string): Promise<string[]> {
  const rows = await getDb()
    .select({ authorId: postSubscriptions.authorId })
    .from(postSubscriptions)
    .where(eq(postSubscriptions.subscriberId, subscriberId));
  return rows.map((row) => row.authorId);
}
