/**
 * Every read and write of the story tables (`db/schema/stories.ts`). Who may see what is decided by
 * `services/stories/storyService.ts`; this module only stores and answers.
 *
 * Every read of a story filters on `expires_at > now()` itself: a story past it is gone for every
 * reader, whether or not the sweep has reached its row yet.
 */

import { and, asc, count, desc, eq, gt, inArray, lt, or, sql } from 'drizzle-orm';
import { getDb } from '../postgres';
import { mutes } from '../schema/engagement';
import {
  stories,
  storyAddYours,
  storyCloseFriends,
  storyLikes,
  storyMutes,
  storyOverlays,
  storyReactions,
  storyViews,
} from '../schema/stories';

export type StoryRow = typeof stories.$inferSelect;
export type StoryOverlayRow = typeof storyOverlays.$inferSelect;
export type NewStory = Omit<typeof stories.$inferInsert, 'id' | 'createdAt'>;
export type NewStoryOverlay = Omit<
  typeof storyOverlays.$inferInsert,
  'id' | 'storyId' | 'position'
>;

const active = () => gt(stories.expiresAt, sql`now()`);

/** How many stories `authorId` has up now. */
export async function countActiveStories(authorId: string): Promise<number> {
  const [row] = await getDb()
    .select({ value: count() })
    .from(stories)
    .where(and(eq(stories.oxyUserId, authorId), active()));
  return row?.value ?? 0;
}

/**
 * Store a story and its overlays, in their order, as one write; with `respondsToOverlayId`, as the
 * answer to that "Add yours" sticker.
 */
export async function insertStory(
  story: NewStory,
  overlays: readonly NewStoryOverlay[],
  respondsToOverlayId?: string,
): Promise<{ story: StoryRow; overlays: StoryOverlayRow[] }> {
  return getDb().transaction(async (tx) => {
    const [row] = await tx.insert(stories).values(story).returning();
    if (respondsToOverlayId) {
      await tx
        .insert(storyAddYours)
        .values({ responseStoryId: row.id, overlayId: respondsToOverlayId });
    }
    const layers =
      overlays.length > 0
        ? await tx
            .insert(storyOverlays)
            .values(
              overlays.map((overlay, position) => ({ ...overlay, storyId: row.id, position })),
            )
            .returning()
        : [];
    return { story: row, overlays: layers };
  });
}

/** The stories up now among `ids`. */
export async function findActiveStories(ids: readonly string[]): Promise<StoryRow[]> {
  if (ids.length === 0) return [];
  return getDb()
    .select()
    .from(stories)
    .where(and(inArray(stories.id, [...ids]), active()));
}

/** The stories up now of `authorIds`, each author's oldest first. */
export async function activeStoriesOf(authorIds: readonly string[]): Promise<StoryRow[]> {
  if (authorIds.length === 0) return [];
  return getDb()
    .select()
    .from(stories)
    .where(and(inArray(stories.oxyUserId, [...authorIds]), active()))
    .orderBy(asc(stories.oxyUserId), asc(stories.createdAt), asc(stories.id));
}

/** The overlays of `storyIds`, each story's in drawing order. */
export async function overlaysOf(storyIds: readonly string[]): Promise<StoryOverlayRow[]> {
  if (storyIds.length === 0) return [];
  return getDb()
    .select()
    .from(storyOverlays)
    .where(inArray(storyOverlays.storyId, [...storyIds]))
    .orderBy(asc(storyOverlays.storyId), asc(storyOverlays.position));
}

/** What `viewerId` did with `storyIds`: the ones seen and the ones liked. */
export async function viewerStateOf(
  viewerId: string,
  storyIds: readonly string[],
): Promise<{ seen: Set<string>; liked: Set<string> }> {
  if (storyIds.length === 0) return { seen: new Set(), liked: new Set() };
  const ids = [...storyIds];
  const db = getDb();
  const [seen, liked] = await Promise.all([
    db
      .select({ storyId: storyViews.storyId })
      .from(storyViews)
      .where(and(eq(storyViews.viewerOxyUserId, viewerId), inArray(storyViews.storyId, ids))),
    db
      .select({ storyId: storyLikes.storyId })
      .from(storyLikes)
      .where(and(eq(storyLikes.oxyUserId, viewerId), inArray(storyLikes.storyId, ids))),
  ]);
  return {
    seen: new Set(seen.map((row) => row.storyId)),
    liked: new Set(liked.map((row) => row.storyId)),
  };
}

