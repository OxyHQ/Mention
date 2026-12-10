/**
 * Stories: who may see which, the tray, and every act on a story (docs/api.mdx "Stories").
 *
 * ## Who sees a story
 *
 * Its author always. Anyone else only while it is up (or through one of the author's highlights,
 * `highlightService.ts`), only when Oxy lets them see the author's profile (`profilesVisibleTo`: no
 * block either way, not a private account they do not follow, not one a supervision policy keeps
 * from them), and only inside its audience: `everyone`, the author's `followers`, or the author's
 * `close_friends`. Every read and every act (seen, like, reaction,
 * reply) passes through {@link visibleStories}, so a reader can do nothing to a story they could not
 * open.
 *
 * ## The tray
 *
 * The reader's own stories first, then the people they follow with something up, minus the ones
 * they muted (their stories or their whole account): unseen first, then the newest story first.
 */

import {
  MAX_ACTIVE_STORIES,
  MAX_STORY_CLOSE_FRIENDS,
  MAX_STORY_OVERLAYS,
  MAX_STORY_SEEN_BATCH,
  MAX_STORY_TEXT_LENGTH,
  PostVisibility,
  STORY_CARD_MAX_SCALE,
  STORY_CARD_MIN_SCALE,
  STORY_SHARED_CLIP_MAX_SECONDS,
  STORY_AUDIENCES,
  STORY_FITS,
  STORY_KINDS,
  STORY_LIFETIME_SECONDS,
  STORY_OVERLAY_KINDS,
  type CreateStoryLayer,
  type CreateStoryRequest,
  type HydratedPost,
  type PostUser,
  type StoryCardPlacement,
  type StorySharedPost,
  type HydratedStory,
  type StoryLayer,
  type StoryTrayUser,
  type StoryViewersResponse,
} from '@mention/shared-types';
import {
  activeStoriesOf,
  closeFriendOwnersOf,
  closeFriendsOf,
  countActiveStories,
  countCloseFriends,
  deleteCloseFriend,
  deleteLike,
  deleteStoryMute,
  deleteStoryOf,
  findActiveStories,
  hiddenAuthorsOf,
  insertCloseFriend,
  insertLike,
  insertStory,
  insertStoryMute,
  insertViews,
  overlaysOf,
  storyMutesOf,
  upsertReaction,
  viewCountsOf,
  viewerStateOf,
  viewersOf,
  type NewStoryOverlay,
  type StoryOverlayRow,
  type StoryRow,
} from '../../db/stories/storyRepository';
import { ApiError } from '../../utils/error';
import { resolveKnownUsers } from '../../utils/knownUsers';
import { logger } from '../../utils/logger';
import { resolveMediaItems } from '../../utils/mediaResolver';
import { createNotification } from '../../utils/notificationUtils';
import { createScopedOxyClient } from '../../utils/oxyHelpers';
import { getFollowingIds, profilesVisibleTo } from '../../utils/privacyHelpers';
import { safetyRequesterFor, type RequestSafetyContext } from '../../utils/safetyRequester';
import { ensurePostMediaPublic } from '../posts/access/postMediaVisibility';
import { loadReadablePosts } from '../posts/postBatchReads';
import { postCreationService } from '../posts/PostCreationService';

/** The signed-in reader of a story request. */
export interface StoryReader {
  viewerId: string;
  req: RequestSafetyContext;
}

/** People one tray may show besides the reader. */
const TRAY_MAX_AUTHORS = 100;
/** People one "Seen by" page lists. */
const VIEWERS_PAGE = 200;
/** Followed accounts the tray reads stories for. */
const TRAY_MAX_FOLLOWING = 5000;
const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const MAX_EMOJI_LENGTH = 16;

/** The reader's follow graph and close-friend memberships, read once per request. */
class AudienceLookup {
  private following?: Promise<Set<string>>;

  constructor(private readonly reader: StoryReader) {}

