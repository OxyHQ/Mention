/**
 * Stories: a picture, a video or words on a colour that a person shares for 24 hours, the wire
 * shapes of `/stories` (docs/api.mdx, "Stories").
 *
 * A story is made only in the native app; every client reads, replies and reacts.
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
