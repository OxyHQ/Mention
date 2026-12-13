/**
 * Stories: a picture, a video or words on a colour that a person shares for 24 hours, the wire
 * shapes of `/stories` (docs/api.mdx, "Stories").
 *
 * A story is made only in the native app; every client reads, replies and reacts. A story that came
 * down stays in its author's archive, from which they gather highlights for their profile; every
 * client reads and edits those.
 */

import type { MediaItem, PostUser } from './post';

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

/** The smallest and largest a shared post's card may be drawn, as a share of the frame's width. */
export const STORY_CARD_MIN_SCALE = 0.3;
export const STORY_CARD_MAX_SCALE = 1;

/** Seconds a shared clip's story shows at most (its own length, under this). */
export const STORY_SHARED_CLIP_MAX_SECONDS = 60;

/** Stories one page of `GET /stories/archive` lists. */
export const STORY_ARCHIVE_PAGE_SIZE = 30;

/** What a story shows: a picture, a video, words on a colour, or a post or clip shared from Mention. */
export const STORY_KINDS = ['image', 'video', 'text', 'post'] as const;
export type StoryMediaKind = (typeof STORY_KINDS)[number];

/** How a picture or a video meets the story's 9:16 frame. */
export const STORY_FITS = ['cover', 'contain'] as const;
export type StoryMediaFit = (typeof STORY_FITS)[number];

/** Who may see a story: anyone signed in, the author's followers, or the author's close friends. */
export const STORY_AUDIENCES = ['everyone', 'followers', 'close_friends'] as const;
export type StoryAudience = (typeof STORY_AUDIENCES)[number];

/**
 * A layer over a story: words, a sticker, a link or a person named on it; a hashtag, a place, a
 * song, a photo or a GIF of the author's, an emoji, the author's avatar; and the interactive
 * stickers (a poll, a question, an emoji slider, a countdown, "Add yours", a reveal), a drawing,
 * and a reply the story answers (its words, its author's name and picture).
 */
export const STORY_OVERLAY_KINDS = [
  'text',
  'sticker',
  'link',
  'mention',
  'hashtag',
  'location',
  'music',
  'photo',
  'gif',
  'emoji',
  'avatar',
  'poll',
  'question',
  'slider',
  'countdown',
  'add_yours',
  'reveal',
  'drawing',
  'reply',
] as const;
export type StoryLayerKind = (typeof STORY_OVERLAY_KINDS)[number];

/** The stickers a reader acts on, each at most once per story. */
export const STORY_INTERACTIVE_KINDS = [
  'poll',
  'question',
  'slider',
  'countdown',
  'add_yours',
  'reveal',
] as const satisfies readonly StoryLayerKind[];

/** The smallest and largest a layer may be scaled. */
export const STORY_LAYER_MIN_SCALE = 0.2;
export const STORY_LAYER_MAX_SCALE = 5;

/** A poll's fewest and most options, and the characters one option may hold. */
export const STORY_POLL_MIN_OPTIONS = 2;
export const STORY_POLL_MAX_OPTIONS = 4;
export const MAX_STORY_POLL_OPTION_LENGTH = 40;

/** Characters a question sticker's answer may hold, and answers one reader may send to one sticker. */
export const MAX_STORY_ANSWER_LENGTH = 200;
export const MAX_STORY_ANSWERS_PER_READER = 10;

/** A drawing's most strokes, and its most points across them. */
export const MAX_STORY_DRAWING_STROKES = 200;
export const MAX_STORY_DRAWING_POINTS = 4000;

/** The faces a text layer is set in. */
export const STORY_TEXT_FONTS = [
  'classic',
  'modern',
  'neon',
  'typewriter',
  'strong',
  'serif',
] as const;
export type StoryLayerFont = (typeof STORY_TEXT_FONTS)[number];