  followingIds(): Promise<Set<string>> {
    this.following ??= (async () => {
      const client = createScopedOxyClient(this.reader.req);
      if (!client) return new Set<string>();
      try {
        return new Set(await getFollowingIds(this.reader.viewerId, client));
      } catch (error) {
        // An unanswered follow graph admits no followers-only story: fail closed.
        logger.warn('[Stories] Following list unavailable', { error });
        return new Set<string>();
      }
    })();
    return this.following;
  }
}

/**
 * Among `rows`, the stories `reader` may see (their own, and others' by profile access and
 * audience), in the order given. It does not look at `expires_at`: the caller chose the rows (up
 * now for the tray, a highlight's for a highlight).
 */
export async function visibleStories(
  reader: StoryReader,
  rows: readonly StoryRow[],
  audience = new AudienceLookup(reader),
): Promise<StoryRow[]> {
  const others = [
    ...new Set(rows.map((row) => row.oxyUserId).filter((id) => id !== reader.viewerId)),
  ];
  if (others.length === 0) return [...rows];
  const needsFollowing = rows.some(
    (row) => row.oxyUserId !== reader.viewerId && row.audience === 'followers',
  );
  const [profileVisible, closeFriendOf, following] = await Promise.all([
    profilesVisibleTo(safetyRequesterFor(reader.req), others),
    rows.some((row) => row.audience === 'close_friends')
      ? closeFriendOwnersOf(reader.viewerId, others)
      : Promise.resolve(new Set<string>()),
    needsFollowing ? audience.followingIds() : Promise.resolve(new Set<string>()),
  ]);
  return rows.filter((row) => {
    if (row.oxyUserId === reader.viewerId) return true;
    if (!profileVisible.has(row.oxyUserId)) return false;
    if (row.audience === 'followers') return following.has(row.oxyUserId);
    if (row.audience === 'close_friends') return closeFriendOf.has(row.oxyUserId);
    return true;
  });
}

/** One story the reader may see, or a 404 (a story they may not see does not exist for them). */
async function visibleStory(reader: StoryReader, storyId: string): Promise<StoryRow> {
  const [row] = await visibleStories(reader, await findActiveStories([storyId]));
  if (!row) throw new ApiError(404, 'Story not found', 'STORY_NOT_FOUND');
  return row;
}

function toOverlay(row: StoryOverlayRow): StoryLayer {
  return {
    id: row.id,
    kind: row.kind,
    x: row.x,
    y: row.y,
    rotation: row.rotation,
    ...(row.text != null ? { text: row.text } : {}),
    ...(row.image != null ? { image: row.image } : {}),
    ...(row.url != null ? { url: row.url } : {}),
    ...(row.mentionedOxyUserId != null ? { mentionedUserId: row.mentionedOxyUserId } : {}),
  };
}

/** Characters of a shared post's words its card shows. */
const SHARED_POST_TEXT = 280;

/**
 * The post a `post` story shares, as the reader may see it now: `readable` is the post when the
 * post's own read gate admits the reader (`loadReadablePosts`), else absent, and then the card says
 * only that it is not available — not why, nor whose it was.
 */
export function sharedPostFor(postId: string, readable: HydratedPost | undefined): StorySharedPost {
  if (!readable) return { id: postId, available: false };
  const media = readable.content?.media ?? [];
  const shown =
    media.find((item) => item.type === 'video') ?? media.find((item) => item.type === 'image');
  const text = readable.content?.text?.trim();
  return {
    id: postId,
    available: true,
    user: readable.user,
    ...(text
      ? { text: text.length > SHARED_POST_TEXT ? `${text.slice(0, SHARED_POST_TEXT - 1)}…` : text }
      : {}),
    ...(shown ? { media: shown } : {}),
  };
}

