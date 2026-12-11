/**
 * Stories: a picture, a video or words on a colour that a person shares for 24 hours
 * (`routes/stories.routes.ts`, docs/api.mdx "Stories").
 *
 * - `stories` — one row per story. Its media is ONE Oxy file the author uploaded (or none, for a
 *   text story or a shared post), so the media's columns live on the row rather than in a child
 *   table. A `post` story names the post it shares and where its card sits.
 * - `story_overlays` — the layers over a story (words, stickers, links, mentions), each placed by
 *   a fraction of the frame. A child table, not jsonb: their shape is known, and a mention names
 *   an account a notification is written for.
 * - `story_views` — who has seen which story: the reader's seen state, and the author's
 *   "Seen by" list.
 * - `story_likes` — the heart under a story, one per reader.
 * - `story_reactions` — the quick emoji a reader sent, one per reader (the latest replaces it).
 * - `story_close_friends` — the people an author shares close-friends stories with.
 * - `story_mutes` — authors whose stories a reader no longer sees in the tray (their posts stay).
 * - `story_highlights` — a person's highlights: a titled, ordered set of their stories kept on their
 *   profile after the stories came down, with a cover.
 * - `story_highlight_items` — one story in one highlight, at its place.
 * - `story_poll_votes`, `story_slider_values`, `story_question_answers`,
 *   `story_countdown_reminders` — readers' responses to a story's interactive stickers, each keyed
 *   by the sticker's overlay (so they go with it). Only the story's author reads who answered.
 * - `story_add_yours` — a story that answers another's "Add yours" sticker.
 * - `story_reveal_unlocks` — a reader who replied or reacted to a story with a reveal sticker, and
 *   so sees it unblurred.
 *
 * A story that came down stays as its author's ARCHIVE: only its author reads it there
 * (`GET /stories/archive`), and other people see it again only through a highlight it is in. So a
 * story is DELETED only when its author removes it or the account is erased; everything about it
 * cascades with it, out of every highlight too. A reply is a private mention (`posts`) and outlives
 * the story, like any conversation.
 */

import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  smallint,
  text,
  unique,
} from 'drizzle-orm/pg-core';
import { createdAt, generatedId, inList, timestamptz, updatedAt } from '@oxy.so/db';
import {
  MAX_STORY_ANSWER_LENGTH,
  MAX_STORY_HIGHLIGHT_TITLE_LENGTH,
  STORY_AUDIENCES,
  STORY_FITS,
  STORY_KINDS,
  STORY_OVERLAY_KINDS,
  STORY_LAYER_MAX_SCALE,
  STORY_LAYER_MIN_SCALE,
  STORY_POLL_MAX_OPTIONS,
} from '@mention/shared-types/story';
import type { StoryLayer } from '@mention/shared-types/story';

/**
 * A layer's kind-specific settings, validated by `storyService.parseOverlay` before they are
 * stored: the text style, a poll's options, a slider's emoji, a countdown's end, an "Add yours"
 * variant, a song, a place, a photo's frame, a drawing's strokes.
 */
export type StoryOverlayData = Partial<
  Pick<
    StoryLayer,
    | 'style'
    | 'poll'
    | 'question'
    | 'slider'
    | 'countdown'
    | 'addYours'
    | 'music'
    | 'location'
    | 'photo'
    | 'drawing'
    | 'subtitle'
  >