/** What sits behind a text layer's words: nothing, a solid plate, or a see-through one. */
export const STORY_TEXT_BACKGROUNDS = ['none', 'solid', 'translucent'] as const;
export type StoryLayerBackground = (typeof STORY_TEXT_BACKGROUNDS)[number];

/** How a text layer's lines line up. */
export const STORY_TEXT_ALIGNS = ['start', 'center', 'end'] as const;
export type StoryLayerAlign = (typeof STORY_TEXT_ALIGNS)[number];

/** How a text layer is drawn: its face, colour (`#RRGGBB`), plate, alignment and size (12–96). */
export interface StoryLayerStyle {
  font: StoryLayerFont;
  color: string;
  background: StoryLayerBackground;
  align: StoryLayerAlign;
  size?: number;
}

/** A poll sticker's options (its question is the layer's `text`). */
export interface StoryPollConfig {
  options: string[];
}

/** An emoji slider's emoji (its question is the layer's `text`). */
export interface StorySliderConfig {
  emoji: string;
}

/** A countdown's end, an ISO time (its title is the layer's `text`). */
export interface StoryCountdownConfig {
  endsAt: string;
}

/** What an "Add yours" sticker asks for: words, a song, or a template others fill in. */
export const STORY_ADD_YOURS_VARIANTS = ['prompt', 'music', 'template'] as const;
export type StoryLayerAddYoursVariant = (typeof STORY_ADD_YOURS_VARIANTS)[number];

/** An "Add yours" sticker (its prompt is the layer's `text`; the `music` variant carries `music`). */
export interface StoryAddYoursConfig {
  variant: StoryLayerAddYoursVariant;
}

/**
 * A song from Syra's catalogue. `previewUrl` (its snippet from `startSec`) is the server's, on a
 * hydrated layer only.
 */
export interface StoryMusicConfig {
  trackId: string;
  title: string;
  artist: string;
  coverUrl?: string;
  startSec: number;
  previewUrl?: string;
}

/** A place: its name, and the place id and coordinates of the search that found it. */
export interface StoryLocationConfig {
  name: string;
  placeId?: string;
  lat?: number;
  lon?: number;
}

/** How a photo layer is framed: bare, or as a polaroid with an optional caption. */
export const STORY_PHOTO_FRAMES = ['none', 'polaroid'] as const;
export type StoryLayerPhotoFrame = (typeof STORY_PHOTO_FRAMES)[number];

/**
 * A photo's frame; a polaroid prints its `caption` and the time it was taken (`takenAt`, ISO; none:
 * the story's own time) under the picture.
 */
export interface StoryPhotoConfig {
  frame: StoryLayerPhotoFrame;
  caption?: string;
  takenAt?: string;
}

/**
 * A question sticker that carries `answer` is one response the author shared as a new story: it
 * shows the question and that answer, and takes no answers of its own.
 */
export interface StoryQuestionConfig {
  answer?: string;
}

/** The song a story plays, from its music layer: the author row's line and the snippet it plays. */
export interface StoryMusicSummary {
  title: string;
  artist: string;
  coverUrl?: string;
  previewUrl: string;
}

/** The pens a drawing is made with. */
export const STORY_DRAWING_TOOLS = ['pen', 'marker', 'highlighter', 'neon'] as const;
export type StoryDrawingTool = (typeof STORY_DRAWING_TOOLS)[number];

/**
 * One stroke of a drawing: its pen, colour (`#RRGGBB`), width as a share of the frame's width
 * (0.002–0.1), and its points as flat `x, y` pairs, fractions of the frame.
 */
export interface StoryDrawingStroke {
  tool: StoryDrawingTool;
  color: string;
  width: number;
  points: number[];
}

export interface StoryDrawingConfig {
  strokes: StoryDrawingStroke[];
}

/**
 * What the reader may know of an interactive sticker's responses. Tallies and averages go to the
 * author, and to a reader once they voted or slid; counts of responders to the author only, but an
 * "Add yours" count is public.
 */
