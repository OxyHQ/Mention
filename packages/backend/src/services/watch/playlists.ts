/**
 * Playlists: an owner's ordered collections of posts, "Watch later" among them
 * (`playlists`, `playlist_items`). docs/api.mdx "Playlists".
 *
 * WHO SEES WHAT. The owner sees all of theirs. Anyone else sees a `public` or `unlisted` one
 * whose owner's profile they may see (a private profile's playlists are its followers'), and
 * never a `private` one or anyone's "Watch later" — those answer 404, the same as a playlist
 * that does not exist. A post inside a readable playlist is still shown only if the reader may
 * read that post (the route hydrates it through the post ACL).
 *
 * ORDER. Positions are dense, from 0. Every change to a playlist's items runs in one
 * transaction holding the playlist row (`FOR UPDATE`), so two changes at once cannot leave two
 * posts at one place or a gap. A deleted post leaves by cascade and can leave a gap; the next
 * change closes it before it reads a position.
 *
 * "WATCH LATER" is one playlist per owner (`kind = 'watch_later'`), always private, which cannot
 * be renamed or deleted. It is made the first time it is used — read, or added to — through the
 * path id {@link WATCH_LATER_PLAYLIST_ID}; the partial unique index makes two first uses at once
 * make one.
 */

import { and, asc, count, desc, eq, inArray, max, sql, type SQL } from 'drizzle-orm';
import {
  MAX_PLAYLIST_DESCRIPTION_LENGTH,
  MAX_PLAYLIST_ITEMS,
  MAX_PLAYLIST_TITLE_LENGTH,
  MAX_PLAYLISTS_PER_OWNER,
  PLAYLIST_VISIBILITIES,
  WATCH_LATER_PLAYLIST_ID,
  type Playlist,
  type PlaylistItem,
  type PlaylistVisibility,
} from '@mention/shared-types';
import { isForeignKeyViolation, qualified } from '@oxy.so/db';
import { getDb, type DatabaseOrTransaction } from '../../db/postgres';
import { playlistItems, playlists } from '../../db/schema/watch';
import { userSettings } from '../../db/schema/userProfile';
import { ApiError } from '../../utils/error';
import { isCatalogPostId } from './catalogPost';
import { chronoKeyset, decodeChronoCursor, encodeChronoCursor } from '../../utils/chronoCursor';
import { checkFollowAccess, requiresAccessCheck, type OxyClient } from '../../utils/privacyHelpers';

type PlaylistRow = typeof playlists.$inferSelect;

/** The title "Watch later" is made with; the client shows its own localized name. */
const WATCH_LATER_TITLE = 'Watch later';

export const DEFAULT_PLAYLIST_PAGE_LIMIT = 20;
export const MAX_PLAYLIST_PAGE_LIMIT = 50;
export const DEFAULT_PLAYLIST_ITEMS_LIMIT = 30;
export const MAX_PLAYLIST_ITEMS_LIMIT = 100;

/** Whether the reader may read a post (`canRequestReadPost`, bound to the request). */
export type CanReadPost = (postId: string) => Promise<boolean>;

function notFound(): ApiError {
  return new ApiError(404, 'Playlist not found', 'PLAYLIST_NOT_FOUND');
}

// ---------------------------------------------------------------------------
// Input
// ---------------------------------------------------------------------------

/** A post id from a body or a path: a non-empty string of at most 128 characters. */
export function parsePostId(value: unknown, field = 'postId'): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > 128) {
    throw new ApiError(400, `${field} is required`, 'INVALID_POST_ID');
  }
  return value.trim();
}

function parseTitle(value: unknown): string {
  const title = typeof value === 'string' ? value.trim() : '';
  if (title.length === 0 || title.length > MAX_PLAYLIST_TITLE_LENGTH) {
    throw new ApiError(
      400,
      `title must be 1 to ${MAX_PLAYLIST_TITLE_LENGTH} characters`,
      'INVALID_TITLE',
    );
  }
  return title;
}

function parseDescription(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string' || value.length > MAX_PLAYLIST_DESCRIPTION_LENGTH) {
    throw new ApiError(
      400,
      `description must be text of at most ${MAX_PLAYLIST_DESCRIPTION_LENGTH} characters`,
      'INVALID_DESCRIPTION',
    );
  }
  const description = value.trim();
  return description === '' ? null : description;
}