/** Where a `post` story's card sits, as stored; none when the row has no placement. */
function cardOf(row: StoryRow): StoryCardPlacement | undefined {
  if (row.cardX == null || row.cardY == null || row.cardScale == null) return undefined;
  return { x: row.cardX, y: row.cardY, scale: row.cardScale, rotation: row.cardRotation ?? 0 };
}

function toItem(
  row: StoryRow,
  overlays: StoryOverlayRow[],
  state: { seen: boolean; liked: boolean; viewerCount?: number },
  shared?: StorySharedPost,
): HydratedStory {
  const [media] =
    (row.kind === 'image' || row.kind === 'video') && row.mediaId
      ? resolveMediaItems([
          {
            id: row.mediaId,
            type: row.kind,
            ...(row.width != null ? { width: row.width } : {}),
            ...(row.height != null ? { height: row.height } : {}),
          },
        ])
      : [];
  // A shared clip shows for its own length, under a story's longest.
  const sharedSeconds = shared?.media?.type === 'video' ? shared.media.durationSec : undefined;
  const card = row.kind === 'post' ? cardOf(row) : undefined;
  return {
    id: row.id,
    kind: row.kind,
    ...(media?.url ? { url: media.url } : {}),
    ...(media?.posterUrl ? { posterUrl: media.posterUrl } : {}),
    ...(row.durationSec != null ? { duration: row.durationSec } : {}),
    ...(sharedSeconds != null && sharedSeconds > 0
      ? { duration: Math.min(sharedSeconds, STORY_SHARED_CLIP_MAX_SECONDS) }
      : {}),
    ...(row.width != null ? { width: row.width } : {}),
    ...(row.height != null ? { height: row.height } : {}),
    ...(row.alt != null ? { alt: row.alt } : {}),
    ...(row.text != null ? { text: row.text } : {}),
    ...(row.background != null ? { background: row.background } : {}),
    fit: row.fit,
    audience: row.audience,
    overlays: overlays.map(toOverlay),
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
    seen: state.seen,
    liked: state.liked,
    ...(state.viewerCount !== undefined ? { viewerCount: state.viewerCount } : {}),
    ...(shared ? { sharedPost: shared } : {}),
    ...(card ? { card } : {}),
  };
}

/**
 * `rows` (each one the reader may see) as the reader receives them, in the order given: their
 * overlays, the reader's seen mark and heart, and on the reader's own the count of who saw it.
 */
export async function hydrateStories(
  reader: StoryReader,
  rows: readonly StoryRow[],
): Promise<HydratedStory[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((row) => row.id);
  const ownIds = rows.filter((row) => row.oxyUserId === reader.viewerId).map((row) => row.id);
  const sharedIds = [
    ...new Set(
      rows.flatMap((row) => (row.kind === 'post' && row.sharedPostId ? [row.sharedPostId] : [])),
    ),
  ];
  const [overlays, state, viewCounts, readable] = await Promise.all([
    overlaysOf(ids),
    viewerStateOf(reader.viewerId, ids),
    viewCountsOf(ownIds),
    // Each shared post through its own read gate, for this reader, at this read.
    sharedIds.length > 0 ? loadReadablePosts(reader.req, sharedIds) : Promise.resolve([]),
  ]);
  const readableById = new Map(readable.map((post) => [String(post.id), post]));
  const overlaysByStory = new Map<string, StoryOverlayRow[]>();
  for (const overlay of overlays) {
    const list = overlaysByStory.get(overlay.storyId);
    if (list) list.push(overlay);
    else overlaysByStory.set(overlay.storyId, [overlay]);
  }
  return rows.map((row) => {
    const isOwn = row.oxyUserId === reader.viewerId;
    const shared =
      row.kind === 'post' && row.sharedPostId
        ? sharedPostFor(row.sharedPostId, readableById.get(row.sharedPostId))
        : undefined;
    return toItem(
      row,
      overlaysByStory.get(row.id) ?? [],
      {
        seen: isOwn || state.seen.has(row.id),
        liked: state.liked.has(row.id),
        ...(isOwn ? { viewerCount: viewCounts.get(row.id) ?? 0 } : {}),
      },
      shared,
    );
  });
}

