import { scanTextEntities, trimUrlTrailingPunctuation } from '@mention/shared-types/textEntities';
import { normalizeApBody } from '../../../utils/federation/plainTextToApHtml';

/**
 * A local post's body as Bluesky text: `app.bsky.feed.post` `text` and its
 * `facets` (docs/bluesky-native.md#outbound). Pure.
 *
 * The body is read the way the ActivityPub Note builder reads it
 * (`linkifyApHtml`): the same normalization, the same scanner and the same three
 * entity kinds — a URL, a `[mention:<id>]` placeholder, a `#hashtag` — so a post
 * says the same thing on both networks. Only the output differs: plain text
 * plus facets instead of HTML anchors.
 *
 * Facet offsets are UTF-8 BYTE offsets into `text`, as the lexicon requires;
 * spans are kept in UTF-16 indexes while the text is built and converted once
 * at the end.
 */

/** Bluesky's limit on a post's text, in graphemes. */
export const MAX_POST_GRAPHEMES = 300;

/** Bluesky's limits on a hashtag facet's tag. */
const MAX_TAG_GRAPHEMES = 64;
const MAX_TAG_BYTES = 640;

/** Who a `[mention:<id>]` placeholder names. */
export interface MentionTarget {
  /** The account's handle or acct, without `@`: the visible text. */
  label: string;
  /**
   * The account's DID when it has one on Bluesky (a Bluesky account, or a
   * Mention user with an active account). Without it the mention is plain text.
   */
  did?: string;
}

type SpanFeature =
  | { kind: 'mention'; did: string }
  | { kind: 'link'; uri: string }
  | { kind: 'tag'; tag: string };

/** A facet while the text is built: UTF-16 indexes into the text. */
export type TextSpan = { start: number; end: number } & SpanFeature;

/** A body as text with its spans, before it is fitted to the record. */
export interface RenderedText {
  text: string;
  spans: TextSpan[];
}

/** An `app.bsky.richtext.facet`. */
export interface Facet {
  index: { byteStart: number; byteEnd: number };
  features: Array<
    | { $type: 'app.bsky.richtext.facet#mention'; did: string }
    | { $type: 'app.bsky.richtext.facet#link'; uri: string }
    | { $type: 'app.bsky.richtext.facet#tag'; tag: string }
  >;
}

const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** The number of graphemes (user-perceived characters) in `text`. */
export function graphemeLength(text: string): number {
  let count = 0;
  for (const _ of segmenter.segment(text)) count++;
  return count;
}

/** The UTF-16 index after the first `graphemes` graphemes of `text`. */
function graphemeBoundary(text: string, graphemes: number): number {
  let seen = 0;
  for (const segment of segmenter.segment(text)) {
    if (seen === graphemes) return segment.index;
    seen++;
  }
  return text.length;
}

/** `text` cut to at most `max` graphemes, never inside one. */
export function truncateGraphemes(text: string, max: number): string {
  return graphemeLength(text) <= max ? text : text.slice(0, graphemeBoundary(text, max));
}

/** The entity kinds the ActivityPub Note builder reads (`linkifyApHtml`). */
const ENTITY_KINDS = ['url', 'mentionPlaceholder', 'hashtag'] as const;

/**
 * The body as text and spans. A mention of an account with a DID becomes
 * `@<handle>` and a `#mention`; one without stays `@<label>`, plain; one that
 * resolves to nobody is dropped, as the Note builder drops it.
 */
export function renderPostText(
  body: string,
  mentions: ReadonlyMap<string, MentionTarget>,
): RenderedText {
  const normalized = normalizeApBody(body);
  const spans: TextSpan[] = [];
  let text = '';
  let cursor = 0;
  for (const entity of scanTextEntities(normalized, {
    kinds: ENTITY_KINDS,
    urlTerminator: 'whitespace',
    bareWww: false,
  })) {
    text += normalized.slice(cursor, entity.start);
    cursor = entity.end;
    const start = text.length;
    if (entity.kind === 'url') {
      const { url, trailing } = trimUrlTrailingPunctuation(entity.value);
      text += url;
      if (url) spans.push({ kind: 'link', uri: url, start, end: text.length });
      text += trailing;
    } else if (entity.kind === 'mentionPlaceholder') {
      const target = mentions.get(entity.value);
      if (!target) continue;
      text += `@${target.label}`;
      if (target.did) spans.push({ kind: 'mention', did: target.did, start, end: text.length });
    } else if (entity.kind === 'hashtag') {
      text += entity.raw;
      const tag = entity.value;
      if (graphemeLength(tag) <= MAX_TAG_GRAPHEMES && Buffer.byteLength(tag) <= MAX_TAG_BYTES) {
        spans.push({ kind: 'tag', tag, start, end: text.length });
      }
    }
  }
  text += normalized.slice(cursor);
  return { text, spans };
}

/** The link back to the post, as the record shows it: its address without the scheme. */
export interface LinkBack {
  url: string;
}

function displayOf(url: string): string {
  return url.replace(/^https?:\/\//, '');
}

/**
 * Cut `text` to at most `max` graphemes at a word boundary (the last whitespace
 * in the second half of the window), or hard when the window has none.
 */
function cutAtWord(text: string, max: number): string {
  const hard = text.slice(0, graphemeBoundary(text, max));
  const lastSpace = Math.max(hard.lastIndexOf(' '), hard.lastIndexOf('\n'));
  const cut = lastSpace >= hard.length / 2 ? hard.slice(0, lastSpace) : hard;
  return cut.trimEnd();
}

/**
 * The record's text and facets: the rendered body as it is when it fits and no
 * link back is wanted; otherwise cut at a word boundary, ended with `…`, and the
 * link back (when given) on its own line, all within {@link MAX_POST_GRAPHEMES}.
 * A span the cut reaches into is dropped with the text.
 */
export function fitPostText(
  rendered: RenderedText,
  linkBack?: LinkBack,
): { text: string; facets: Facet[]; cut: boolean } {
  const suffix = linkBack ? `\n\n${displayOf(linkBack.url)}` : '';
  const room = MAX_POST_GRAPHEMES - graphemeLength(suffix);
  let body = rendered.text;
  let cut = false;
  if (graphemeLength(body) > room) {
    body = `${cutAtWord(body, room - 1)}…`;
    cut = true;
  }
  const spans = rendered.spans.filter((span) => span.end <= (cut ? body.length - 1 : body.length));
  if (linkBack) {
    const start = body.length + 2;
    body += suffix;
    spans.push({ kind: 'link', uri: linkBack.url, start, end: body.length });
  }
  return { text: body, facets: toFacets(body, spans), cut };
}

/** Spans as lexicon facets, their UTF-16 indexes turned into UTF-8 byte offsets. */
export function toFacets(text: string, spans: readonly TextSpan[]): Facet[] {
  return spans.map((span) => {
    const byteStart = Buffer.byteLength(text.slice(0, span.start));
    const byteEnd = byteStart + Buffer.byteLength(text.slice(span.start, span.end));
    const index = { byteStart, byteEnd };
    if (span.kind === 'mention') {
      return { index, features: [{ $type: 'app.bsky.richtext.facet#mention', did: span.did }] };
    }
    if (span.kind === 'link') {
      return { index, features: [{ $type: 'app.bsky.richtext.facet#link', uri: span.uri }] };
    }
    return { index, features: [{ $type: 'app.bsky.richtext.facet#tag', tag: span.tag }] };
  });
}