function parseVisibility(value: unknown): PlaylistVisibility {
  if (typeof value === 'string' && (PLAYLIST_VISIBILITIES as readonly string[]).includes(value)) {
    return value as PlaylistVisibility;
  }
  throw new ApiError(
    400,
    `visibility must be one of: ${PLAYLIST_VISIBILITIES.join(', ')}`,
    'INVALID_VISIBILITY',
  );
}

function parsePosition(value: unknown): number {
  const position = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  if (typeof position !== 'number' || !Number.isInteger(position) || position < 0) {
    throw new ApiError(400, 'position must be an integer from 0', 'INVALID_POSITION');
  }
  return position;
}

/**
 * A post a playlist may hold: one the owner may read, and never a catalog film, which is read and
 * acted on as any post but never listed as one (docs/film-catalog.md). Anything else is not found.
 */
async function assertListablePost(postId: string, canRead: CanReadPost): Promise<void> {
  if (!(await canRead(postId)) || (await isCatalogPostId(postId)))
    throw new ApiError(404, 'Post not found', 'POST_NOT_FOUND');
}

async function parseCoverPostId(value: unknown, canRead: CanReadPost): Promise<string | null> {
  if (value === null) return null;
  const postId = parsePostId(value, 'coverPostId');
  await assertListablePost(postId, canRead);
  return postId;
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/**
 * Each playlist's item count and first post, in one statement. The first post is the cover of a
 * playlist whose owner chose none.
 */
async function itemSummaries(
  ids: readonly string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<Map<string, { itemCount: number; firstPostId: string | null }>> {
  const summaries = new Map<string, { itemCount: number; firstPostId: string | null }>();
  if (ids.length === 0) return summaries;
  const rows = await db
    .select({
      playlistId: playlistItems.playlistId,
      itemCount: count(),
      firstPostId: sql<
        string | null
      >`(array_agg(${playlistItems.postId} order by ${playlistItems.position}, ${playlistItems.postId}))[1]`,
    })
    .from(playlistItems)
    .where(inArray(playlistItems.playlistId, [...ids]))
    .groupBy(playlistItems.playlistId);
  for (const row of rows) {
    summaries.set(row.playlistId, {
      itemCount: Number(row.itemCount),
      firstPostId: row.firstPostId,
    });
  }
  return summaries;
}

function toPlaylist(
  row: PlaylistRow,
  summary: { itemCount: number; firstPostId: string | null } | undefined,
): Playlist {
  return {
    id: row.id,
    ownerId: row.ownerOxyUserId,
    kind: row.kind,
    title: row.title,
    description: row.description,
    visibility: row.visibility,
    coverPostId: row.coverPostId ?? summary?.firstPostId ?? null,
    itemCount: summary?.itemCount ?? 0,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

async function toPlaylists(rows: PlaylistRow[]): Promise<Playlist[]> {
  const summaries = await itemSummaries(rows.map((row) => row.id));
  return rows.map((row) => toPlaylist(row, summaries.get(row.id)));
}

export async function describePlaylist(row: PlaylistRow): Promise<Playlist> {
  const [playlist] = await toPlaylists([row]);
  return playlist;
}

async function findWatchLater(
  ownerId: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<PlaylistRow | undefined> {
  const [row] = await db
    .select()
    .from(playlists)
    .where(and(eq(playlists.ownerOxyUserId, ownerId), eq(playlists.kind, 'watch_later')))
    .limit(1);
  return row;
}

/** The owner's "Watch later", made now if this is its first use. */
export async function getOrCreateWatchLater(ownerId: string): Promise<PlaylistRow> {
  const existing = await findWatchLater(ownerId);
  if (existing) return existing;
  // Two first uses at once: the partial unique index lets one insert win; the other re-reads it.
  await getDb()
    .insert(playlists)
    .values({
      ownerOxyUserId: ownerId,
      kind: 'watch_later',
      title: WATCH_LATER_TITLE,
      visibility: 'private',
    })
    .onConflictDoNothing();
  const created = await findWatchLater(ownerId);
  if (!created) throw new Error('Watch later was neither found nor created');
  return created;
}

async function loadPlaylist(id: string, db: DatabaseOrTransaction = getDb()) {
  const [row] = await db.select().from(playlists).where(eq(playlists.id, id)).limit(1);
  return row;
}

/** Whether the viewer may see the owner's profile: theirs, a public one, or one they follow. */
async function ownerProfileVisible(
  ownerId: string,
  viewerId: string | undefined,
  oxyClient: OxyClient | undefined,
): Promise<boolean> {
  if (viewerId === ownerId) return true;
  const [settings] = await getDb()
    .select({ profileVisibility: userSettings.privacyProfileVisibility })
    .from(userSettings)
    .where(eq(userSettings.oxyUserId, ownerId))
    .limit(1);
  if (!requiresAccessCheck(settings?.profileVisibility)) return true;
  if (!viewerId) return false;
  return checkFollowAccess(viewerId, ownerId, oxyClient);
}

/**
 * A playlist this viewer may open, or a 404. `watch-later` is the viewer's own (made now if
 * new), and needs a signed-in viewer.
 */
export async function readablePlaylist(
  id: string,
  viewerId: string | undefined,
  oxyClient: OxyClient | undefined,
): Promise<PlaylistRow> {
  if (id === WATCH_LATER_PLAYLIST_ID) {
    if (!viewerId) throw new ApiError(401, 'Unauthorized', 'UNAUTHORIZED');
    return getOrCreateWatchLater(viewerId);
  }
  const row = await loadPlaylist(id);
  if (!row) throw notFound();
  if (row.ownerOxyUserId === viewerId) return row;
  if (row.kind === 'watch_later' || row.visibility === 'private') throw notFound();
  if (!(await ownerProfileVisible(row.ownerOxyUserId, viewerId, oxyClient))) throw notFound();
  return row;
}

/** The owner's playlist for a change, or a 404 (someone else's playlist is not disclosed). */
async function ownedPlaylist(ownerId: string, id: string): Promise<PlaylistRow> {
  if (id === WATCH_LATER_PLAYLIST_ID) return getOrCreateWatchLater(ownerId);
  const row = await loadPlaylist(id);
  if (!row || row.ownerOxyUserId !== ownerId) throw notFound();
  return row;
}

/** `(created_at, id)` newest first: one owner's playlists, all of them or the public ones. */
async function pagePlaylists(
  where: SQL,
  cursor: string | undefined,
  limit: number,
): Promise<{ playlists: Playlist[]; hasMore: boolean; nextCursor?: string }> {
  const anchor = cursor === undefined ? undefined : decodeChronoCursor(cursor);
  if (cursor !== undefined && !anchor) throw new ApiError(400, 'Invalid cursor', 'INVALID_CURSOR');
  const rows = await getDb()
    .select()
    .from(playlists)
    .where(and(where, anchor ? chronoKeyset(playlists, anchor) : undefined))
    .orderBy(desc(playlists.createdAt), desc(playlists.id))
    .limit(limit + 1);
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    playlists: await toPlaylists(page),
    hasMore,
    ...(hasMore && last ? { nextCursor: encodeChronoCursor(last.createdAt, last.id) } : {}),
  };
}

/** The owner's own playlists, "Watch later" included once it exists. */
export function listOwnPlaylists(ownerId: string, cursor: string | undefined, limit: number) {
  return pagePlaylists(eq(playlists.ownerOxyUserId, ownerId), cursor, limit);
}

/** Someone's public playlists, as this viewer may see them (none, for a profile they may not). */
export async function listPublicPlaylists(
  ownerId: string,
  viewerId: string | undefined,
  oxyClient: OxyClient | undefined,
  cursor: string | undefined,
  limit: number,
) {
  if (!(await ownerProfileVisible(ownerId, viewerId, oxyClient))) {
    return { playlists: [], hasMore: false };
  }
  return pagePlaylists(
    and(
      eq(playlists.ownerOxyUserId, ownerId),
      eq(playlists.kind, 'playlist'),
      eq(playlists.visibility, 'public'),
    ) as SQL,
    cursor,
    limit,
  );
}

function encodeItemCursor(position: number, postId: string): string {
  return Buffer.from(JSON.stringify({ p: position, i: postId }), 'utf8').toString('base64url');
}

function decodeItemCursor(cursor: string): { position: number; postId: string } | undefined {
  if (cursor.length > 512 || !/^[A-Za-z0-9_-]+$/.test(cursor)) return undefined;
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as {
      p?: unknown;
      i?: unknown;
    };
    return typeof parsed.p === 'number' &&
      Number.isInteger(parsed.p) &&
      parsed.p >= 0 &&
      typeof parsed.i === 'string' &&
      parsed.i.length > 0
      ? { position: parsed.p, postId: parsed.i }
      : undefined;
  } catch {
    return undefined;
  }
}

/** One page of a playlist's posts in playlist order, without the posts themselves. */
export async function playlistItemsPage(
  playlistId: string,
  cursor: string | undefined,
  limit: number,
): Promise<{ items: PlaylistItem[]; hasMore: boolean; nextCursor?: string }> {
  const anchor = cursor === undefined ? undefined : decodeItemCursor(cursor);
  if (cursor !== undefined && !anchor) throw new ApiError(400, 'Invalid cursor', 'INVALID_CURSOR');
  const rows = await getDb()
    .select({
      postId: playlistItems.postId,
      position: playlistItems.position,
      addedAt: playlistItems.addedAt,
    })
    .from(playlistItems)
    .where(
      and(
        eq(playlistItems.playlistId, playlistId),
        anchor
          ? sql`(${playlistItems.position}, ${playlistItems.postId}) > (${anchor.position}::integer, ${anchor.postId}::text)`
          : undefined,
      ),
    )
    .orderBy(asc(playlistItems.position), asc(playlistItems.postId))
    .limit(limit + 1);
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map((row) => ({
      postId: row.postId,
      position: row.position,
      addedAt: row.addedAt.toISOString(),
    })),
    hasMore,
    ...(hasMore && last ? { nextCursor: encodeItemCursor(last.position, last.postId) } : {}),
  };
}

/** Which of the owner's playlists hold a post. */
export async function playlistsContaining(ownerId: string, postId: string): Promise<string[]> {
  const rows = await getDb()
    .select({ id: playlists.id })
    .from(playlistItems)
    .innerJoin(playlists, eq(playlists.id, playlistItems.playlistId))
    .where(and(eq(playlistItems.postId, postId), eq(playlists.ownerOxyUserId, ownerId)));
  return rows.map((row) => row.id);
}

// ---------------------------------------------------------------------------
// Changing a playlist
// ---------------------------------------------------------------------------

export async function createPlaylist(
  ownerId: string,
  body: unknown,
  canRead: CanReadPost,
): Promise<Playlist> {
  const input = (body ?? {}) as Record<string, unknown>;
  const title = parseTitle(input.title);
  const description = parseDescription(input.description);
  const visibility = input.visibility === undefined ? 'private' : parseVisibility(input.visibility);
  const coverPostId =
    input.coverPostId === undefined ? null : await parseCoverPostId(input.coverPostId, canRead);

  const [{ owned }] = await getDb()
    .select({ owned: count() })
    .from(playlists)
    .where(eq(playlists.ownerOxyUserId, ownerId));
  if (Number(owned) >= MAX_PLAYLISTS_PER_OWNER) {
    throw new ApiError(
      409,
      `An account can have at most ${MAX_PLAYLISTS_PER_OWNER} playlists`,
      'PLAYLIST_LIMIT',
    );
  }

  const [row] = await getDb()
    .insert(playlists)
    .values({
      ownerOxyUserId: ownerId,
      kind: 'playlist',
      title,
      description,
      visibility,
      coverPostId,
    })
    .returning();
  return toPlaylist(row, undefined);
}

export async function updatePlaylist(
  ownerId: string,
  id: string,
  body: unknown,
  canRead: CanReadPost,
): Promise<Playlist> {
  const row = await ownedPlaylist(ownerId, id);
  const input = (body ?? {}) as Record<string, unknown>;
  const patch: Partial<Pick<PlaylistRow, 'title' | 'description' | 'visibility' | 'coverPostId'>> =
    {};
  if (row.kind === 'watch_later') {
    if (
      input.title !== undefined ||
      input.description !== undefined ||
      input.visibility !== undefined
    ) {
      throw new ApiError(400, 'Watch later cannot be renamed or shared', 'WATCH_LATER_FIXED');
    }
  } else {
    if (input.title !== undefined) patch.title = parseTitle(input.title);
    if (input.description !== undefined) patch.description = parseDescription(input.description);
    if (input.visibility !== undefined) patch.visibility = parseVisibility(input.visibility);
  }
  if (input.coverPostId !== undefined) {
    patch.coverPostId = await parseCoverPostId(input.coverPostId, canRead);
  }
  if (Object.keys(patch).length === 0) return describePlaylist(row);
  const [updated] = await getDb()
    .update(playlists)
    .set({ ...patch, updatedAt: new Date() })
    .where(eq(playlists.id, row.id))
    .returning();
  return describePlaylist(updated);
}

export async function deletePlaylist(ownerId: string, id: string): Promise<void> {
  const row = await ownedPlaylist(ownerId, id);
  if (row.kind === 'watch_later') {
    throw new ApiError(400, 'Watch later cannot be deleted', 'WATCH_LATER_FIXED');
  }
  await getDb().delete(playlists).where(eq(playlists.id, row.id));
}

/**
 * Run `change` holding the playlist row, with the playlist's item count, then mark the playlist
 * changed. Every change to a playlist's items goes through here.
 */
async function withLockedPlaylist<T>(
  row: PlaylistRow,
  change: (tx: DatabaseOrTransaction, itemCount: number) => Promise<T>,
): Promise<T> {
  return getDb().transaction(async (tx) => {
    const [locked] = await tx
      .select({ id: playlists.id })
      .from(playlists)
      .where(eq(playlists.id, row.id))
      .for('update');
    if (!locked) throw notFound();
    const [{ items, last }] = await tx
      .select({ items: count(), last: max(playlistItems.position) })
      .from(playlistItems)
      .where(eq(playlistItems.playlistId, row.id));
    const itemCount = Number(items);
    // A deleted post leaves its playlists by cascade, which leaves a hole in the numbering.
    // Close it first, so every change below reads a dense 0..n-1.
    if (itemCount > 0 && last !== itemCount - 1) {
      await renumber(tx, row.id, await orderedPostIds(tx, row.id));
    }
    const result = await change(tx, itemCount);
    await tx.update(playlists).set({ updatedAt: new Date() }).where(eq(playlists.id, row.id));
    return result;
  });
}

/**
 * Add a post the owner may read, at `position` or the end. Adding a post that is already there
 * leaves it where it is (`added: false`).
 */
export async function addPlaylistItem(
  ownerId: string,
  id: string,
  body: unknown,
  canRead: CanReadPost,
): Promise<{ playlist: Playlist; item: PlaylistItem; added: boolean }> {
  const input = (body ?? {}) as Record<string, unknown>;
  const postId = parsePostId(input.postId);
  const requested = input.position === undefined ? undefined : parsePosition(input.position);
  const row = await ownedPlaylist(ownerId, id);
  await assertListablePost(postId, canRead);

  try {
    const { item, added } = await withLockedPlaylist(row, async (tx, itemCount) => {
      const [existing] = await tx
        .select({ position: playlistItems.position, addedAt: playlistItems.addedAt })
        .from(playlistItems)
        .where(and(eq(playlistItems.playlistId, row.id), eq(playlistItems.postId, postId)));
      if (existing) {
        return {
          item: { postId, position: existing.position, addedAt: existing.addedAt.toISOString() },
          added: false,
        };
      }
      if (itemCount >= MAX_PLAYLIST_ITEMS) {
        throw new ApiError(
          409,
          `A playlist holds at most ${MAX_PLAYLIST_ITEMS} posts`,
          'PLAYLIST_FULL',
        );
      }
      const position = Math.min(requested ?? itemCount, itemCount);
      if (position < itemCount) {
        await tx
          .update(playlistItems)
          .set({ position: sql`${playlistItems.position} + 1` })
          .where(
            and(
              eq(playlistItems.playlistId, row.id),
              sql`${playlistItems.position} >= ${position}`,
            ),
          );
      }
      const [inserted] = await tx
        .insert(playlistItems)
        .values({ playlistId: row.id, postId, position })
        .returning({ addedAt: playlistItems.addedAt });
      return { item: { postId, position, addedAt: inserted.addedAt.toISOString() }, added: true };
    });
    return { playlist: await describePlaylist(row), item, added };
  } catch (error) {
    if (isForeignKeyViolation(error)) throw new ApiError(404, 'Post not found', 'POST_NOT_FOUND');
    throw error;
  }
}

/** Take a post out; the posts after it move up one. `false` when it was not there. */
export async function removePlaylistItem(
  ownerId: string,
  id: string,
  postId: string,
): Promise<{ playlist: Playlist; removed: boolean }> {
  const row = await ownedPlaylist(ownerId, id);
  const removed = await withLockedPlaylist(row, async (tx) => {
    const [gone] = await tx
      .delete(playlistItems)
      .where(and(eq(playlistItems.playlistId, row.id), eq(playlistItems.postId, postId)))
      .returning({ position: playlistItems.position });
    if (!gone) return false;
    await tx
      .update(playlistItems)
      .set({ position: sql`${playlistItems.position} - 1` })
      .where(
        and(
          eq(playlistItems.playlistId, row.id),
          sql`${playlistItems.position} > ${gone.position}`,
        ),
      );
    return true;
  });
  return { playlist: await describePlaylist(row), removed };
}

/** The playlist's post ids in order. */
async function orderedPostIds(tx: DatabaseOrTransaction, playlistId: string): Promise<string[]> {
  const rows = await tx
    .select({ postId: playlistItems.postId })
    .from(playlistItems)
    .where(eq(playlistItems.playlistId, playlistId))
    .orderBy(asc(playlistItems.position), asc(playlistItems.postId));
  return rows.map((row) => row.postId);
}

/** Number the playlist's posts 0..n-1 in the given order, in one statement. */
async function renumber(tx: DatabaseOrTransaction, playlistId: string, postIds: readonly string[]) {
  if (postIds.length === 0) return;
  await tx.execute(sql`update ${playlistItems}
    set position = ordered.ordinality - 1
    from unnest(${sql.param([...postIds])}::text[]) with ordinality as ordered(post_id, ordinality)
    where ${qualified(playlistItems.playlistId)} = ${playlistId}
      and ${qualified(playlistItems.postId)} = ordered.post_id`);
}

/**
 * Move one post (`postId` to `position`, clamped to the end), or set the whole order (`postIds`:
 * every post of the playlist exactly once).
 */
export async function reorderPlaylistItems(
  ownerId: string,
  id: string,
  body: unknown,
): Promise<Playlist> {
  const input = (body ?? {}) as Record<string, unknown>;
  const row = await ownedPlaylist(ownerId, id);

  if (input.postIds !== undefined) {
    if (
      !Array.isArray(input.postIds) ||
      input.postIds.length > MAX_PLAYLIST_ITEMS ||
      !input.postIds.every((value) => typeof value === 'string' && value.length > 0)
    ) {
      throw new ApiError(400, 'postIds must be a list of post ids', 'INVALID_ORDER');
    }
    const order = input.postIds as string[];
    await withLockedPlaylist(row, async (tx) => {
      const current = await orderedPostIds(tx, row.id);
      const wanted = new Set(order);
      if (
        wanted.size !== order.length ||
        order.length !== current.length ||
        !current.every((postId) => wanted.has(postId))
      ) {
        throw new ApiError(
          400,
          'postIds must name every post of the playlist exactly once',
          'INVALID_ORDER',
        );
      }
      await renumber(tx, row.id, order);
    });
    return describePlaylist(row);
  }

  const postId = parsePostId(input.postId);
  const position = parsePosition(input.position);
  await withLockedPlaylist(row, async (tx) => {
    const current = await orderedPostIds(tx, row.id);
    const from = current.indexOf(postId);
    if (from < 0)
      throw new ApiError(404, 'Post is not in this playlist', 'PLAYLIST_ITEM_NOT_FOUND');
    current.splice(from, 1);
    current.splice(Math.min(position, current.length), 0, postId);
    await renumber(tx, row.id, current);
  });
  return describePlaylist(row);
}