/** How many people saw each of `storyIds`. */
export async function viewCountsOf(storyIds: readonly string[]): Promise<Map<string, number>> {
  if (storyIds.length === 0) return new Map();
  const rows = await getDb()
    .select({ storyId: storyViews.storyId, value: count() })
    .from(storyViews)
    .where(inArray(storyViews.storyId, [...storyIds]))
    .groupBy(storyViews.storyId);
  return new Map(rows.map((row) => [row.storyId, row.value]));
}

/** Among `ownerIds`, the authors who have `memberId` among their close friends. */
export async function closeFriendOwnersOf(
  memberId: string,
  ownerIds: readonly string[],
): Promise<Set<string>> {
  if (ownerIds.length === 0) return new Set();
  const rows = await getDb()
    .select({ ownerId: storyCloseFriends.ownerOxyUserId })
    .from(storyCloseFriends)
    .where(
      and(
        eq(storyCloseFriends.memberOxyUserId, memberId),
        inArray(storyCloseFriends.ownerOxyUserId, [...ownerIds]),
      ),
    );
  return new Set(rows.map((row) => row.ownerId));
}

/** The authors `viewerId` keeps out of their tray: their story mutes and their account mutes. */
export async function hiddenAuthorsOf(viewerId: string): Promise<Set<string>> {
  const db = getDb();
  const [storyMuted, muted] = await Promise.all([
    db.select({ id: storyMutes.mutedId }).from(storyMutes).where(eq(storyMutes.userId, viewerId)),
    db.select({ id: mutes.mutedId }).from(mutes).where(eq(mutes.userId, viewerId)),
  ]);
  return new Set([...storyMuted, ...muted].map((row) => row.id));
}

/** Mark `storyIds` seen by `viewerId`; a story already seen keeps its first time. */
export async function insertViews(viewerId: string, storyIds: readonly string[]): Promise<void> {
  if (storyIds.length === 0) return;
  await getDb()
    .insert(storyViews)
    .values(storyIds.map((storyId) => ({ storyId, viewerOxyUserId: viewerId })))
    .onConflictDoNothing({ target: [storyViews.storyId, storyViews.viewerOxyUserId] });
}

/** Delete `storyId` if `authorId` wrote it; whether a row went. */
export async function deleteStoryOf(storyId: string, authorId: string): Promise<boolean> {
  const rows = await getDb()
    .delete(stories)
    .where(and(eq(stories.id, storyId), eq(stories.oxyUserId, authorId)))
    .returning({ id: stories.id });
  return rows.length > 0;
}

export interface StoryViewerRow {
  viewerId: string;
  viewedAt: Date;
  liked: boolean;
  reaction: string | null;
}

/** Where a page of "Seen by" starts: after the view that ended the previous one. */
export interface ViewersCursor {
  viewedAt: Date;
  viewerId: string;
}

/** Who saw `storyId`, newest first (then by viewer, so a page boundary is exact), after `cursor`, with their heart and their emoji. */
export async function viewersOf(
  storyId: string,
  limit: number,
  cursor?: ViewersCursor,
): Promise<{ viewers: StoryViewerRow[]; total: number }> {
  const db = getDb();
  const [rows, [totalRow]] = await Promise.all([
    db
      .select({
        viewerId: storyViews.viewerOxyUserId,
        viewedAt: storyViews.viewedAt,
        liked: sql<boolean>`${storyLikes.oxyUserId} is not null`,
        reaction: storyReactions.emoji,
      })
      .from(storyViews)
      .leftJoin(
        storyLikes,
        and(
          eq(storyLikes.storyId, storyViews.storyId),
          eq(storyLikes.oxyUserId, storyViews.viewerOxyUserId),
        ),
      )
      .leftJoin(
        storyReactions,
        and(
          eq(storyReactions.storyId, storyViews.storyId),
          eq(storyReactions.oxyUserId, storyViews.viewerOxyUserId),
        ),
      )
      .where(
        and(
          eq(storyViews.storyId, storyId),
          cursor
            ? or(
                lt(storyViews.viewedAt, cursor.viewedAt),
                and(
                  eq(storyViews.viewedAt, cursor.viewedAt),
                  lt(storyViews.viewerOxyUserId, cursor.viewerId),
                ),
              )
            : undefined,
        ),
      )
      .orderBy(desc(storyViews.viewedAt), desc(storyViews.viewerOxyUserId))
      .limit(limit),
    db.select({ value: count() }).from(storyViews).where(eq(storyViews.storyId, storyId)),
  ]);
  return { viewers: rows, total: totalRow?.value ?? 0 };
}

