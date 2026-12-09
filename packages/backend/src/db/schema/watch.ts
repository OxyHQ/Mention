/**
 * Watch history and playlists (`routes/watch.routes.ts`, `routes/playlists.routes.ts`,
 * docs/api.mdx "Watch history" and "Playlists").
 *
 * - `watch_history` — one row per (reader, post): which of the post's videos they watched, where
 *   they stopped and when. The resume position every post response carries for its reader
 *   (`viewerState.resumePosition`) is read from here.
 * - `watch_history_settings` — a reader who paused their history. A row only exists once they
 *   touched the setting; no row is "not paused".
 * - `playlists` — an owner's ordered collections of posts. "Watch later" is one of them
 *   (`kind = 'watch_later'`), at most one per owner, made the first time it is used.
 * - `playlist_items` — the posts of a playlist, in `position` order.
 *
 * Every post reference CASCADEs: a deleted post leaves no history row and no hole in a
 * playlist, the same as its likes and bookmarks (`deletePost`).
 */

import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  pgTable,
  primaryKey,
  smallint,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import { createdAt, generatedId, inList, timestamptz, updatedAt } from '@oxy.so/db';
import { PLAYLIST_KINDS, PLAYLIST_VISIBILITIES } from '@mention/shared-types/watch';
import { posts } from './posts';

/** `watch_history` — where a reader stopped in one post's video. */
export const watchHistory = pgTable(
  'watch_history',
  {
    /** The reader, an Oxy account id — no foreign key. */
    oxyUserId: text().notNull(),
    postId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    /** Which of the post's videos, from 0. */
    mediaIndex: smallint().notNull().default(0),
    /** Seconds from the start. */
    positionSec: doublePrecision().notNull(),
    /** The video's length in seconds, when known. */
    durationSec: doublePrecision(),
    createdAt: createdAt(),
    /** When the reader last watched it — the history's order. Written by the application. */
    updatedAt: timestamptz().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'watch_history_pkey', columns: [t.oxyUserId, t.postId] }),
    check('watch_history_position_check', sql`${t.positionSec} >= 0`),
    check('watch_history_duration_check', sql`${t.durationSec} is null or ${t.durationSec} > 0`),
    check('watch_history_media_index_check', sql`${t.mediaIndex} >= 0`),
    // The reader's history, newest first, paged on (updated_at, post_id).
    index('watch_history_reader_recent_idx').on(t.oxyUserId, t.updatedAt.desc(), t.postId.desc()),
    // The cascade from a deleted post.
    index('watch_history_post_idx').on(t.postId),
  ],
);

/** `watch_history_settings` — whether a reader's history is paused. */
export const watchHistorySettings = pgTable('watch_history_settings', {
  /** The reader, an Oxy account id — no foreign key. */
  oxyUserId: text().primaryKey(),
  paused: boolean().notNull().default(false),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** `playlists` — an owner's ordered collection of posts. */
export const playlists = pgTable(
  'playlists',
  {
    id: generatedId(),
    /** An Oxy account id — no foreign key. */
    ownerOxyUserId: text().notNull(),
    kind: text({ enum: PLAYLIST_KINDS }).notNull().default('playlist'),
    title: text().notNull(),
    description: text(),
    visibility: text({ enum: PLAYLIST_VISIBILITIES }).notNull().default('private'),
    /** The post whose picture is the cover; NULL = the first item's. */
    coverPostId: text().references(() => posts.id, { onDelete: 'set null' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check('playlists_kind_check', sql`${t.kind} in (${sql.raw(inList(PLAYLIST_KINDS))})`),
    check(
      'playlists_visibility_check',
      sql`${t.visibility} in (${sql.raw(inList(PLAYLIST_VISIBILITIES))})`,
    ),
    // "Watch later" is never shown to anyone but its owner.
    check(
      'playlists_watch_later_private_check',
      sql`${t.kind} <> 'watch_later' or ${t.visibility} = 'private'`,
    ),
    check('playlists_title_check', sql`char_length(${t.title}) between 1 and 150`),
    // One owner's playlists, newest first; with `visibility`, a profile's public ones.
    index('playlists_owner_recent_idx').on(t.ownerOxyUserId, t.createdAt.desc(), t.id.desc()),
    // At most one "Watch later" per owner, so two first uses at once make one.
    uniqueIndex('playlists_owner_watch_later_key')
      .on(t.ownerOxyUserId)
      .where(sql`${t.kind} = 'watch_later'`),
  ],
);

/** `playlist_items` — one post in one playlist, at its place. */
export const playlistItems = pgTable(
  'playlist_items',
  {
    playlistId: text()
      .notNull()
      .references(() => playlists.id, { onDelete: 'cascade' }),
    postId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    /** Its place, from 0. Not unique: a move renumbers the playlist in one statement. */
    position: integer().notNull(),
    addedAt: timestamptz().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'playlist_items_pkey', columns: [t.playlistId, t.postId] }),
    check('playlist_items_position_check', sql`${t.position} >= 0`),
    // A playlist's posts in order, paged on (position, post_id).
    index('playlist_items_playlist_position_idx').on(t.playlistId, t.position, t.postId),
    // The cascade from a deleted post, and "which of my playlists hold this post".
    index('playlist_items_post_idx').on(t.postId),
  ],
);
