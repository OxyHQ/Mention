/**
 * A person's story archive and their highlights (docs/api.mdx "Highlights").
 *
 * ## The archive
 *
 * Every story a person made, up now or down, newest first, for that person alone: a story that
 * came down is never shown to anyone else again except through a highlight.
 *
 * ## Who sees a highlight
 *
 * Its author always (an emptied one too, so they can mend or delete it). Anyone else sees the
 * stories of it they could see were the stories up — the profile's own rules (no block either way,
 * not a private account they do not follow) and each story's audience (`visibleStories`) — and a
 * highlight none of whose stories they may see does not exist for them. So a close-friends story in
 * a highlight still shows to close friends only.
 *
 * ## The cover
 *
 * The author's choice, when the reader may see it: an image they uploaded, or one of the
 * highlight's stories. Otherwise the first story the reader may see.
 */

import {
  MAX_STORY_HIGHLIGHT_ITEMS,
  MAX_STORY_HIGHLIGHT_TITLE_LENGTH,
  MAX_STORY_HIGHLIGHTS,
  STORY_ARCHIVE_PAGE_SIZE,
  type CreateStoryHighlightRequest,
  type StoryArchiveResponse,
  type HydratedStoryHighlight,
  type StoryHighlightResponse,
  type UpdateStoryHighlightRequest,
} from '@mention/shared-types';
import {
  archivePage,
  authoredStories,
  countHighlights,
  deleteHighlightOf,
  findHighlight,
  highlightItemsOf,
  highlightsOf,
  insertHighlight,
  storiesById,
  updateHighlightOf,
  type ArchiveCursor,
  type HighlightChange,
  type StoryHighlightRow,
} from '../../db/stories/highlightRepository';
import type { StoryRow } from '../../db/stories/storyRepository';
import { ApiError } from '../../utils/error';
import { resolveKnownUsers } from '../../utils/knownUsers';
import { resolveMediaItems } from '../../utils/mediaResolver';
import { ensurePostMediaPublic } from '../posts/access/postMediaVisibility';
import { hydrateStories, visibleStories, type StoryReader } from './storyService';

function badRequest(message: string, code = 'INVALID_HIGHLIGHT'): never {
  throw new ApiError(400, message, code);
}

function notFound(): never {
  throw new ApiError(404, 'Highlight not found', 'HIGHLIGHT_NOT_FOUND');
}

/** An archive cursor as the wire carries it: base64url of `<expiresAt ISO>|<id>`. */
export function encodeArchiveCursor(cursor: ArchiveCursor): string {
  return Buffer.from(`${cursor.expiresAt.toISOString()}|${cursor.id}`).toString('base64url');
}

/** A cursor from the wire, or a 400 for one this service never wrote. */
export function decodeArchiveCursor(value: unknown): ArchiveCursor | undefined {
  if (value == null || value === '') return undefined;
  if (typeof value !== 'string' || value.length > 200) badRequest('Bad cursor', 'INVALID_CURSOR');
  const [iso, id] = Buffer.from(value, 'base64url').toString('utf8').split('|');
  const expiresAt = new Date(iso ?? '');
  if (!id || Number.isNaN(expiresAt.getTime())) badRequest('Bad cursor', 'INVALID_CURSOR');
  return { expiresAt, id };
}

/** `GET /stories/archive`: one page of the reader's own stories, newest first. */
export async function storyArchive(
  reader: StoryReader,
  cursor: unknown,
): Promise<StoryArchiveResponse> {
  // One more than a page tells whether another follows.
  const rows = await archivePage(
    reader.viewerId,
    STORY_ARCHIVE_PAGE_SIZE + 1,
    decodeArchiveCursor(cursor),
  );
  const page = rows.slice(0, STORY_ARCHIVE_PAGE_SIZE);
  const last = page[page.length - 1];
  return {
    items: await hydrateStories(reader, page),
    ...(rows.length > STORY_ARCHIVE_PAGE_SIZE && last
      ? { nextCursor: encodeArchiveCursor({ expiresAt: last.expiresAt, id: last.id }) }
      : {}),
  };
}

/** A highlight's title, trimmed: 1 to `MAX_STORY_HIGHLIGHT_TITLE_LENGTH` characters. */
export function parseTitle(value: unknown): string {
  if (typeof value !== 'string') badRequest('title must be a string');
  const title = value.trim();
  if (title.length === 0) badRequest('A highlight needs a title');
  if ([...title].length > MAX_STORY_HIGHLIGHT_TITLE_LENGTH) badRequest('title is too long');
  return title;
}