export interface StoryLayerState {
  /** A poll's votes per option. */
  counts?: number[];
  /** The option the reader voted for. */
  voted?: number;
  /** A slider's average, 0 to 1. */
  average?: number;
  /** Where the reader left the slider, 0 to 1. */
  value?: number;
  /** How many people responded. */
  responders?: number;
  /** The reader asked to be reminded when the countdown ends. */
  reminded?: boolean;
  /** The reader answered the question at least once. */
  answered?: boolean;
}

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
  /** Its size, 1 as placed ({@link STORY_LAYER_MIN_SCALE} to {@link STORY_LAYER_MAX_SCALE}). */
  scale?: number;
  /** A photo's or a GIF's Oxy file (resolved into `image`, and a GIF's `videoUrl`). */
  mediaId?: string;
  /** A GIF's looping video. */
  videoUrl?: string;
  /** The line under the words: a song's artist, a reply's author's name. */
  subtitle?: string;
  style?: StoryLayerStyle;
  poll?: StoryPollConfig;
  question?: StoryQuestionConfig;
  slider?: StorySliderConfig;
  countdown?: StoryCountdownConfig;
  addYours?: StoryAddYoursConfig;
  music?: StoryMusicConfig;
  location?: StoryLocationConfig;
  photo?: StoryPhotoConfig;
  drawing?: StoryDrawingConfig;
  /** An interactive sticker's responses, as the reader may know them. */
  state?: StoryLayerState;
}

/** The story an "Add yours" response answers: its prompt and whose it is. */
export interface StoryRespondsTo {
  storyId: string;
  overlayId: string;
  prompt: string;
  authorUsername?: string;
}

/**
 * Where a shared post's card sits on its story: its centre at `x`, `y` (fractions of the frame,
 * 0 at the leading or top edge), `scale` its width as a share of the frame's
 * ({@link STORY_CARD_MIN_SCALE} to {@link STORY_CARD_MAX_SCALE}), turned `rotation` degrees.
 */
export interface StoryCardPlacement {
  x: number;
  y: number;
  scale: number;
  rotation: number;
}

/**
 * The post or clip a `post` story shares, as the reader may see it NOW: resolved at every read
 * through the post's own read gate, so a post deleted, made private, or whose author blocked the
 * reader since is `available: false` with nothing else ("This clip isn't available").
 */
export interface StorySharedPost {
  id: string;
  available: boolean;
  /** Its author (available only). */
  user?: PostUser;
  /** Its words, cut to the card's few lines (available only). */
  text?: string;
  /** Its first video, else its first picture: a clip plays inside the card (available only). */
  media?: MediaItem;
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
  /** A text story's words, or a picture's or a video's caption. */
  text?: string;
  /** A text story's colour, `#RRGGBB`. */
  background?: string;
  /** The second colour of a top-to-bottom gradient from `background`, `#RRGGBB`. */
  backgroundEnd?: string;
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
  /** A `post` story's post or clip, resolved for the reader. */
  sharedPost?: StorySharedPost;
  /** Where a `post` story's card sits; absent: centred at 80% of the width. */
  card?: StoryCardPlacement;
  /**
   * Present only on a story with a reveal sticker: false until the reader replied or reacted, and
   * then the picture, the video and a shared post's media are left out (`blurUrl` stands in).
   */
  revealed?: boolean;
  /** A small picture of a story not yet revealed, drawn blurred. */
  blurUrl?: string;
  /** The "Add yours" prompt this story answers. */
  respondsTo?: StoryRespondsTo;
  /** The song its music layer plays, when it has one. */
  music?: StoryMusicSummary;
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
  scale?: number;
  mediaId?: string;
  subtitle?: string;
  style?: StoryLayerStyle;
  poll?: StoryPollConfig;
  question?: StoryQuestionConfig;
  slider?: StorySliderConfig;
  countdown?: StoryCountdownConfig;
  addYours?: StoryAddYoursConfig;
  music?: StoryMusicConfig;
  location?: StoryLocationConfig;
  photo?: StoryPhotoConfig;
  drawing?: StoryDrawingConfig;
}