/** `rows` (visible to the reader) grouped by author, each with their items and rings. */
async function groupByAuthor(reader: StoryReader, rows: StoryRow[]): Promise<StoryTrayUser[]> {
  if (rows.length === 0) return [];
  const [hydrated, profiles] = await Promise.all([
    hydrateStories(reader, rows),
    resolveKnownUsers(rows.map((row) => row.oxyUserId)),
  ]);
  const itemById = new Map(hydrated.map((item) => [item.id, item]));

  const byAuthor = new Map<string, StoryRow[]>();
  for (const row of rows) {
    const list = byAuthor.get(row.oxyUserId);
    if (list) list.push(row);
    else byAuthor.set(row.oxyUserId, [row]);
  }

  const users: StoryTrayUser[] = [];
  for (const [authorId, authored] of byAuthor) {
    const user: PostUser | undefined = profiles.get(authorId);
    if (!user) continue;
    const items = authored
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
      .flatMap((row) => {
        const item = itemById.get(row.id);
        return item ? [item] : [];
      });
    users.push({
      user,
      items,
      isOwn: authorId === reader.viewerId,
      closeFriends: items.some((item) => !item.seen && item.audience === 'close_friends'),
      allSeen: items.every((item) => item.seen),
    });
  }
  return users;
}

/** When a person's latest story went up, for the tray's order. */
function latestAt(user: StoryTrayUser): number {
  return Math.max(...user.items.map((item) => Date.parse(item.createdAt)));
}

/** The tray's order: the reader first, then unseen before seen, then the newest story first. */
export function orderTray(users: StoryTrayUser[]): StoryTrayUser[] {
  return [...users].sort((a, b) => {
    if (a.isOwn !== b.isOwn) return a.isOwn ? -1 : 1;
    if (a.allSeen !== b.allSeen) return a.allSeen ? 1 : -1;
    return latestAt(b) - latestAt(a);
  });
}

/** `GET /stories/tray`. */
export async function storyTray(reader: StoryReader): Promise<StoryTrayUser[]> {
  const audience = new AudienceLookup(reader);
  const [following, hidden] = await Promise.all([
    audience.followingIds(),
    hiddenAuthorsOf(reader.viewerId),
  ]);
  const authors = [...following]
    .filter((id) => !hidden.has(id) && id !== reader.viewerId)
    .slice(0, TRAY_MAX_FOLLOWING);
  const rows = await activeStoriesOf([reader.viewerId, ...authors]);
  const visible = await visibleStories(reader, rows, audience);
  const ordered = orderTray(await groupByAuthor(reader, visible));
  const own = ordered.filter((user) => user.isOwn);
  return [...own, ...ordered.filter((user) => !user.isOwn).slice(0, TRAY_MAX_AUTHORS)];
}

/** `GET /stories/users/:userId`: that person's stories the reader may see. */
export async function storiesOfUser(
  reader: StoryReader,
  authorId: string,
): Promise<StoryTrayUser | null> {
  const visible = await visibleStories(reader, await activeStoriesOf([authorId]));
  const [user] = await groupByAuthor(reader, visible);
  return user ?? null;
}

function badRequest(message: string, code = 'INVALID_STORY'): never {
  throw new ApiError(400, message, code);
}

function optionalText(value: unknown, field: string): string | undefined {
  if (value == null || value === '') return undefined;
  if (typeof value !== 'string') badRequest(`${field} must be a string`);
  const trimmed = value.trim();
  if (trimmed.length > MAX_STORY_TEXT_LENGTH) badRequest(`${field} is too long`);
  return trimmed.length > 0 ? trimmed : undefined;
}

function optionalHttps(value: unknown, field: string): string | undefined {
  const text = optionalText(value, field);
  if (text === undefined) return undefined;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    badRequest(`${field} must be an https address`);
  }
  if (url.protocol !== 'https:') badRequest(`${field} must be an https address`);
  return url.toString();
}