/** A highlight's stories: 1 to `MAX_STORY_HIGHLIGHT_ITEMS` ids, each once, in order. */
export function parseStoryIds(value: unknown): string[] {
  if (!Array.isArray(value) || value.some((id) => typeof id !== 'string' || id.length === 0)) {
    badRequest('storyIds must be a list of story ids');
  }
  const ids = [...new Set(value as string[])];
  if (ids.length === 0) badRequest('A highlight needs at least one story');
  if (ids.length > MAX_STORY_HIGHLIGHT_ITEMS) badRequest('Too many stories in one highlight');
  return ids;
}

/**
 * A cover choice: a story id, an Oxy file id, or neither (`null` in an edit clears the choice;
 * absent in an edit leaves it). Never both.
 */
export function parseCover(input: { coverStoryId?: unknown; coverMediaId?: unknown }): {
  coverStoryId?: string | null;
  coverMediaId?: string | null;
} {
  const pick = (value: unknown, field: string): string | null | undefined => {
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    if (typeof value !== 'string' || value.length > 128) badRequest(`${field} must be an id`);
    return value;
  };
  const coverStoryId = pick(input.coverStoryId, 'coverStoryId');
  const coverMediaId = pick(input.coverMediaId, 'coverMediaId');
  if (coverStoryId && coverMediaId) badRequest('A cover is a story or an image, not both');
  if (coverMediaId && /^https?:\/\//i.test(coverMediaId)) {
    badRequest('coverMediaId must be an Oxy file id');
  }
  // Choosing one kind of cover clears the other.
  return {
    ...(coverStoryId !== undefined ? { coverStoryId } : coverMediaId ? { coverStoryId: null } : {}),
    ...(coverMediaId !== undefined ? { coverMediaId } : coverStoryId ? { coverMediaId: null } : {}),
  };
}

/** The ids among `ids` that are not the author's stories, or a 400 naming them. */
async function requireAuthored(authorId: string, ids: readonly string[]): Promise<void> {
  const found = new Set((await authoredStories(authorId, ids)).map((row) => row.id));
  if (ids.some((id) => !found.has(id))) {
    badRequest('Every story must be one of your own', 'STORY_NOT_IN_ARCHIVE');
  }
}

/** Make an uploaded cover image public, as a story's own media is (it renders from the CDN). */
async function publishCover(reader: StoryReader, mediaId: string | null | undefined) {
  if (mediaId) await ensurePostMediaPublic(reader.req, { media: [{ id: mediaId, type: 'image' }] });
}

/**
 * A story's picture for a cover: its image, or its video's still; none for words on a colour, nor
 * for a shared post (whose picture is the post's, resolved per reader, never a cover's).
 */
function storyPicture(row: StoryRow): string | undefined {
  if ((row.kind !== 'image' && row.kind !== 'video') || !row.mediaId) return undefined;
  const [media] = resolveMediaItems([{ id: row.mediaId, type: row.kind }]);
  return row.kind === 'video' ? (media?.posterUrl ?? media?.url) : media?.url;
}

/**
 * `highlight` as `reader` receives it, given its stories the reader may see (in order): the
 * cover resolved, and the author's choice of cover for the author alone.
 */
export function toHighlight(
  reader: StoryReader,
  highlight: StoryHighlightRow,
  visible: readonly StoryRow[],
): HydratedStoryHighlight {
  const isOwn = highlight.oxyUserId === reader.viewerId;
  const chosen = highlight.coverStoryId
    ? visible.find((row) => row.id === highlight.coverStoryId)
    : undefined;
  const uploaded = highlight.coverMediaId
    ? resolveMediaItems([{ id: highlight.coverMediaId, type: 'image' }])[0]?.url
    : undefined;
  const coverStory = chosen ?? (uploaded ? undefined : visible[0]);
  const coverUrl = uploaded ?? (coverStory ? storyPicture(coverStory) : undefined);
  return {
    id: highlight.id,
    title: highlight.title,
    ...(coverUrl ? { coverUrl } : {}),
    ...(!coverUrl && coverStory?.background ? { coverBackground: coverStory.background } : {}),
    itemCount: visible.length,
    createdAt: highlight.createdAt.toISOString(),
    updatedAt: highlight.updatedAt.toISOString(),
    ...(isOwn && highlight.coverStoryId ? { coverStoryId: highlight.coverStoryId } : {}),
    ...(isOwn && highlight.coverMediaId ? { coverMediaId: highlight.coverMediaId } : {}),
  };
}

/** Each of `highlights`' stories the reader may see, in order, by highlight id. */
async function visibleItems(
  reader: StoryReader,
  highlights: readonly StoryHighlightRow[],
): Promise<Map<string, StoryRow[]>> {
  const items = await highlightItemsOf(highlights.map((h) => h.id));
  const rows = await storiesById([...new Set(items.map((item) => item.storyId))]);
  const visible = new Map(
    (await visibleStories(reader, rows)).map((row) => [row.id, row] as const),
  );
  const byHighlight = new Map<string, StoryRow[]>(highlights.map((h) => [h.id, []]));
  for (const item of items) {
    const row = visible.get(item.storyId);
    if (row) byHighlight.get(item.highlightId)?.push(row);
  }
  return byHighlight;
}