/**
 * `POST /stories`: a picture or a video already uploaded to the author's Oxy files, a text story,
 * or a post or clip of Mention the author may read (`kind: 'post'`, `sharedPostId`, its `card`, and
 * an optional `background` behind it; none: the clip's own blurred picture).
 */
export interface CreateStoryRequest {
  kind: StoryMediaKind;
  /** The post or clip shared (`kind: 'post'`): a public post the author may read. */
  sharedPostId?: string;
  /** Where its card sits (`kind: 'post'`). */
  card?: StoryCardPlacement;
  /** The Oxy file id of the picture or the video. */
  mediaId?: string;
  width?: number;
  height?: number;
  /** A video's length, in seconds. */
  duration?: number;
  alt?: string;
  /** A text story's words (a story made on the canvas may carry layers instead), or a picture's or a video's caption. */
  text?: string;
  background?: string;
  /** With `background`, the second colour of a top-to-bottom gradient (text and post stories). */
  backgroundEnd?: string;
  fit?: StoryMediaFit;
  audience?: StoryAudience;
  overlays?: CreateStoryLayer[];
  /** The "Add yours" sticker this story answers: one on a story the author may see. */
  respondsTo?: CreateStoryRespondsTo;
}

export interface CreateStoryRespondsTo {
  overlayId: string;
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
  /** Pass back as `?cursor=` for the next page; absent on the last. */
  nextCursor?: string;
}

/** `GET /stories/:id`: one story the reader may see (signed out: a story for everyone from a public profile, as a post). */
export interface StoryResponse {
  story: HydratedStory;
  /** Its author with their stories the reader may see up now, the story among them: what an address (`/stories/<id>`) opens. */
  reel?: StoryTrayUser;
}

/** `POST /stories/:id/stickers/:overlayId/vote`. */
export interface StoryVoteRequest {
  option: number;
}

/** `POST /stories/:id/stickers/:overlayId/slide`: 0 to 1. */
export interface StorySlideRequest {
  value: number;
}

/** `POST /stories/:id/stickers/:overlayId/answers`. */
export interface StoryAnswerRequest {
  text: string;
}

/** What a vote, a slide, an answer or a reminder answers: the sticker as the reader now knows it. */
export interface StoryStickerStateResponse {
  state: StoryLayerState;
}

/** One response to the author's sticker: a vote, a slide or an answer. */
export interface StoryStickerResponseEntry {
  id: string;
  user: PostUser;
  option?: number;
  value?: number;
  text?: string;
  createdAt: string;
}

/** `GET /stories/:id/stickers/:overlayId/responses`: the author's own sticker, newest first. */
export interface StoryStickerResponsesResponse {
  responses: StoryStickerResponseEntry[];
  total: number;
}

/** An "Add yours" prompt, as its chain shows it. */
export interface StoryAddYoursPrompt {
  storyId: string;
  overlayId: string;
  text: string;
  variant: StoryLayerAddYoursVariant;
  user: PostUser;
}

/** One story that answered a prompt. */
export interface StoryAddYoursEntry {
  story: HydratedStory;
  user: PostUser;
}

/** `GET /stories/stickers/:overlayId/add-yours`: the prompt and the stories up now that answer it. */
export interface StoryAddYoursResponse {
  prompt: StoryAddYoursPrompt;
  responses: StoryAddYoursEntry[];
  total: number;
}

/**
 * `story:sticker` on `/notifications`, to the author only: a sticker of theirs changed (a vote, a
 * slide, an answer), with its state as the author sees it.
 */
export interface StoryStickerEvent {
  storyId: string;
  overlayId: string;
  state: StoryLayerState;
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