function optionalPositiveInt(value: unknown, field: string): number | undefined {
  if (value == null) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    badRequest(`${field} must be a positive number`);
  }
  return Math.round(value);
}

function fraction(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    badRequest(`${field} must be between 0 and 1`);
  }
  return value;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    badRequest(`${field} must be one of ${allowed.join(', ')}`);
  }
  return value as T;
}

/** One overlay of a create request, checked and normalized. */
export function parseOverlay(input: CreateStoryLayer, index: number): NewStoryOverlay {
  const field = `overlays[${index}]`;
  const kind = oneOf(input?.kind, STORY_OVERLAY_KINDS, `${field}.kind`);
  const rotation = input.rotation ?? 0;
  if (typeof rotation !== 'number' || !Number.isFinite(rotation)) {
    badRequest(`${field}.rotation must be a number`);
  }
  const text = optionalText(input.text, `${field}.text`);
  const image = optionalHttps(input.image, `${field}.image`);
  const url = optionalHttps(input.url, `${field}.url`);
  const mentioned = optionalText(input.mentionedUserId, `${field}.mentionedUserId`);
  if (kind === 'mention' && !mentioned) badRequest(`${field} names nobody`);
  if (kind === 'link' && !url) badRequest(`${field} has no url`);
  if (kind === 'sticker' && !image) badRequest(`${field} has no image`);
  if (kind === 'text' && !text) badRequest(`${field} has no text`);
  return {
    kind,
    x: fraction(input.x, `${field}.x`),
    y: fraction(input.y, `${field}.y`),
    rotation: ((rotation % 360) + 360) % 360,
    text: text ?? null,
    image: kind === 'sticker' ? (image ?? null) : null,
    url: kind === 'link' ? (url ?? null) : null,
    mentionedOxyUserId: kind === 'mention' ? (mentioned ?? null) : null,
  };
}

/** A shared post's card placement, checked and normalized; none: the viewer centres it. */
export function parseCard(input: unknown): StoryCardPlacement | undefined {
  if (input == null) return undefined;
  if (typeof input !== 'object') badRequest('card must be an object');
  const card = input as Partial<Record<keyof StoryCardPlacement, unknown>>;
  const scale = card.scale;
  if (
    typeof scale !== 'number' ||
    !Number.isFinite(scale) ||
    scale < STORY_CARD_MIN_SCALE ||
    scale > STORY_CARD_MAX_SCALE
  ) {
    badRequest(`card.scale must be between ${STORY_CARD_MIN_SCALE} and ${STORY_CARD_MAX_SCALE}`);
  }
  const rotation = card.rotation ?? 0;
  if (typeof rotation !== 'number' || !Number.isFinite(rotation)) {
    badRequest('card.rotation must be a number');
  }
  return {
    x: fraction(card.x, 'card.x'),
    y: fraction(card.y, 'card.y'),
    scale,
    rotation: ((rotation % 360) + 360) % 360,
  };
}

