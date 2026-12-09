/**
 * Stories: a picture, a video or words on a colour that a person shares for 24 hours
 * (`routes/stories.routes.ts`, docs/api.mdx "Stories").
 *
 * - `stories` — one row per story. Its media is ONE Oxy file the author uploaded (or none, for a
 *   text story), so the media's columns live on the row rather than in a child table.
 * - `story_overlays` — the layers over a story (words, stickers, links, mentions), each placed by
 *   a fraction of the frame. A child table, not jsonb: their shape is known, and a mention names
 *   an account a notification is written for.
 * - `story_views` — who has seen which story: the reader's seen state, and the author's
 *   "Seen by" list.
 * - `story_likes` — the heart under a story, one per reader.
 * - `story_reactions` — the quick emoji a reader sent, one per reader (the latest replaces it).
 * - `story_close_friends` — the people an author shares close-friends stories with.
 * - `story_mutes` — authors whose stories a reader no longer sees in the tray (their posts stay).
 *
 * A story is DELETED when its author removes it or the expiry sweep collects it
 * (`db/expiry.ts`, a week after it came down); everything about it cascades with it. A reply
 * is a private mention (`posts`) and outlives the story, like any conversation.
 */

import { sql } from 'drizzle-orm';
import {
  check,
  doublePrecision,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  unique,
} from 'drizzle-orm/pg-core';
import { createdAt, generatedId, inList, timestamptz } from '@oxy.so/db';
import {
  STORY_AUDIENCES,
  STORY_FITS,
  STORY_KINDS,
  STORY_OVERLAY_KINDS,
} from '@mention/shared-types/story';

/** How long a story is kept after it came down, in seconds, before the sweep deletes it. */
export const STORY_RETENTION_SECONDS = 7 * 24 * 60 * 60;

/** `stories` — one story of one person. */
export const stories = pgTable(
  'stories',
  {
    id: generatedId(),
    /** The author, an Oxy account id — no foreign key. */
    oxyUserId: text().notNull(),
    kind: text({ enum: STORY_KINDS }).notNull(),
    /** The Oxy file id of the picture or the video; NULL for a text story. */
    mediaId: text(),
    width: integer(),
    height: integer(),
    durationSec: doublePrecision(),
    alt: text(),
    /** A text story's words. */
    text: text(),
    /** A text story's colour, `#RRGGBB`. */
    background: text(),
    fit: text({ enum: STORY_FITS }).notNull().default('cover'),
    audience: text({ enum: STORY_AUDIENCES }).notNull().default('everyone'),
    createdAt: createdAt(),
    /** When it comes down: `created_at` + 24 h, written by the application. */
    expiresAt: timestamptz().notNull(),
  },
  (t) => [
    check('stories_kind_check', sql`${t.kind} in (${sql.raw(inList(STORY_KINDS))})`),
    check('stories_fit_check', sql`${t.fit} in (${sql.raw(inList(STORY_FITS))})`),
    check('stories_audience_check', sql`${t.audience} in (${sql.raw(inList(STORY_AUDIENCES))})`),
    // A picture or a video names its file; words on a colour carry their words.
    check(
      'stories_content_check',
      sql`(${t.kind} = 'text' and ${t.text} is not null) or (${t.kind} <> 'text' and ${t.mediaId} is not null)`,
    ),
    // One author's stories up now, newest last: the tray, a profile ring, the author's own.
    index('stories_author_expiry_idx').on(t.oxyUserId, t.expiresAt),
    // Required by the expiry sweep.
    index('stories_expires_at_idx').on(t.expiresAt),
  ],
);

/** `story_overlays` — the layers over a story, in the order they are drawn. */
export const storyOverlays = pgTable(
  'story_overlays',
  {
    id: generatedId(),
    storyId: text()
      .notNull()
      .references(() => stories.id, { onDelete: 'cascade' }),
    position: integer().notNull(),
    kind: text({ enum: STORY_OVERLAY_KINDS }).notNull(),
    x: doublePrecision().notNull(),
    y: doublePrecision().notNull(),
    text: text(),
    /** A sticker's picture, an https address. */
    image: text(),
    /** Where a link leads, https. */
    url: text(),
    /** The account a mention names — no foreign key. */
    mentionedOxyUserId: text(),
    rotation: doublePrecision().notNull().default(0),
  },
  (t) => [
    check('story_overlays_kind_check', sql`${t.kind} in (${sql.raw(inList(STORY_OVERLAY_KINDS))})`),
    check(
      'story_overlays_position_check',
      sql`${t.x} >= 0 and ${t.x} <= 1 and ${t.y} >= 0 and ${t.y} <= 1`,
    ),
    check(
      'story_overlays_mention_check',
      sql`(${t.kind} = 'mention') = (${t.mentionedOxyUserId} is not null)`,
    ),
    unique('story_overlays_story_position_key').on(t.storyId, t.position),
  ],
);

/** `story_views` — a reader saw a story. */
export const storyViews = pgTable(
  'story_views',
  {
    storyId: text()
      .notNull()
      .references(() => stories.id, { onDelete: 'cascade' }),
    /** An Oxy account id — no foreign key. */
    viewerOxyUserId: text().notNull(),
    viewedAt: timestamptz().notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'story_views_pkey', columns: [t.storyId, t.viewerOxyUserId] }),
    // The author's "Seen by", newest first.
    index('story_views_story_recent_idx').on(t.storyId, t.viewedAt.desc()),
  ],
);

/** `story_likes` — a reader's heart on a story. */
export const storyLikes = pgTable(
  'story_likes',
  {
    storyId: text()
      .notNull()
      .references(() => stories.id, { onDelete: 'cascade' }),
    /** An Oxy account id — no foreign key. */
    oxyUserId: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ name: 'story_likes_pkey', columns: [t.storyId, t.oxyUserId] })],
);

/** `story_reactions` — the quick emoji a reader sent; a new one replaces it. */
export const storyReactions = pgTable(
  'story_reactions',
  {
    storyId: text()
      .notNull()
      .references(() => stories.id, { onDelete: 'cascade' }),
    /** An Oxy account id — no foreign key. */
    oxyUserId: text().notNull(),
    emoji: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: 'story_reactions_pkey', columns: [t.storyId, t.oxyUserId] }),
    check('story_reactions_emoji_check', sql`char_length(${t.emoji}) between 1 and 16`),
  ],
);

/** `story_close_friends` — the people an author shares close-friends stories with. */
export const storyCloseFriends = pgTable(
  'story_close_friends',
  {
    /** Oxy account ids — no foreign keys. */
    ownerOxyUserId: text().notNull(),
    memberOxyUserId: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({
      name: 'story_close_friends_pkey',
      columns: [t.ownerOxyUserId, t.memberOxyUserId],
    }),
    // "Whose close friend am I": the tray reads it for the authors it shows.
    index('story_close_friends_member_idx').on(t.memberOxyUserId),
  ],
);

/** `story_mutes` — a reader no longer sees an author's stories (their posts are untouched). */
export const storyMutes = pgTable(
  'story_mutes',
  {
    /** Oxy account ids — no foreign keys. */
    userId: text().notNull(),
    mutedId: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ name: 'story_mutes_pkey', columns: [t.userId, t.mutedId] })],
);
