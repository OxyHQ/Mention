/**
 * Stories: a picture, a video or words on a colour that a person shares for 24 hours, the wire
 * shapes of `/stories` (docs/api.mdx, "Stories").
 *
 * A story is made only in the native app; every client reads, replies and reacts. A story that came
 * down stays in its author's archive, from which they gather highlights for their profile; every
 * client reads and edits those.
 */

import type { PostUser } from './post';

/** How long a story stays up after it is posted, in seconds. */
export const STORY_LIFETIME_SECONDS = 24 * 60 * 60;

/** Stories one person may have up at once. */
export const MAX_ACTIVE_STORIES = 100;

/** Overlays one story may carry. */
export const MAX_STORY_OVERLAYS = 20;

/** Characters a text story, an overlay's words or a reply may hold. */
export const MAX_STORY_TEXT_LENGTH = 500;

/** People one close-friends list may hold. */
export const MAX_STORY_CLOSE_FRIENDS = 500;

/** Stories one `POST /stories/seen` may mark. */
export const MAX_STORY_SEEN_BATCH = 100;

/** Highlights one person may keep on their profile. */
export const MAX_STORY_HIGHLIGHTS = 100;

/** Stories one highlight may hold. */
export const MAX_STORY_HIGHLIGHT_ITEMS = 100;

/** Characters a highlight's title may hold. */
export const MAX_STORY_HIGHLIGHT_TITLE_LENGTH = 30;

/** Stories one page of `GET /stories/archive` lists. */
export const STORY_ARCHIVE_PAGE_SIZE = 30;

/** What a story shows. */
export const STORY_KINDS = ['image', 'video', 'text'] as const;
export type StoryMediaKind = (typeof STORY_KINDS)[number];

/** How a picture or a video meets the story's 9:16 frame. */
export const STORY_FITS = ['cover', 'contain'] as const;
export type StoryMediaFit = (typeof STORY_FITS)[number];

/** Who may see a story: anyone signed in, the author's followers, or the author's close friends. */
export const STORY_AUDIENCES = ['everyone', 'followers', 'close_friends'] as const;
export type StoryAudience = (typeof STORY_AUDIENCES)[number];

/** A layer over a story: words, a sticker, a link or a person named on it. */
export const STORY_OVERLAY_KINDS = ['text', 'sticker', 'link', 'mention'] as const;
export type StoryLayerKind = (typeof STORY_OVERLAY_KINDS)[number];

/**
 * A layer over a story, placed by a fraction of the frame: `x` 0 at the leading edge to 1 at the
 * trailing, `y` 0 at the top to 1 at the bottom.
 */
export interface StoryLayer {
  id: string;
  kind: StoryLayerKind;
  x: number;
  y: number;
  /** The words drawn: a text, a link's or a mention's label. */
  text?: string;
  /** A sticker's picture (an https address). */
  image?: string;
  /** Where a link leads (https). */
  url?: string;
  /** The account a mention names. */
  mentionedUserId?: string;
  /** Its turn, in degrees. */
  rotation: number;
}

/** One story as a reader receives it. */
export interface HydratedStory {
  id: string;
  kind: StoryMediaKind;
  /** The picture or the video (absent for a text story). */
  url?: string;
  /** A video's still, shown until it plays. */
  posterUrl?: string;
  /** Seconds it shows: a video's length when known; absent means the default. */
  duration?: number;
  width?: number;
  height?: number;
  alt?: string;
  /** A text story's words. */
  text?: string;
  /** A text story's colour, `#RRGGBB`. */
  background?: string;
  fit: StoryMediaFit;
  audience: StoryAudience;
  overlays: StoryLayer[];
  /** ISO time it was posted. */
  createdAt: string;
  /** ISO time it comes down. */
  expiresAt: string;
  /** Whether the reader has seen it. */
  seen: boolean;
  /** Whether the reader liked it. */
  liked: boolean;
  /** How many people have seen it: the author's own stories only. */
  viewerCount?: number;
}

/** A person and their stories up now, oldest first, as the tray and the viewer show them. */
export interface StoryTrayUser {
  user: PostUser;
  items: HydratedStory[];
  /** The reader's own. */
  isOwn: boolean;
  /** Something unseen of theirs is shared with their close friends (the green ring). */
  closeFriends: boolean;
  /** Every item has been seen. */
  allSeen: boolean;
}