/** A create request, checked and normalized into the row it stores. */
export function parseCreateStory(
  authorId: string,
  input: CreateStoryRequest,
  now = new Date(),
): { story: Parameters<typeof insertStory>[0]; overlays: NewStoryOverlay[] } {
  const kind = oneOf(input?.kind, STORY_KINDS, 'kind');
  const fit = input.fit === undefined ? 'cover' : oneOf(input.fit, STORY_FITS, 'fit');
  const audience =
    input.audience === undefined ? 'everyone' : oneOf(input.audience, STORY_AUDIENCES, 'audience');
  const text = optionalText(input.text, 'text');
  const mediaId = optionalText(input.mediaId, 'mediaId');
  const background = optionalText(input.background, 'background');
  if (background !== undefined && !HEX_COLOR.test(background)) {
    badRequest('background must be a #RRGGBB colour');
  }
  const media = kind === 'image' || kind === 'video';
  const sharedPostId =
    kind === 'post' ? optionalText(input.sharedPostId, 'sharedPostId') : undefined;
  if (kind === 'text' && !text) badRequest('A text story needs its text');
  if (media && !mediaId) badRequest('A picture or a video story needs its mediaId');
  if (media && /^https?:\/\//i.test(mediaId ?? '')) {
    badRequest('mediaId must be an Oxy file id');
  }
  if (kind === 'post' && !sharedPostId) badRequest('A shared post story needs its sharedPostId');
  const card = kind === 'post' ? parseCard(input.card) : undefined;
  const overlaysInput = input.overlays ?? [];
  if (!Array.isArray(overlaysInput)) badRequest('overlays must be a list');
  if (overlaysInput.length > MAX_STORY_OVERLAYS) badRequest('Too many overlays');
  const duration = input.duration;
  if (
    duration != null &&
    (typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0)
  ) {
    badRequest('duration must be a positive number');
  }
  return {
    story: {
      oxyUserId: authorId,
      kind,
      mediaId: media ? (mediaId ?? null) : null,
      width: media ? (optionalPositiveInt(input.width, 'width') ?? null) : null,
      height: media ? (optionalPositiveInt(input.height, 'height') ?? null) : null,
      durationSec: kind === 'video' && duration != null ? duration : null,
      alt: optionalText(input.alt, 'alt') ?? null,
      text: kind === 'text' ? (text ?? null) : null,
      background: kind === 'text' || kind === 'post' ? (background ?? null) : null,
      sharedPostId: sharedPostId ?? null,
      cardX: card?.x ?? null,
      cardY: card?.y ?? null,
      cardScale: card?.scale ?? null,
      cardRotation: card?.rotation ?? null,
      fit,
      audience,
      expiresAt: new Date(now.getTime() + STORY_LIFETIME_SECONDS * 1000),
    },
    overlays: overlaysInput.map(parseOverlay),
  };
}

/**
 * A post goes on a story only when its sharer may read it and it is public: a story's audience is
 * the author's to choose, and a followers-only or private post would reach people its own author
 * never chose. Each reader is checked again at every read (`hydrateStories`). A post the sharer may
 * not read answers as one that does not exist.
 */
async function assertShareable(reader: StoryReader, postId: string): Promise<void> {
  const [post] = await loadReadablePosts(reader.req, [postId]);
  if (!post) throw new ApiError(404, 'Post not found', 'POST_NOT_FOUND');
  if (post.metadata?.visibility !== PostVisibility.PUBLIC) {
    badRequest('Only a public post can go on a story', 'STORY_POST_NOT_SHAREABLE');
  }
}

/** `POST /stories`: store the story, make its file public, and tell the people it mentions. */
export async function createStory(
  reader: StoryReader,
  input: CreateStoryRequest,
): Promise<HydratedStory> {
  const parsed = parseCreateStory(reader.viewerId, input);
  if ((await countActiveStories(reader.viewerId)) >= MAX_ACTIVE_STORIES) {
    throw new ApiError(429, 'Too many stories up at once', 'STORY_LIMIT');
  }
  const { kind, mediaId, sharedPostId } = parsed.story;
  if (mediaId && (kind === 'image' || kind === 'video')) {
    // Stories render from the public CDN, like a private mention's media.
    await ensurePostMediaPublic(reader.req, { media: [{ id: mediaId, type: kind }] });
  }
  if (kind === 'post' && sharedPostId) await assertShareable(reader, sharedPostId);
  const { story, overlays } = await insertStory(parsed.story, parsed.overlays);
  const [created] = await groupByAuthor(reader, [story]);
  void notifyMentioned(reader, story, overlays);
  return created?.items[0] ?? toItem(story, overlays, { seen: true, liked: false, viewerCount: 0 });
}