>;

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
    /** A text story's words, or a picture's or a video's caption. */
    text: text(),
    /** A text story's colour, `#RRGGBB`, or the colour behind a shared post's card. */
    background: text(),
    /** The second colour of a top-to-bottom gradient behind a text story or a shared post's card. */
    backgroundEnd: text(),
    /**
     * The post or clip a `post` story shares — no foreign key: a post deleted later leaves the
     * story up, drawn as "This clip isn't available" (`storyService.hydrateStories`).
     */
    sharedPostId: text(),
    /** Where a shared post's card sits: its centre (fractions), width share and turn. */
    cardX: doublePrecision(),
    cardY: doublePrecision(),
    cardScale: doublePrecision(),
    cardRotation: doublePrecision(),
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
    // A picture or a video names its file; a shared post names it. Words on a colour carry their
    // words or, made on the canvas, their layers instead (`parseCreateStory` holds that one).
    check(
      'stories_content_check',
      sql`(${t.kind} = 'text') or (${t.kind} in ('image', 'video') and ${t.mediaId} is not null) or (${t.kind} = 'post' and ${t.sharedPostId} is not null)`,
    ),
    // One author's stories up now, newest last: the tray, a profile ring, the author's own; and
    // their archive, newest first (`expires_at` is `created_at` + 24 h, so it orders the same).
    index('stories_author_expiry_idx').on(t.oxyUserId, t.expiresAt),
    // The expiry sweep's, which no longer collects stories: the previous image still sweeps on it
    // while this one rolls out, so it is dropped in a later release.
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
    /** Its size, 1 as placed. */
    scale: doublePrecision().notNull().default(1),
    /** A photo's or a GIF's Oxy file id, the author's own (made public when the story is made). */
    mediaId: text(),
    /** Its kind's settings ({@link StoryOverlayData}); NULL for a kind with none. */
    data: jsonb().$type<StoryOverlayData>(),
  },
  (t) => [
    check(
      'story_overlays_scale_check',
      sql`${t.scale} >= ${sql.raw(String(STORY_LAYER_MIN_SCALE))} and ${t.scale} <= ${sql.raw(String(STORY_LAYER_MAX_SCALE))}`,
    ),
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

/** `story_highlights` — one person's highlight: a title, a cover and their stories in order. */
export const storyHighlights = pgTable(
  'story_highlights',
  {
    id: generatedId(),
    /** The author, an Oxy account id — no foreign key. */
    oxyUserId: text().notNull(),
    title: text().notNull(),
    /** The story of the highlight whose picture is the cover; NULL = the first story's. */
    coverStoryId: text().references(() => stories.id, { onDelete: 'set null' }),
    /** An image the author uploaded to their Oxy files as the cover, in place of a story's. */
    coverMediaId: text(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'story_highlights_title_check',
      sql`char_length(${t.title}) between 1 and ${sql.raw(String(MAX_STORY_HIGHLIGHT_TITLE_LENGTH))}`,
    ),
    // A cover is a story OR an uploaded image, never both.
    check(
      'story_highlights_cover_check',
      sql`${t.coverStoryId} is null or ${t.coverMediaId} is null`,
    ),
    // One person's highlights, newest first: their profile's row.
    index('story_highlights_author_recent_idx').on(t.oxyUserId, t.createdAt.desc(), t.id.desc()),
  ],
);

/** `story_highlight_items` — one story in one highlight, at its place. */
export const storyHighlightItems = pgTable(
  'story_highlight_items',
  {
    highlightId: text()
      .notNull()
      .references(() => storyHighlights.id, { onDelete: 'cascade' }),
    storyId: text()
      .notNull()
      .references(() => stories.id, { onDelete: 'cascade' }),
    /** Its place, from 0. An edit writes the whole order again. */
    position: integer().notNull(),
  },
  (t) => [
    primaryKey({ name: 'story_highlight_items_pkey', columns: [t.highlightId, t.storyId] }),
    check('story_highlight_items_position_check', sql`${t.position} >= 0`),
    // The cascade from a deleted story.
    index('story_highlight_items_story_idx').on(t.storyId),
  ],
);

/** `story_poll_votes` — a reader's vote on a poll sticker, one each, never changed. */
export const storyPollVotes = pgTable(
  'story_poll_votes',
  {
    overlayId: text()
      .notNull()
      .references(() => storyOverlays.id, { onDelete: 'cascade' }),
    /** An Oxy account id — no foreign key. */
    oxyUserId: text().notNull(),
    /** The option's place, from 0. */
    option: smallint().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: 'story_poll_votes_pkey', columns: [t.overlayId, t.oxyUserId] }),
    check(
      'story_poll_votes_option_check',
      sql`${t.option} >= 0 and ${t.option} < ${sql.raw(String(STORY_POLL_MAX_OPTIONS))}`,
    ),
    // Erasure's batch key.
    index('story_poll_votes_user_idx').on(t.oxyUserId),
  ],
);