/** `GET /stories/tray`: the reader's own first, then the people they follow, unseen first, newest first. */
export interface StoryTrayResponse {
  users: StoryTrayUser[];
}

/** `GET /stories/users/:userId`: that person's stories the reader may see, `null` when none. */
export interface StoryUserResponse {
  stories: StoryTrayUser | null;
}

/** A layer as `POST /stories` takes it. */
export interface CreateStoryLayer {
  kind: StoryLayerKind;
  x: number;
  y: number;
  text?: string;
  image?: string;
  url?: string;
  mentionedUserId?: string;
  rotation?: number;
}

/** `POST /stories`: a picture or a video already uploaded to the author's Oxy files, or a text story. */
export interface CreateStoryRequest {
  kind: StoryMediaKind;
  /** The Oxy file id of the picture or the video. */
  mediaId?: string;
  width?: number;
  height?: number;
  /** A video's length, in seconds. */
  duration?: number;
  alt?: string;
  text?: string;
  background?: string;
  fit?: StoryMediaFit;
  audience?: StoryAudience;
  overlays?: CreateStoryLayer[];
}

export interface CreateStoryResponse {
  story: HydratedStory;
}

/** One person who saw the author's story. */
export interface StoryViewerEntry {
  user: PostUser;
  viewedAt: string;
  liked: boolean;
  /** The emoji they reacted with, if any. */
  reaction?: string;
}

/** `GET /stories/:id/viewers`: the author's own story only, newest first. */
export interface StoryViewersResponse {
  viewers: StoryViewerEntry[];
  total: number;
}

/** `POST /stories/:id/replies`: the private mention the reply became. */
export interface StoryReplyResponse {
  postId: string;
}

/** `GET /stories/close-friends` and `GET /stories/mutes`. */
export interface StoryPeopleResponse {
  users: PostUser[];
}

/** `GET /stories/archive`: the reader's own stories, up now or down, newest first. */
export interface StoryArchiveResponse {
  items: HydratedStory[];
  /** Pass back as `?cursor=` for the next page; absent on the last. */
  nextCursor?: string;
}

/** A highlight as a reader receives it (a profile lists them). */
export interface HydratedStoryHighlight {
  id: string;
  title: string;
  /**
   * The cover's picture: the image the author uploaded, else the cover story's picture or video
   * still. Absent when the cover is words on a colour (`coverBackground`).
   */
  coverUrl?: string;
  /** The cover story's colour, `#RRGGBB`, when it is words on a colour. */
  coverBackground?: string;
  /** How many of its stories the reader may see. */
  itemCount: number;
  /** ISO times. */
  createdAt: string;
  updatedAt: string;
  /**
   * The author's own choice of cover, sent to the author only: a story of the highlight, or an
   * image they uploaded. Neither: the first story is the cover.
   */
  coverStoryId?: string;
  coverMediaId?: string;
}

/** `GET /stories/highlights/users/:userId`: that person's highlights the reader may see, newest first. */
export interface StoryHighlightsResponse {
  highlights: HydratedStoryHighlight[];
}

/** `GET /stories/highlights/:id`, and what a create or an edit answers. */
export interface StoryHighlightResponse {
  highlight: HydratedStoryHighlight;
  /** Its author. */
  user: PostUser;
  /** The reader is its author. */
  isOwn: boolean;
  /** Its stories the reader may see, in the author's order. */
  items: HydratedStory[];
}

/** `POST /stories/highlights`. */
export interface CreateStoryHighlightRequest {
  title: string;
  /** Stories of the author's own (up now or in the archive), in the order the highlight shows them. */
  storyIds: string[];
  /** The cover: one of `storyIds`, or an image the author uploaded to their Oxy files; neither: the first story. */
  coverStoryId?: string;
  coverMediaId?: string;
}

/**
 * `PATCH /stories/highlights/:id`: only what changes. `storyIds` replaces the stories and their
 * order; a cover replaces the other kind; `null` for both puts the first story back as the cover.
 */
export interface UpdateStoryHighlightRequest {
  title?: string;
  storyIds?: string[];
  coverStoryId?: string | null;
  coverMediaId?: string | null;
}