/** A `story_mention` for each person a new story names who may see it. Never throws. */
async function notifyMentioned(
  reader: StoryReader,
  story: StoryRow,
  overlays: readonly StoryOverlayRow[],
): Promise<void> {
  try {
    const mentioned = [
      ...new Set(
        overlays
          .map((overlay) => overlay.mentionedOxyUserId)
          .filter((id): id is string => Boolean(id) && id !== reader.viewerId),
      ),
    ];
    if (mentioned.length === 0) return;
    // A close-friends story tells only the close friends it names.
    const allowed =
      story.audience === 'close_friends'
        ? new Set(await closeFriendsOf(reader.viewerId))
        : undefined;
    await Promise.all(
      mentioned
        .filter((id) => !allowed || allowed.has(id))
        .map((recipientId) =>
          createNotification({
            recipientId,
            actorId: reader.viewerId,
            type: 'story_mention',
            entityId: story.id,
            entityType: 'story',
          }),
        ),
    );
  } catch (error) {
    logger.error('[Stories] Mention notifications failed', { error });
  }
}

/** `DELETE /stories/:id`: the author's own only. */
export async function deleteStory(reader: StoryReader, storyId: string): Promise<void> {
  if (!(await deleteStoryOf(storyId, reader.viewerId))) {
    throw new ApiError(404, 'Story not found', 'STORY_NOT_FOUND');
  }
}

/** `POST /stories/seen`: mark the stories the reader may see; the rest are ignored. */
export async function markSeen(reader: StoryReader, storyIds: unknown): Promise<number> {
  if (!Array.isArray(storyIds) || storyIds.some((id) => typeof id !== 'string')) {
    badRequest('ids must be a list of story ids', 'INVALID_STORY_IDS');
  }
  const ids = [...new Set(storyIds as string[])];
  if (ids.length > MAX_STORY_SEEN_BATCH) badRequest('Too many story ids', 'INVALID_STORY_IDS');
  const visible = await visibleStories(reader, await findActiveStories(ids));
  const others = visible.filter((row) => row.oxyUserId !== reader.viewerId).map((row) => row.id);
  await insertViews(reader.viewerId, others);
  return others.length;
}

/** `GET /stories/:id/viewers`: the author's own story only. */
export async function storyViewers(
  reader: StoryReader,
  storyId: string,
): Promise<StoryViewersResponse> {
  const [story] = await findActiveStories([storyId]);
  if (!story || story.oxyUserId !== reader.viewerId) {
    throw new ApiError(404, 'Story not found', 'STORY_NOT_FOUND');
  }
  const { viewers, total } = await viewersOf(storyId, VIEWERS_PAGE);
  const profiles = await resolveKnownUsers(viewers.map((viewer) => viewer.viewerId));
  return {
    total,
    viewers: viewers.flatMap((viewer) => {
      const user = profiles.get(viewer.viewerId);
      return user
        ? [
            {
              user,
              viewedAt: viewer.viewedAt.toISOString(),
              liked: viewer.liked,
              ...(viewer.reaction ? { reaction: viewer.reaction } : {}),
            },
          ]
        : [];
    }),
  };
}

/** `POST /stories/:id/like`: a heart, and a `story_like` the first time. */
export async function likeStory(reader: StoryReader, storyId: string): Promise<void> {
  const story = await visibleStory(reader, storyId);
  if (await insertLike(story.id, reader.viewerId)) {
    await createNotification({
      recipientId: story.oxyUserId,
      actorId: reader.viewerId,
      type: 'story_like',
      entityId: story.id,
      entityType: 'story',
    });
  }
}

/** `DELETE /stories/:id/like`. */
export async function unlikeStory(reader: StoryReader, storyId: string): Promise<void> {
  const story = await visibleStory(reader, storyId);
  await deleteLike(story.id, reader.viewerId);
}

