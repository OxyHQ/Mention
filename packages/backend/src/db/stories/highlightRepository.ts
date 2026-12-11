/**
 * Every read and write of a person's story archive and highlights (`db/schema/stories.ts`). Who may
 * see what is decided by `services/stories/highlightService.ts`; this module only stores and
 * answers. Unlike `storyRepository.ts`, nothing here filters on `expires_at`: a story that came
 * down is still its author's, in their archive and in their highlights.
 */

import { and, asc, count, desc, eq, inArray, lt, or } from 'drizzle-orm';
import { getDb } from '../postgres';
import { stories, storyHighlightItems, storyHighlights } from '../schema/stories';
import type { StoryRow } from './storyRepository';

export type StoryHighlightRow = typeof storyHighlights.$inferSelect;
export type StoryHighlightItemRow = typeof storyHighlightItems.$inferSelect;

/** Where a page of the archive starts: after the story that ended the previous one. */
export interface ArchiveCursor {
  expiresAt: Date;
  id: string;
}

/**
 * One page of `authorId`'s stories, up now or down, newest first (by `expires_at`, which is
 * `created_at` + 24 h, so `stories_author_expiry_idx` serves it), after `cursor`.
 */
export async function archivePage(
  authorId: string,
  limit: number,
  cursor?: ArchiveCursor,
): Promise<StoryRow[]> {
  const after = cursor
    ? or(
        lt(stories.expiresAt, cursor.expiresAt),
        and(eq(stories.expiresAt, cursor.expiresAt), lt(stories.id, cursor.id)),
      )
    : undefined;
  return getDb()
    .select()
    .from(stories)
    .where(and(eq(stories.oxyUserId, authorId), after))
    .orderBy(desc(stories.expiresAt), desc(stories.id))
    .limit(limit);
}

/** Among `ids`, the stories `authorId` wrote, up now or down. */
export async function authoredStories(
  authorId: string,
  ids: readonly string[],
): Promise<StoryRow[]> {
  if (ids.length === 0) return [];
  return getDb()
    .select()
    .from(stories)
    .where(and(eq(stories.oxyUserId, authorId), inArray(stories.id, [...ids])));
}

/** The stories `ids`, up now or down, whoever wrote them. */
export async function storiesById(ids: readonly string[]): Promise<StoryRow[]> {
  if (ids.length === 0) return [];
  return getDb()
    .select()
    .from(stories)
    .where(inArray(stories.id, [...ids]));
}

/**
 * Whether `authorId` has any story, up now or down: their archive is not empty, so there is
 * something to make a highlight from (`stories_author_expiry_idx` answers it with one row).
 */
export async function hasArchivedStory(authorId: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ id: stories.id })
    .from(stories)
    .where(eq(stories.oxyUserId, authorId))
    .limit(1);
  return row !== undefined;
}

/** `authorId`'s highlights, newest first. */
export async function highlightsOf(authorId: string): Promise<StoryHighlightRow[]> {
  return getDb()
    .select()
    .from(storyHighlights)
    .where(eq(storyHighlights.oxyUserId, authorId))
    .orderBy(desc(storyHighlights.createdAt), desc(storyHighlights.id));
}

/** How many highlights `authorId` keeps. */
export async function countHighlights(authorId: string): Promise<number> {
  const [row] = await getDb()
    .select({ value: count() })
    .from(storyHighlights)
    .where(eq(storyHighlights.oxyUserId, authorId));
  return row?.value ?? 0;
}

/** One highlight, or none. */
export async function findHighlight(id: string): Promise<StoryHighlightRow | undefined> {
  const [row] = await getDb().select().from(storyHighlights).where(eq(storyHighlights.id, id));
  return row;
}

/** The items of `highlightIds`, each highlight's in order. */
export async function highlightItemsOf(
  highlightIds: readonly string[],
): Promise<StoryHighlightItemRow[]> {
  if (highlightIds.length === 0) return [];
  return getDb()
    .select()
    .from(storyHighlightItems)
    .where(inArray(storyHighlightItems.highlightId, [...highlightIds]))
    .orderBy(asc(storyHighlightItems.highlightId), asc(storyHighlightItems.position));
}

/** What a new highlight stores. */
export interface NewHighlight {
  oxyUserId: string;
  title: string;
  coverStoryId: string | null;
  coverMediaId: string | null;
}

/** Store a highlight and its stories, in their order, as one write. */
export async function insertHighlight(
  highlight: NewHighlight,
  storyIds: readonly string[],
): Promise<StoryHighlightRow> {
  return getDb().transaction(async (tx) => {
    const [row] = await tx.insert(storyHighlights).values(highlight).returning();
    await tx
      .insert(storyHighlightItems)
      .values(storyIds.map((storyId, position) => ({ highlightId: row.id, storyId, position })));
    return row;
  });
}

/** What an edit changes: each field present is written; `storyIds` replaces the stories and their order. */
export interface HighlightChange {
  title?: string;
  coverStoryId?: string | null;
  coverMediaId?: string | null;
  storyIds?: readonly string[];
}

/**
 * Apply `change` to `id` if `authorId` owns it, as one write; the row as it now is, or none when it
 * is not theirs.
 */
export async function updateHighlightOf(
  id: string,
  authorId: string,
  change: HighlightChange,
): Promise<StoryHighlightRow | undefined> {
  return getDb().transaction(async (tx) => {
    const [row] = await tx
      .update(storyHighlights)
      .set({
        ...(change.title !== undefined ? { title: change.title } : {}),
        ...(change.coverStoryId !== undefined ? { coverStoryId: change.coverStoryId } : {}),
        ...(change.coverMediaId !== undefined ? { coverMediaId: change.coverMediaId } : {}),
        // Named even when only the stories change, so the write always has a column to set.
        updatedAt: new Date(),
      })
      .where(and(eq(storyHighlights.id, id), eq(storyHighlights.oxyUserId, authorId)))
      .returning();
    if (!row) return undefined;
    if (change.storyIds) {
      await tx.delete(storyHighlightItems).where(eq(storyHighlightItems.highlightId, id));
      await tx
        .insert(storyHighlightItems)
        .values(
          change.storyIds.map((storyId, position) => ({ highlightId: id, storyId, position })),
        );
    }
    return row;
  });
}

/** Delete `id` if `authorId` owns it (its items cascade); whether a row went. */
export async function deleteHighlightOf(id: string, authorId: string): Promise<boolean> {
  const rows = await getDb()
    .delete(storyHighlights)
    .where(and(eq(storyHighlights.id, id), eq(storyHighlights.oxyUserId, authorId)))
    .returning({ id: storyHighlights.id });
  return rows.length > 0;
}