/** Like `storyId`; whether the heart is new. */
export async function insertLike(storyId: string, userId: string): Promise<boolean> {
  const rows = await getDb()
    .insert(storyLikes)
    .values({ storyId, oxyUserId: userId })
    .onConflictDoNothing({ target: [storyLikes.storyId, storyLikes.oxyUserId] })
    .returning({ storyId: storyLikes.storyId });
  return rows.length > 0;
}

export async function deleteLike(storyId: string, userId: string): Promise<void> {
  await getDb()
    .delete(storyLikes)
    .where(and(eq(storyLikes.storyId, storyId), eq(storyLikes.oxyUserId, userId)));
}

/** Store `userId`'s emoji on `storyId`, replacing the one they sent before. */
export async function upsertReaction(
  storyId: string,
  userId: string,
  emoji: string,
): Promise<void> {
  await getDb()
    .insert(storyReactions)
    .values({ storyId, oxyUserId: userId, emoji })
    .onConflictDoUpdate({
      target: [storyReactions.storyId, storyReactions.oxyUserId],
      set: { emoji, createdAt: sql`now()` },
    });
}

/** `ownerId`'s close friends, newest first. */
export async function closeFriendsOf(ownerId: string): Promise<string[]> {
  const rows = await getDb()
    .select({ id: storyCloseFriends.memberOxyUserId })
    .from(storyCloseFriends)
    .where(eq(storyCloseFriends.ownerOxyUserId, ownerId))
    .orderBy(desc(storyCloseFriends.createdAt));
  return rows.map((row) => row.id);
}

export async function countCloseFriends(ownerId: string): Promise<number> {
  const [row] = await getDb()
    .select({ value: count() })
    .from(storyCloseFriends)
    .where(eq(storyCloseFriends.ownerOxyUserId, ownerId));
  return row?.value ?? 0;
}

export async function insertCloseFriend(ownerId: string, memberId: string): Promise<void> {
  await getDb()
    .insert(storyCloseFriends)
    .values({ ownerOxyUserId: ownerId, memberOxyUserId: memberId })
    .onConflictDoNothing({
      target: [storyCloseFriends.ownerOxyUserId, storyCloseFriends.memberOxyUserId],
    });
}

export async function deleteCloseFriend(ownerId: string, memberId: string): Promise<void> {
  await getDb()
    .delete(storyCloseFriends)
    .where(
      and(
        eq(storyCloseFriends.ownerOxyUserId, ownerId),
        eq(storyCloseFriends.memberOxyUserId, memberId),
      ),
    );
}

/** The authors whose stories `userId` muted, newest first. */
export async function storyMutesOf(userId: string): Promise<string[]> {
  const rows = await getDb()
    .select({ id: storyMutes.mutedId })
    .from(storyMutes)
    .where(eq(storyMutes.userId, userId))
    .orderBy(desc(storyMutes.createdAt));
  return rows.map((row) => row.id);
}

export async function insertStoryMute(userId: string, mutedId: string): Promise<void> {
  await getDb()
    .insert(storyMutes)
    .values({ userId, mutedId })
    .onConflictDoNothing({ target: [storyMutes.userId, storyMutes.mutedId] });
}

export async function deleteStoryMute(userId: string, mutedId: string): Promise<void> {
  await getDb()
    .delete(storyMutes)
    .where(and(eq(storyMutes.userId, userId), eq(storyMutes.mutedId, mutedId)));
}