/** `POST /stories/:id/reactions`: the reader's emoji, and a `story_reaction`. */
export async function reactToStory(
  reader: StoryReader,
  storyId: string,
  emoji: unknown,
): Promise<void> {
  if (
    typeof emoji !== 'string' ||
    emoji.trim().length === 0 ||
    emoji.trim().length > MAX_EMOJI_LENGTH ||
    /[\p{L}\p{N}]/u.test(emoji)
  ) {
    badRequest('emoji must be one emoji', 'INVALID_EMOJI');
  }
  const story = await visibleStory(reader, storyId);
  if (story.oxyUserId === reader.viewerId) badRequest('You cannot react to your own story');
  await upsertReaction(story.id, reader.viewerId, emoji.trim());
  await createNotification({
    recipientId: story.oxyUserId,
    actorId: reader.viewerId,
    type: 'story_reaction',
    entityId: story.id,
    entityType: 'story',
  });
}

/**
 * `POST /stories/:id/replies`: the reply becomes a private mention to the author (Mention has no
 * direct messages; a private mention is its conversation), and the author hears a `story_reply`
 * about that post rather than a `private_mention`.
 */
export async function replyToStory(
  reader: StoryReader,
  storyId: string,
  text: unknown,
): Promise<string> {
  const body = optionalText(text, 'text');
  if (!body) badRequest('A reply needs its text', 'INVALID_REPLY');
  const story = await visibleStory(reader, storyId);
  if (story.oxyUserId === reader.viewerId) badRequest('You cannot reply to your own story');
  const post = await postCreationService.create({
    oxyUserId: reader.viewerId,
    content: { text: `[mention:${story.oxyUserId}] ${body}` },
    mentions: [story.oxyUserId],
    visibility: PostVisibility.DIRECT,
    skipNotifications: true,
    skipFederationDelivery: true,
  });
  await createNotification({
    recipientId: story.oxyUserId,
    actorId: reader.viewerId,
    type: 'story_reply',
    entityId: post.id,
    entityType: 'post',
  });
  return post.id;
}

/** The people among `ids` the lookup could name, in order. */
async function peopleOf(ids: readonly string[]): Promise<PostUser[]> {
  const profiles = await resolveKnownUsers(ids);
  return ids.flatMap((id) => {
    const user = profiles.get(id);
    return user ? [user] : [];
  });
}

/** `GET /stories/close-friends`. */
export async function listCloseFriends(reader: StoryReader): Promise<PostUser[]> {
  return peopleOf(await closeFriendsOf(reader.viewerId));
}

/** `POST /stories/close-friends/:userId`. */
export async function addCloseFriend(reader: StoryReader, memberId: string): Promise<void> {
  if (memberId === reader.viewerId) badRequest('You are always on your own list');
  if ((await countCloseFriends(reader.viewerId)) >= MAX_STORY_CLOSE_FRIENDS) {
    throw new ApiError(429, 'The close friends list is full', 'CLOSE_FRIENDS_LIMIT');
  }
  await insertCloseFriend(reader.viewerId, memberId);
}

/** `DELETE /stories/close-friends/:userId`. */
export async function removeCloseFriend(reader: StoryReader, memberId: string): Promise<void> {
  await deleteCloseFriend(reader.viewerId, memberId);
}

/** `GET /stories/mutes`. */
export async function listStoryMutes(reader: StoryReader): Promise<PostUser[]> {
  return peopleOf(await storyMutesOf(reader.viewerId));
}

/** `POST /stories/mutes/:userId`: their stories leave the tray; their posts stay. */
export async function muteStories(reader: StoryReader, mutedId: string): Promise<void> {
  if (mutedId === reader.viewerId) badRequest('You cannot mute your own stories');
  await insertStoryMute(reader.viewerId, mutedId);
}

/** `DELETE /stories/mutes/:userId`. */
export async function unmuteStories(reader: StoryReader, mutedId: string): Promise<void> {
  await deleteStoryMute(reader.viewerId, mutedId);
}