/** `GET /stories/highlights/users/:userId`: that person's highlights the reader may see. */
export async function highlightsOfUser(
  reader: StoryReader,
  authorId: string,
): Promise<HydratedStoryHighlight[]> {
  const highlights = await highlightsOf(authorId);
  if (highlights.length === 0) return [];
  const items = await visibleItems(reader, highlights);
  const isOwn = authorId === reader.viewerId;
  return highlights.flatMap((highlight) => {
    const visible = items.get(highlight.id) ?? [];
    return isOwn || visible.length > 0 ? [toHighlight(reader, highlight, visible)] : [];
  });
}

/** One highlight with its stories, as the reader may see it, or a 404. */
async function readHighlight(
  reader: StoryReader,
  highlight: StoryHighlightRow | undefined,
): Promise<StoryHighlightResponse> {
  if (!highlight) notFound();
  const isOwn = highlight.oxyUserId === reader.viewerId;
  const visible = (await visibleItems(reader, [highlight])).get(highlight.id) ?? [];
  if (!isOwn && visible.length === 0) notFound();
  const [items, profiles] = await Promise.all([
    hydrateStories(reader, visible),
    resolveKnownUsers([highlight.oxyUserId]),
  ]);
  const user = profiles.get(highlight.oxyUserId);
  if (!user) notFound();
  return {
    highlight: toHighlight(reader, highlight, visible),
    user,
    isOwn,
    items,
  };
}

/** `GET /stories/highlights/:id`. */
export async function highlightFor(
  reader: StoryReader,
  highlightId: string,
): Promise<StoryHighlightResponse> {
  return readHighlight(reader, await findHighlight(highlightId));
}

/** `POST /stories/highlights`: a new highlight of the reader's own stories. */
export async function createHighlight(
  reader: StoryReader,
  input: CreateStoryHighlightRequest,
): Promise<StoryHighlightResponse> {
  const title = parseTitle(input?.title);
  const storyIds = parseStoryIds(input?.storyIds);
  const cover = parseCover(input ?? {});
  if (cover.coverStoryId && !storyIds.includes(cover.coverStoryId)) {
    badRequest("The cover must be one of the highlight's stories");
  }
  await requireAuthored(reader.viewerId, storyIds);
  if ((await countHighlights(reader.viewerId)) >= MAX_STORY_HIGHLIGHTS) {
    throw new ApiError(429, 'Too many highlights', 'HIGHLIGHT_LIMIT');
  }
  await publishCover(reader, cover.coverMediaId);
  const row = await insertHighlight(
    {
      oxyUserId: reader.viewerId,
      title,
      coverStoryId: cover.coverStoryId ?? null,
      coverMediaId: cover.coverMediaId ?? null,
    },
    storyIds,
  );
  return readHighlight(reader, row);
}

/**
 * `PATCH /stories/highlights/:id`: the author's own only. A cover story that is no longer one of
 * the highlight's stories is let go (the first story is the cover again).
 */
export async function updateHighlight(
  reader: StoryReader,
  highlightId: string,
  input: UpdateStoryHighlightRequest,
): Promise<StoryHighlightResponse> {
  const existing = await findHighlight(highlightId);
  if (!existing || existing.oxyUserId !== reader.viewerId) notFound();
  const change: HighlightChange = {
    ...(input?.title !== undefined ? { title: parseTitle(input.title) } : {}),
    ...(input?.storyIds !== undefined ? { storyIds: parseStoryIds(input.storyIds) } : {}),
    ...parseCover(input ?? {}),
  };
  const storyIds =
    change.storyIds ?? (await highlightItemsOf([highlightId])).map((item) => item.storyId);
  if (change.storyIds) await requireAuthored(reader.viewerId, change.storyIds);
  const coverStoryId =
    change.coverStoryId !== undefined ? change.coverStoryId : existing.coverStoryId;
  if (coverStoryId && !storyIds.includes(coverStoryId)) {
    if (change.coverStoryId) badRequest("The cover must be one of the highlight's stories");
    change.coverStoryId = null;
  }
  await publishCover(reader, change.coverMediaId);
  const row = await updateHighlightOf(highlightId, reader.viewerId, change);
  return readHighlight(reader, row);
}

/** `DELETE /stories/highlights/:id`: the author's own only. Its stories stay in the archive. */
export async function deleteHighlight(reader: StoryReader, highlightId: string): Promise<void> {
  if (!(await deleteHighlightOf(highlightId, reader.viewerId))) notFound();
}
