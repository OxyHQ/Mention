/**
 * The rules of a story layer's kind-specific settings, as plain functions (tested on their own):
 * what each sticker kind must carry, how its settings are checked and normalized into the
 * `story_overlays.data` it stores, and what a reader may know of an interactive sticker's responses
 * (`StoryLayerState`). docs/api.mdx "Stories" → "Stickers".
 */

import {
  MAX_STORY_ANSWER_LENGTH,
  MAX_STORY_DRAWING_POINTS,
  MAX_STORY_DRAWING_STROKES,
  MAX_STORY_POLL_OPTION_LENGTH,
  MAX_STORY_TEXT_LENGTH,
  STORY_ADD_YOURS_VARIANTS,
  STORY_DRAWING_TOOLS,
  STORY_INTERACTIVE_KINDS,
  STORY_LAYER_MAX_SCALE,
  STORY_LAYER_MIN_SCALE,
  STORY_PHOTO_FRAMES,
  STORY_POLL_MAX_OPTIONS,
  STORY_POLL_MIN_OPTIONS,
  STORY_TEXT_ALIGNS,
  STORY_TEXT_BACKGROUNDS,
  STORY_TEXT_FONTS,
  type CreateStoryLayer,
  type StoryDrawingStroke,
  type StoryLayerKind,
  type StoryLayerState,
} from '@mention/shared-types';
import type { StoryOverlayData } from '../../db/schema/stories';
import type { StickerAggregates } from '../../db/stories/stickerRepository';
import { ApiError } from '../../utils/error';

const HEX_COLOR = /^#[0-9a-f]{6}$/i;
const HASHTAG = /^[\p{L}\p{N}_]{1,50}$/u;
const MAX_EMOJI_LENGTH = 16;
/** How far ahead a countdown may end: a year. */
const MAX_COUNTDOWN_MS = 366 * 24 * 60 * 60 * 1000;
/** How far ahead of now a photo's time may be (a clock running fast): a day. */
const MAX_TAKEN_AHEAD_MS = 24 * 60 * 60 * 1000;

function bad(message: string): never {
  throw new ApiError(400, message, 'INVALID_STORY');
}

function obj(value: unknown, field: string): Record<string, unknown> {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    bad(`${field} must be an object`);
  }
  return value as Record<string, unknown>;
}

/** Trimmed words of at most `max` characters; none for empty or absent. */
export function words(value: unknown, field: string, max: number): string | undefined {
  if (value == null || value === '') return undefined;
  if (typeof value !== 'string') bad(`${field} must be a string`);
  const trimmed = value.trim();
  if (trimmed.length > max) bad(`${field} is too long`);
  return trimmed.length > 0 ? trimmed : undefined;
}

function required(value: unknown, field: string, max: number): string {
  const text = words(value, field, max);
  if (text === undefined) bad(`${field} is required`);
  return text;
}

function pick<T extends string>(value: unknown, allowed: readonly T[], field: string): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    bad(`${field} must be one of ${allowed.join(', ')}`);
  }
  return value as T;
}

function finite(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    bad(`${field} must be between ${min} and ${max}`);
  }
  return value;
}

function colour(value: unknown, field: string): string {
  if (typeof value !== 'string' || !HEX_COLOR.test(value)) bad(`${field} must be a #RRGGBB colour`);
  return value.toLowerCase();
}

function https(value: unknown, field: string): string | undefined {
  const text = words(value, field, 2048);
  if (text === undefined) return undefined;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    bad(`${field} must be an https address`);
  }
  if (url.protocol !== 'https:') bad(`${field} must be an https address`);
  return url.toString();
}

/** Whether `value` is one emoji (a reaction's rule: short, no letters or digits). */
export function isOneEmoji(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.trim().length <= MAX_EMOJI_LENGTH &&
    !/[\p{L}\p{N}]/u.test(value)
  );
}

/** A layer's size, 1 when absent. */
export function parseScale(value: unknown, field: string): number {
  if (value == null) return 1;
  return finite(value, field, STORY_LAYER_MIN_SCALE, STORY_LAYER_MAX_SCALE);
}

