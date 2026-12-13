/**
 * Watch history and playlists (`/watch/history`, `/playlists`): what a reader watched and where
 * they stopped, and the ordered collections of posts they keep, "Watch later" among them.
 * docs/api.mdx "Watch history" and "Playlists".
 */

import type { CatalogFilm } from './film';
import type { HydratedPost } from './post';

/** Who can open a playlist: anyone and listed on the profile, anyone with the link, the owner. */
export const PLAYLIST_VISIBILITIES = ['public', 'unlisted', 'private'] as const;
export type PlaylistVisibility = (typeof PLAYLIST_VISIBILITIES)[number];

/** A playlist the owner made, or their one "Watch later", made the first time it is used. */
export const PLAYLIST_KINDS = ['playlist', 'watch_later'] as const;
export type PlaylistKind = (typeof PLAYLIST_KINDS)[number];

/** The path id that stands for the reader's own "Watch later" (`/playlists/watch-later`). */
export const WATCH_LATER_PLAYLIST_ID = 'watch-later';

export const MAX_PLAYLIST_TITLE_LENGTH = 150;
export const MAX_PLAYLIST_DESCRIPTION_LENGTH = 5000;
/** How many posts one playlist holds. */
export const MAX_PLAYLIST_ITEMS = 5000;
/** How many playlists one account owns, "Watch later" included. */
export const MAX_PLAYLISTS_PER_OWNER = 500;

/** `PUT /watch/history/:postId`: where the reader is in a post's video. */
export interface UpdateWatchPositionRequest {
  /** Seconds from the start (a fraction is kept; answers carry whole seconds). */
  position: number;
  /** Which of the post's videos, from 0. Defaults to 0. */
  mediaIndex?: number;
  /** The video's length in seconds, when the player knows it. */
  duration?: number;
}

/** `PUT /watch/history/:postId`'s answer. `recorded: false` = history is paused, or the write was throttled. */
export interface UpdateWatchPositionResponse {
  recorded: boolean;
}

/** One post the reader watched, newest first in `GET /watch/history`. */
export interface WatchHistoryEntry {
  postId: string;
  mediaIndex: number;
  /** Whole seconds from the start where the reader stopped. */
  position: number;
  /** The video's length in seconds, when known. */
  duration: number | null;
  /** ISO 8601: when the reader last watched it. */
  updatedAt: string;
  /** The post as this reader may see it; absent when it is no longer readable. */
  post?: HydratedPost;
  /** A catalog film's or episode's card, when the entry is one the reader may still watch (never with `post`). */
  film?: CatalogFilm;
}

export interface WatchHistoryPage {
  items: WatchHistoryEntry[];
  hasMore: boolean;
  nextCursor?: string;
}

/** `GET|PUT /watch/history/settings`. */
export interface WatchHistorySettings {
  /** While paused nothing new is recorded; what is already there stays until it is cleared. */
  paused: boolean;
}

/** A playlist without its posts. */
export interface Playlist {
  id: string;
  ownerId: string;
  kind: PlaylistKind;
  title: string;
  description: string | null;
  visibility: PlaylistVisibility;
  /** The post whose picture is the cover: the one the owner chose, else the first item. Null when empty. */
  coverPostId: string | null;
  itemCount: number;
  /** ISO 8601. */
  createdAt: string;
  updatedAt: string;
}

/** One post in a playlist, in playlist order. */
export interface PlaylistItem {
  postId: string;
  /** Its place, from 0. */
  position: number;
  /** ISO 8601. */
  addedAt: string;
  /** The post as this reader may see it; absent when it is no longer readable. */
  post?: HydratedPost;
}

export interface PlaylistListResponse {
  playlists: Playlist[];
  hasMore: boolean;
  nextCursor?: string;
}

/** `GET /playlists/:id`: the playlist and one page of its posts. */
export interface PlaylistDetailResponse {
  playlist: Playlist;
  items: PlaylistItem[];
  hasMore: boolean;
  nextCursor?: string;
}

export interface PlaylistResponse {
  playlist: Playlist;
}

/** `POST /playlists`. */
export interface CreatePlaylistRequest {
  title: string;
  description?: string | null;
  visibility?: PlaylistVisibility;
  coverPostId?: string | null;
}

/** `PUT /playlists/:id`: any of the fields; one left out is unchanged. */
export type UpdatePlaylistRequest = Partial<CreatePlaylistRequest>;

/** `POST /playlists/:id/items`. */
export interface AddPlaylistItemRequest {
  postId: string;
  /** Where to put it, from 0; the end when left out. */
  position?: number;
}

/**
 * `PATCH /playlists/:id/items`: move one post (`postId` + `position`), or give the whole order
 * (`postIds`, every post of the playlist exactly once).
 */
export interface ReorderPlaylistItemsRequest {
  postId?: string;
  position?: number;
  postIds?: string[];
}

/**
 * `GET /watch/history/positions?postIds=`: where the reader stopped in each of these posts, in
 * whole seconds. A post they have no history of is absent.
 */
export interface WatchPositionsResponse {
  positions: Record<string, { position: number; mediaIndex: number }>;
}

/** `GET /playlists/containing/:postId`: which of the reader's playlists hold a post. */
export interface PlaylistsContainingPostResponse {
  playlistIds: string[];
}
