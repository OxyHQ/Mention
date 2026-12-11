import { eq } from 'drizzle-orm';
import { getDb } from '../../db/postgres';
import { accountLists } from '../../db/schema/lists';
import { posts } from '../../db/schema/posts';

/**
 * The app's entity pages the web shell has no content for (`/lists/<id>`, `/events/<postId>`): an
 * existing one is the app's page, `noindex` (`appRoutePolicy`), as on `main`; an id that names
 * nothing is a real 404, never a 200 app screen a search engine reads as a soft 404. A starter
 * pack has a page of its own (`starterPackPage.ts`).
 */
export type AppEntityKind = 'lists' | 'events';

/** The static app routes that share an entity's address shape (`/lists/create`). */
export const APP_ENTITY_STATIC_SEGMENTS: Readonly<Record<AppEntityKind, ReadonlySet<string>>> = {
  lists: new Set(['create']),
  events: new Set(),
};

/** Whether the entity behind `/<kind>/<id>` exists (a private list does: it is its owner's page). */
export async function appEntityExists(kind: AppEntityKind, id: string): Promise<boolean> {
  const db = getDb();
  if (kind === 'lists') {
    const [row] = await db
      .select({ id: accountLists.id })
      .from(accountLists)
      .where(eq(accountLists.id, id))
      .limit(1);
    return Boolean(row);
  }
  // An event is a post's (`/events/<postId>`).
  const [row] = await db.select({ id: posts.id }).from(posts).where(eq(posts.id, id)).limit(1);
  return Boolean(row);
}