function parseStyle(value: unknown, field: string): StoryOverlayData['style'] {
  const style = obj(value, field);
  const size = style.size == null ? undefined : finite(style.size, `${field}.size`, 12, 96);
  return {
    font: pick(style.font, STORY_TEXT_FONTS, `${field}.font`),
    color: colour(style.color, `${field}.color`),
    background: pick(style.background, STORY_TEXT_BACKGROUNDS, `${field}.background`),
    align: pick(style.align, STORY_TEXT_ALIGNS, `${field}.align`),
    ...(size !== undefined ? { size } : {}),
  };
}

function parseMusic(value: unknown, field: string): NonNullable<StoryOverlayData['music']> {
  const music = obj(value, field);
  const coverUrl = https(music.coverUrl, `${field}.coverUrl`);
  return {
    trackId: required(music.trackId, `${field}.trackId`, 128),
    title: required(music.title, `${field}.title`, 200),
    artist: required(music.artist, `${field}.artist`, 200),
    ...(coverUrl ? { coverUrl } : {}),
    startSec: music.startSec == null ? 0 : finite(music.startSec, `${field}.startSec`, 0, 3600),
  };
}

function parseStrokes(value: unknown, field: string): StoryDrawingStroke[] {
  const drawing = obj(value, field);
  if (!Array.isArray(drawing.strokes) || drawing.strokes.length === 0) {
    bad(`${field}.strokes must be a list of strokes`);
  }
  if (drawing.strokes.length > MAX_STORY_DRAWING_STROKES) bad(`${field} has too many strokes`);
  let points = 0;
  return drawing.strokes.map((input: unknown, index: number) => {
    const at = `${field}.strokes[${index}]`;
    const stroke = obj(input, at);
    if (
      !Array.isArray(stroke.points) ||
      stroke.points.length < 2 ||
      stroke.points.length % 2 !== 0 ||
      stroke.points.some((p) => typeof p !== 'number' || !Number.isFinite(p) || p < 0 || p > 1)
    ) {
      bad(`${at}.points must be x, y pairs between 0 and 1`);
    }
    points += stroke.points.length / 2;
    if (points > MAX_STORY_DRAWING_POINTS) bad(`${field} has too many points`);
    return {
      tool: pick(stroke.tool, STORY_DRAWING_TOOLS, `${at}.tool`),
      color: colour(stroke.color, `${at}.color`),
      width: finite(stroke.width, `${at}.width`, 0.002, 0.1),
      points: stroke.points as number[],
    };
  });
}

/** What a parsed layer carries besides its place and turn. */
export interface ParsedSticker {
  text: string | null;
  image: string | null;
  url: string | null;
  mediaId: string | null;
  data: StoryOverlayData | null;
}

/**
 * Check one layer's kind-specific content and normalize it into what is stored. The old kinds
 * (text, sticker, link, mention) keep their rules; a text layer may carry a style.
 */