/** `story_slider_values` — where a reader left an emoji slider, one each. */
export const storySliderValues = pgTable(
  'story_slider_values',
  {
    overlayId: text()
      .notNull()
      .references(() => storyOverlays.id, { onDelete: 'cascade' }),
    /** An Oxy account id — no foreign key. */
    oxyUserId: text().notNull(),
    value: doublePrecision().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: 'story_slider_values_pkey', columns: [t.overlayId, t.oxyUserId] }),
    check('story_slider_values_value_check', sql`${t.value} >= 0 and ${t.value} <= 1`),
    index('story_slider_values_user_idx').on(t.oxyUserId),
  ],
);

/** `story_question_answers` — a reader's answer to a question sticker; a reader may send several. */
export const storyQuestionAnswers = pgTable(
  'story_question_answers',
  {
    id: generatedId(),
    overlayId: text()
      .notNull()
      .references(() => storyOverlays.id, { onDelete: 'cascade' }),
    /** An Oxy account id — no foreign key. */
    oxyUserId: text().notNull(),
    text: text().notNull(),
    /** The author put it away: no longer listed. */
    hidden: boolean().notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    check(
      'story_question_answers_text_check',
      sql`char_length(${t.text}) between 1 and ${sql.raw(String(MAX_STORY_ANSWER_LENGTH))}`,
    ),
    // The author's list, newest first.
    index('story_question_answers_overlay_recent_idx').on(t.overlayId, t.createdAt.desc()),
    index('story_question_answers_user_idx').on(t.oxyUserId),
  ],
);

/**
 * `story_countdown_reminders` — a reader asked to hear when a countdown ends. `ends_at` is the
 * countdown's, copied so the reminder job reads one index; `notified_at` is set once told.
 */
export const storyCountdownReminders = pgTable(
  'story_countdown_reminders',
  {
    overlayId: text()
      .notNull()
      .references(() => storyOverlays.id, { onDelete: 'cascade' }),
    /** An Oxy account id — no foreign key. */
    oxyUserId: text().notNull(),
    endsAt: timestamptz().notNull(),
    notifiedAt: timestamptz(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: 'story_countdown_reminders_pkey', columns: [t.overlayId, t.oxyUserId] }),
    // The reminder job's: the ones due and not told yet.
    index('story_countdown_reminders_due_idx').on(t.endsAt).where(sql`${t.notifiedAt} is null`),
    index('story_countdown_reminders_user_idx').on(t.oxyUserId),
  ],
);

/** `story_add_yours` — a story that answers an "Add yours" sticker. */
export const storyAddYours = pgTable(
  'story_add_yours',
  {
    responseStoryId: text()
      .primaryKey()
      .references(() => stories.id, { onDelete: 'cascade' }),
    overlayId: text()
      .notNull()
      .references(() => storyOverlays.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [
    // The chain of one prompt, newest first.
    index('story_add_yours_overlay_recent_idx').on(t.overlayId, t.createdAt.desc()),
  ],
);

/** `story_reveal_unlocks` — a reader who replied or reacted to a story with a reveal sticker. */
export const storyRevealUnlocks = pgTable(
  'story_reveal_unlocks',
  {
    storyId: text()
      .notNull()
      .references(() => stories.id, { onDelete: 'cascade' }),
    /** An Oxy account id — no foreign key. */
    oxyUserId: text().notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ name: 'story_reveal_unlocks_pkey', columns: [t.storyId, t.oxyUserId] }),
    index('story_reveal_unlocks_user_idx').on(t.oxyUserId),
  ],
);