export function parseStickerContent(
  kind: StoryLayerKind,
  input: CreateStoryLayer,
  field: string,
  now = new Date(),
): ParsedSticker {
  const text = words(input.text, `${field}.text`, 500);
  const image = https(input.image, `${field}.image`);
  const url = https(input.url, `${field}.url`);
  const mediaId = words(input.mediaId, `${field}.mediaId`, 128);
  if (mediaId && /^https?:\/\//i.test(mediaId)) bad(`${field}.mediaId must be an Oxy file id`);
  const data: StoryOverlayData = {};
  if (input.style != null) data.style = parseStyle(input.style, `${field}.style`);
  const content: ParsedSticker = {
    text: text ?? null,
    image: null,
    url: null,
    mediaId: null,
    data,
  };

  switch (kind) {
    case 'text':
      if (!text) bad(`${field} has no text`);
      break;
    case 'sticker':
      if (!image) bad(`${field} has no image`);
      content.image = image;
      // A catalogue sticker's animation (its Lottie JSON on Oxy's CDN), played over the still.
      content.url = url ?? null;
      break;
    case 'link':
      if (!url) bad(`${field} has no url`);
      content.url = url;
      break;
    case 'mention':
      break;
    case 'hashtag': {
      const tag = (text ?? '').replace(/^#/, '');
      if (!HASHTAG.test(tag)) bad(`${field}.text must be a hashtag`);
      content.text = tag;
      break;
    }
    case 'location': {
      const location = obj(input.location, `${field}.location`);
      const name = required(location.name, `${field}.location.name`, 80);
      const placeId = words(location.placeId, `${field}.location.placeId`, 128);
      data.location = {
        name,
        ...(placeId ? { placeId } : {}),
        ...(location.lat != null
          ? { lat: finite(location.lat, `${field}.location.lat`, -90, 90) }
          : {}),
        ...(location.lon != null
          ? { lon: finite(location.lon, `${field}.location.lon`, -180, 180) }
          : {}),
      };
      content.text = name;
      break;
    }
    case 'music': {
      data.music = parseMusic(input.music, `${field}.music`);
      content.text = data.music.title;
      data.subtitle = data.music.artist;
      break;
    }
    case 'photo': {
      if (!mediaId) bad(`${field} has no mediaId`);
      content.mediaId = mediaId;
      const photo = input.photo == null ? { frame: 'none' } : obj(input.photo, `${field}.photo`);
      const caption = words(photo.caption, `${field}.photo.caption`, 40);
      let takenAt: string | undefined;
      if (photo.takenAt != null) {
        const time = typeof photo.takenAt === 'string' ? Date.parse(photo.takenAt) : Number.NaN;
        if (!Number.isFinite(time) || time > now.getTime() + MAX_TAKEN_AHEAD_MS) {
          bad(`${field}.photo.takenAt must be a past ISO time`);
        }
        takenAt = new Date(time).toISOString();
      }
      data.photo = {
        frame: pick(photo.frame, STORY_PHOTO_FRAMES, `${field}.photo.frame`),
        ...(caption ? { caption } : {}),
        ...(takenAt ? { takenAt } : {}),
      };
      break;
    }
    case 'gif':
      if (!mediaId) bad(`${field} has no mediaId`);
      content.mediaId = mediaId;
      break;
    case 'emoji':
      if (!isOneEmoji(input.text)) bad(`${field}.text must be one emoji`);
      content.text = input.text.trim();
      break;
    case 'avatar':
      if (!image) bad(`${field} has no image`);
      content.image = image;
      break;
    case 'poll': {
      const poll = obj(input.poll, `${field}.poll`);
      if (
        !Array.isArray(poll.options) ||
        poll.options.length < STORY_POLL_MIN_OPTIONS ||
        poll.options.length > STORY_POLL_MAX_OPTIONS
      ) {
        bad(`${field}.poll needs ${STORY_POLL_MIN_OPTIONS} to ${STORY_POLL_MAX_OPTIONS} options`);
      }
      data.poll = {
        options: poll.options.map((option: unknown, index: number) =>
          required(option, `${field}.poll.options[${index}]`, MAX_STORY_POLL_OPTION_LENGTH),
        ),
      };
      content.text = words(input.text, `${field}.text`, 80) ?? null;
      break;
    }
    case 'question': {
      content.text = required(input.text, `${field}.text`, 80);
      if (input.question != null) {
        const question = obj(input.question, `${field}.question`);
        const answer = words(question.answer, `${field}.question.answer`, MAX_STORY_ANSWER_LENGTH);
        if (answer) data.question = { answer };
      }
      break;
    }
    case 'slider': {
      const slider = obj(input.slider, `${field}.slider`);
      if (!isOneEmoji(slider.emoji)) bad(`${field}.slider.emoji must be one emoji`);
      data.slider = { emoji: slider.emoji.trim() };
      content.text = words(input.text, `${field}.text`, 80) ?? null;
      break;
    }
    case 'countdown': {
      content.text = required(input.text, `${field}.text`, 40);
      const countdown = obj(input.countdown, `${field}.countdown`);
      const ends = typeof countdown.endsAt === 'string' ? Date.parse(countdown.endsAt) : Number.NaN;
      if (
        !Number.isFinite(ends) ||
        ends <= now.getTime() ||
        ends > now.getTime() + MAX_COUNTDOWN_MS
      ) {
        bad(`${field}.countdown.endsAt must be a future time within a year`);
      }
      data.countdown = { endsAt: new Date(ends).toISOString() };
      break;
    }
    case 'add_yours': {
      content.text = required(input.text, `${field}.text`, 80);
      const addYours = obj(input.addYours ?? { variant: 'prompt' }, `${field}.addYours`);
      const variant = pick(addYours.variant, STORY_ADD_YOURS_VARIANTS, `${field}.addYours.variant`);
      data.addYours = { variant };
      if (variant === 'music') {
        data.music = parseMusic(input.music, `${field}.music`);
      }
      break;
    }
    case 'reveal':
      content.text = words(input.text, `${field}.text`, 60) ?? null;
      break;
    case 'reply': {
      // A reply the story answers: its words, its author's name, and their picture.
      content.text = required(input.text, `${field}.text`, MAX_STORY_TEXT_LENGTH);
      data.subtitle = required(input.subtitle, `${field}.subtitle`, 200);
      content.image = image ?? null;
      break;
    }
    case 'drawing':
      data.drawing = { strokes: parseStrokes(input.drawing, `${field}.drawing`) };
      content.text = null;
      break;
  }
  if (input.subtitle != null && kind !== 'music' && kind !== 'reply') {
    const subtitle = words(input.subtitle, `${field}.subtitle`, 200);
    if (subtitle) data.subtitle = subtitle;
  }
  content.data = Object.keys(data).length > 0 ? data : null;
  return content;
}

/** At most one of each interactive sticker, and one drawing, per story. */
export function assertStickerLimits(kinds: readonly StoryLayerKind[]): void {
  for (const once of [...STORY_INTERACTIVE_KINDS, 'drawing'] as const) {
    if (kinds.filter((kind) => kind === once).length > 1)
      bad(`A story may carry one ${once} sticker`);
  }
}

/** A song's snippet on Syra, from `startSec`. */
export function musicPreviewUrl(base: string, trackId: string, startSec: number): string {
  const root = base.replace(/\/+$/, '');
  return `${root}/api/preview/${encodeURIComponent(trackId)}.mp3?start=${Math.max(0, Math.round(startSec))}`;
}

/**
 * What `isOwn` (the author) or another reader may know of one interactive sticker. Tallies and
 * averages go to the author, and to a reader once they voted or slid; responder counts to the author
 * only, but an "Add yours" count is everyone's.
 */
export function stickerStateFor(
  overlay: { id: string; kind: StoryLayerKind },
  isOwn: boolean,
  agg: StickerAggregates,
): StoryLayerState | undefined {
  const id = overlay.id;
  switch (overlay.kind) {
    case 'poll': {
      const counts = agg.pollCounts.get(id) ?? [];
      const responders = counts.reduce((sum, value) => sum + value, 0);
      if (isOwn) return { counts, responders };
      const voted = agg.pollVoted.get(id);
      return voted === undefined ? {} : { counts, voted };
    }
    case 'slider': {
      const slider = agg.slider.get(id);
      if (isOwn) {
        return {
          responders: slider?.count ?? 0,
          ...(slider && slider.count > 0 ? { average: slider.average } : {}),
        };
      }
      const value = agg.sliderValue.get(id);
      return value === undefined
        ? {}
        : { value, ...(slider && slider.count > 0 ? { average: slider.average } : {}) };
    }
    case 'question':
      if (isOwn) return { responders: agg.answerCounts.get(id) ?? 0 };
      return agg.answered.has(id) ? { answered: true } : {};
    case 'countdown':
      if (isOwn) return { responders: agg.reminderCounts.get(id) ?? 0 };
      return { reminded: agg.reminded.has(id) };
    case 'add_yours':
      return { responders: agg.addYoursCounts.get(id) ?? 0 };
    default:
      return undefined;
  }
}
