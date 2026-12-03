import { upstreamPostKey } from '../shared/upstreamPostKey';
import {
  MAX_AUTHOR_VARIANTS,
  canonicalizeLanguageTag,
  type MediaItem,
  type PostContentVariant,
} from '@mention/shared-types';
import { normalizeInlineText, normalizeMultilineText } from '@oxy.so/core';
import { apIri, apList, apMediaTypeBase } from '@oxy.so/federation';
import { qualifyBareHandles } from '@mention/shared-types/textEntities';
import { htmlToInlineLabel, htmlToPlainText } from '../../utils/federation/htmlToPlainText';
import { normalizePostHashtags } from '../../utils/textProcessing';
import type { PostRecordFederation } from '../../db/posts/postRecord';
import type { FederatedPollInput } from '../../db/polls/pollRepository';
import { extractApPoll } from './apPoll';
import { FEDERATION_MAX_CONTENT_LENGTH } from './constants';
import { materializeFederatedMedia, type ExtractedMediaAttachment } from '../shared/federatedMedia';
import type { UnrequestedMediaImport } from '../shared/originMedia';
import { isAbsoluteHttpUrl } from '../shared/url';
import { isMediaLinkAttachment, type ApAttachment } from './apMedia';
import { asRecord, extractApHashtags, extractApMedia, extractDeclaredQuote } from './helpers';
import { extractApLinkPreviews } from './apLinkPreview';
import type { RemoteLinkPreview } from '../shared/linkPreviews';
import { declaredApLanguage, extractApLanguage, getApContentMap } from './apLanguage';
import { primaryApType } from './apSchemas';
import { expandVariantTcoLinks } from './tcoLinks';
import { completeBridgedBody } from './xFullText';
import { rewriteMirrorUrls } from '../../utils/federation/mirrorTransports';
import { metrics } from '../../utils/metrics';

/**
 * Shared body-extraction + empty-note guard for federated ActivityPub Notes.
 *
 * Historically the three federated ingest sites — inbox `Create`, outbox
 * backfill, and boost/ancestor `ensureFederatedNote` — each built the post body
 * inline from `object.content` ONLY. Three problems fell out of that:
 *  1. A Mastodon status can carry its visible text in a `contentMap` localized
 *     variant with an EMPTY top-level `content` — those posts stored blank.
 *  2. Only the outbox path ran {@link normalizePostHashtags}, so an all-hashtag
 *     post stored differently depending on which path ingested it (asymmetry).
 *  3. Nothing rejected a genuinely empty Note (no text, no surviving media, no
 *     content-warning), so media-only posts whose only attachment was dropped as
 *     permanently unavailable were stored as empty `type:'text'` posts that
 *     render blank.
 *
 * This module centralizes the extraction so all three paths share one code path:
 * the `contentMap` fallback, the hashtag normalization, media materialization,
 * and the single empty-note guard.
 *
 * It also owns the MULTILINGUAL extraction: a `contentMap` is not a fallback
 * source for one body, it is one body PER LANGUAGE. Every entry is persisted as
 * an author variant ({@link BuiltFederatedNoteContent.variants}) with the primary
 * one first, so a bilingual remote status keeps both bodies instead of having all
 * but one silently discarded.
 */

/** Extraction inputs shared by every federated ingest site. */
export interface BuildFederatedNoteContentContext {
  activityId?: string;
  actorUri?: string;
  /**
   * The network the author's identity belongs to — `x.com` for a bridged actor,
   * its own instance host for an ordinary one. Supplied so the bare `@handle`s
   * the author wrote can be QUALIFIED on ingest, exactly as an actor's bio is.
   *
   * Absent leaves the body untouched, which is what every non-ActivityPub caller
   * and every dry run wants.
   */
  identityDomain?: string;
  /**
   * Disable media persistence/queueing for an administrative dry run. Normal
   * ingest defaults to true; false keeps extracted remote URLs unchanged.
   */
  materializeMedia?: boolean;
  /** Set when nobody asked for this note: its media may stay at the origin (`../shared/originMedia`). */
  unrequested?: UnrequestedMediaImport;
  /** Bounded observability label for the caller using the shared builder. */
  ingestPath?: 'inbox' | 'outbox' | 'dependency' | 'update' | 'backfill';
}

/** A federated Note that resolved to storable content. */
export interface BuiltFederatedNoteContent {
  skip?: false;
  /**
   * The PRIMARY body, plain-text and hashtag-normalized. Possibly empty (a
   * media-only or CW-only note).
   *
   * This is an EXTRACTION result, not a storage field — there is no stored
   * `content.text` any more. It exists because the empty-note guard and the
   * Stage-A classifier both need the primary body, and both run before the post
   * is written. What gets STORED is {@link BuiltFederatedNoteContent.variants}.
   */
  text: string;
  /** Materialized media (remote media dropped/rewritten by the cache layer). */
  media: MediaItem[];
  /** Attachment descriptors aligned with {@link BuiltFederatedNoteContent.media}. */
  attachments: ExtractedMediaAttachment[];
  /** Normalized hashtags (inline + AP `tag` array). */
  hashtags: string[];
  /** Content-warning summary (AP `summary`), when present and non-empty. */
  summary: string | undefined;
  /** The headline of a `Page`/`Article` ({@link extractApTitle}). */
  title: string | undefined;
  /** The link a `Page`/`Article` is about ({@link extractApSubjectLink}). */
  linkUrl: string | undefined;
  /**
   * FEP-8967 link cards the Note carried (`apLinkPreview.ts`). Stored beside
   * the post by the ingest paths, never inside its content.
   */
  linkPreviews: RemoteLinkPreview[];
  /** AP `sensitive` flag, normalized to a strict boolean. */
  sensitive: boolean;
  /**
   * Every AUTHOR-written localized body the origin published — the post's ONLY
   * body storage. `variants[0]` is the primary.
   *
   * Empty ONLY when the note has no body at all (media-only / CW-only): a body
   * with no resolvable language still gets a variant, just an UNTAGGED one. A
   * great many federated Notes declare no `language` and no `contentMap`, and
   * inventing a tag for them from a detector's guess would federate a lie.
   */
  variants: PostContentVariant[];
  /**
   * The poll a `Question` carries ({@link extractApPoll}), its question being
   * the primary body. Stored by every ingest path through `syncFederatedPoll`
   * once the post exists.
   */
  poll: FederatedPollInput | null;
  /** Internal decision input; never persisted or exposed in a post DTO. */
  customEmojiRemoved: boolean;
}

/** A federated Note that carries nothing storable and must be skipped. */
export interface SkippedFederatedNoteContent {
  skip: true;
  reason: string;
}

/**
 * Any `<a …>…</a>` anchor, capturing its attribute string and inner HTML
 * separately. Anchors do not nest in AP content HTML, so the non-greedy `.*?`
 * (dotall) inner match is safe.
 */
const AP_ANCHOR_REGEX = /<a\b([^>]*)>(.*?)<\/a>/gis;

/**
 * Remote emoji are useful only when the receiving client renders the image
 * declared by the ActivityPub `Emoji` tag. Mention deliberately does not do
 * that, so keeping the shortcode exposes protocol scaffolding as post text.
 * These ceilings keep a hostile `tag` array from turning normalization into an
 * unbounded names × body pass.
 */
const MAX_CUSTOM_EMOJI_TAGS = 100;
const MAX_CUSTOM_EMOJI_NAME_LENGTH = 128;
const CUSTOM_EMOJI_NAME = /^:[^\s:<>]{1,126}:$/u;
const ORPHANED_REMOTE_EMOJI_FORMATTING = /[\u200B\uFEFF]/gu;
const FEDERATION_IMPORT_CONTENT_METRIC = 'federation_import_content_total';

type FederationContentDecision =
  | 'unchanged'
  | 'custom-emoji-removed'
  | 'empty-after-custom-emoji-removal';

function recordContentDecision(
  path: BuildFederatedNoteContentContext['ingestPath'],
  decision: FederationContentDecision,
): void {
  if (!path) return;
  metrics.incrementCounter(FEDERATION_IMPORT_CONTENT_METRIC, 1, { path, decision });
}

/** Exact custom-emoji names the origin declared on this ActivityPub object. */
export function extractDeclaredCustomEmojiNames(object: Record<string, unknown>): string[] {
  const names = new Set<string>();
  for (const entry of apList(object.tag).slice(0, MAX_CUSTOM_EMOJI_TAGS)) {
    if (typeof entry !== 'object') continue;
    const tag = entry as Record<string, unknown>;
    if (primaryApType(tag.type) !== 'Emoji') continue;
    const name = tag.name;
    if (
      typeof name !== 'string' ||
      name.length > MAX_CUSTOM_EMOJI_NAME_LENGTH ||
      !CUSTOM_EMOJI_NAME.test(name)
    )
      continue;
    names.add(name);
  }
  // Longest first makes overlapping, origin-declared names deterministic.
  return [...names].sort((a, b) => b.length - a.length || a.localeCompare(b));
}

/**
 * Whether a note holds anything besides its body: an attachment of any kind, a
 * poll, a quote, a headline, a content warning or a custom emoji (removed from
 * the stored body, but part of what the author wrote).
 */
export function carriesMoreThanBody(object: Record<string, unknown>, authorUri: string): boolean {
  return (
    apList(object.attachment).length > 0 ||
    extractApPoll(object) !== null ||
    extractDeclaredQuote(object, authorUri) !== undefined ||
    extractDeclaredCustomEmojiNames(object).length > 0 ||
    extractApTitle(object) !== undefined ||
    extractApSummary(object) !== undefined
  );
}

/**
 * Remove only exact tokens backed by an AP `Emoji` declaration. An undeclared
 * `:word:` is author text and is never guessed to be an emoji.
 */
export function removeDeclaredCustomEmoji(text: string, names: readonly string[]): string {
  let cleaned = text;
  let removed = false;
  for (const name of names) {
    if (!cleaned.includes(name)) continue;
    cleaned = cleaned.split(name).join(' ');
    removed = true;
  }
  if (!removed) return text;
  return normalizeMultilineText(cleaned.replace(ORPHANED_REMOTE_EMOJI_FORMATTING, ' '));
}

/**
 * Marks an anchor as a HASHTAG link: Mastodon emits `class="mention hashtag"`
 * with `rel="tag"`; Bridgy Fed emits `class="hashtag"` with `rel="tag"`. Either
 * attribute signals a hashtag anchor.
 */
const HASHTAG_ANCHOR_ATTR_REGEX = /\bclass="[^"]*\bhashtag\b[^"]*"|\brel="[^"]*\btag\b[^"]*"/i;

/**
 * Rewrite hashtag anchors to their visible `#name` text BEFORE the generic
 * {@link htmlToPlainText} runs.
 *
 * Mastodon wraps the tag text in an inner `<span>`
 * (`<a … class="mention hashtag" rel="tag">#<span>tag</span></a>`), so
 * `htmlToPlainText`'s link-to-URL rule (which only matches anchors with a
 * text-only child) already leaves it as `#tag`. Bridgy Fed uses a PLAIN-TEXT
 * child with a `bsky.app/search` href
 * (`<a class="hashtag" rel="tag" href="https://bsky.app/search?q=%23Tag">#Tag</a>`),
 * which that same rule turns into the raw search URL — wrecking the body. This
 * collapses both shapes to the anchor's visible text (tags stripped), so the
 * `#tag` survives regardless of origin. Non-hashtag anchors (mentions, plain
 * links) are left untouched for the downstream converter. Pure.
 */
export function rewriteHashtagAnchors(html: string): string {
  if (!html || !html.includes('<a')) return html;
  return html.replace(AP_ANCHOR_REGEX, (match, attrs: string, inner: string) => {
    if (!HASHTAG_ANCHOR_ATTR_REGEX.test(attrs)) return match;
    const text = inner.replace(/<[^>]+>/g, '').trim();
    return text.length > 0 ? text : match;
  });
}

/**
 * Return a shallow copy of an AP object whose HTML bodies (`content` and every
 * `contentMap` variant) have had their hashtag anchors rewritten to the visible
 * `#name` text. Mirrors {@link applyMentionPlaceholders}: the original object is
 * never mutated, both the primary body and its `contentMap` counterpart are
 * rewritten with the SAME rule so they stay consistent for the language
 * extractor, and the object is returned unchanged (zero cost) when no anchors are
 * present.
 */
function rewriteHashtagAnchorsInObject(object: Record<string, unknown>): Record<string, unknown> {
  const content = object.content;
  const contentMap = getApContentMap(object);
  const contentHasAnchor = typeof content === 'string' && content.includes('<a');
  const mapHasAnchor =
    contentMap !== undefined &&
    Object.values(contentMap).some((value) => typeof value === 'string' && value.includes('<a'));
  if (!contentHasAnchor && !mapHasAnchor) return object;

  const rewritten: Record<string, unknown> = { ...object };
  if (typeof content === 'string') rewritten.content = rewriteHashtagAnchors(content);
  if (contentMap) {
    const rewrittenMap: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(contentMap)) {
      rewrittenMap[key] = typeof value === 'string' ? rewriteHashtagAnchors(value) : value;
    }
    rewritten.contentMap = rewrittenMap;
  }
  return rewritten;
}

/**
 * Extract the HTML content body from an AP object, falling back to a
 * `contentMap` localized variant when the top-level `content` is empty.
 *
 * Fallback order:
 *  1. `object.content` when it is a non-empty string.
 *  2. The `contentMap` variant matching the object's declared primary language
 *     ({@link extractApLanguage}), matched on the ISO 639-1 primary subtag.
 *  3. The first non-empty `contentMap` variant (single/first key) otherwise.
 *
 * Pure / no I/O. Returns `''` when no usable content body is present.
 */
export function extractApContentHtml(object: Record<string, unknown> | null | undefined): string {
  if (!object || typeof object !== 'object') return '';

  const content = object.content;
  if (typeof content === 'string' && content.trim().length > 0) return content;

  const contentMap = getApContentMap(object);
  if (!contentMap) return '';

  // Prefer the variant for the declared primary language when we can resolve one.
  const preferred = extractApLanguage(object);
  if (preferred) {
    for (const [key, value] of Object.entries(contentMap)) {
      if (typeof value !== 'string' || value.trim().length === 0) continue;
      const primary = key.trim().toLowerCase().split('-')[0];
      if (primary === preferred) return value;
    }
  }

  // Otherwise take the first non-empty localized variant.
  for (const value of Object.values(contentMap)) {
    if (typeof value === 'string' && value.trim().length > 0) return value;
  }

  return '';
}

/**
 * The canonical BCP-47 tag of the body {@link extractApContentHtml} selected, or
 * `undefined` when the origin declared no language at all.
 *
 * Resolution mirrors the body selection so the tag and the text can never
 * disagree:
 *  1. the object's declared top-level `language`;
 *  2. the `contentMap` key whose value IS the selected body;
 *  3. the single `contentMap` key, when there is exactly one.
 *
 * A tag that is not structurally valid BCP-47 is REJECTED (never stored): an
 * invalid tag is worse than no tag — it would ride out to the fediverse on the
 * next boost and get the status rejected wholesale.
 */
function resolveApPrimaryTag(
  object: Record<string, unknown>,
  primaryHtml: string,
): string | undefined {
  const declared = canonicalizeLanguageTag(declaredApLanguage(object));
  if (declared !== null) return declared;

  const contentMap = getApContentMap(object);
  if (!contentMap) return undefined;

  for (const [key, value] of Object.entries(contentMap)) {
    if (value !== primaryHtml) continue;
    const tag = canonicalizeLanguageTag(key);
    if (tag !== null) return tag;
  }

  const keys = Object.keys(contentMap);
  if (keys.length === 1) return canonicalizeLanguageTag(keys[0]) ?? undefined;

  return undefined;
}

/**
 * Turn one remote HTML body into the plain text we store: HTML stripped, spammy
 * hashtag blocks removed, whitespace normalized — the SAME treatment the primary
 * body gets, so a localized variant is never stored as raw markup.
 * `normalizePostHashtags` never empties a body that carried visible text, so an
 * all-hashtag post keeps its hashtags.
 */
function normalizeRemoteBody(html: string, customEmojiNames: readonly string[]): string {
  const rawText = removeDeclaredCustomEmoji(
    htmlToPlainText(html, { preserveMentionLinks: true }),
    customEmojiNames,
  );
  return normalizeMultilineText(normalizePostHashtags(rawText).content);
}

/**
 * Every AUTHOR-written localized body the origin published — the post's ONLY
 * body storage. `variants[0]` is the primary.
 *
 * A bilingual Mastodon status carries one body per language in `contentMap`; the
 * old extraction collapsed that map to a single string and threw the rest away
 * (the language CODES survived through `extractApLanguages` — only the text was
 * lost). Each entry becomes a `source:'author'` variant, so the reader sees the
 * body the author actually wrote in their own language rather than a machine
 * translation of the other one.
 *
 * The primary is seeded first from the ALREADY-NORMALIZED primary body, then the
 * remaining map entries follow in the order the origin declared them. Capped at
 * {@link MAX_AUTHOR_VARIANTS} — the same ceiling the composer, the classifier and
 * the lexicon use — so a hostile origin cannot grow a post without bound.
 *
 * The primary variant is UNTAGGED when the origin declared no language. That is
 * the common case, not an edge: most non-Mastodon AP servers send neither
 * `language` nor `contentMap`. The body must still be stored (it is the post),
 * and the honest way to store it is without a tag — minting one from a
 * detector's best guess would stamp a wrong language on the post and then
 * federate that lie onward in `contentMap`/`language`.
 *
 * An empty body yields NO variant at all: a media-only or CW-only note has no
 * rendition, the same way a boost has none. An empty NON-primary body is dropped
 * for the same reason.
 */
function buildApAuthorVariants(
  object: Record<string, unknown>,
  primaryTag: string | undefined,
  primaryText: string,
  customEmojiNames: readonly string[],
): PostContentVariant[] {
  const variants: PostContentVariant[] = [];
  if (primaryText.length > 0) {
    const primary: PostContentVariant = { source: 'author', text: rewriteMirrorUrls(primaryText) };
    if (primaryTag) primary.tag = primaryTag;
    variants.push(primary);
  }

  const contentMap = getApContentMap(object);
  if (contentMap) {
    for (const [key, value] of Object.entries(contentMap)) {
      if (variants.length >= MAX_AUTHOR_VARIANTS) break;
      if (typeof value !== 'string') continue;
      const tag = canonicalizeLanguageTag(key);
      if (tag === null || variants.some((variant) => variant.tag === tag)) continue;
      const text = rewriteMirrorUrls(normalizeRemoteBody(value, customEmojiNames));
      if (text.length === 0) continue;
      variants.push({ tag, source: 'author', text });
    }
  }

  return variants;
}

/**
 * Extract the AP `summary` — the content warning we store as
 * `federation.spoilerText` — as normalized plain text.
 *
 * Two things the raw field cannot be trusted for:
 *  1. It is HTML on some servers (the AP spec types it as a natural-language
 *     HTML string, and Mastodon's own CW is plain text only by convention), so
 *     the tags must be stripped exactly like the body's — otherwise raw markup
 *     reaches the CW label in the UI.
 *  2. It arrives with the remote markup's whitespace. A CW label is ONE LINE: an
 *     embedded newline would be rendered verbatim by the client
 *     (`white-space: pre-wrap`) and break the label's layout.
 *
 * Both are {@link htmlToInlineLabel}, which is deliberately NOT inlined here: the
 * one-shot backfill re-normalizes the labels the OLD ingest stored raw, and it has
 * to reproduce this function exactly. Sharing the rule is what makes that true by
 * construction rather than by review.
 *
 * Returns `undefined` for a missing / non-string / whitespace-only summary,
 * which is what the empty-note guard and the `Update` unset path both key on.
 */
export function extractApSummary(
  object: Record<string, unknown> | null | undefined,
): string | undefined {
  return htmlToInlineLabel(object?.summary);
}

/**
 * The AS2 types whose `name` is a HEADLINE — a Lemmy/PieFed/Mbin post (`Page`)
 * and a blog article (`Article`). A `Note`'s `name` is not one: Mastodon puts a
 * poll vote's chosen option there.
 */
const HEADLINE_OBJECT_TYPES: ReadonlySet<string> = new Set(['Page', 'Article']);

/** Lemmy caps a title at 200 characters; this only bounds a hostile origin. */
const MAX_FEDERATED_TITLE_LENGTH = 300;

/** The longest subject link stored, the same bound the FEP-8967 cards use. */
const MAX_FEDERATED_LINK_LENGTH = 2048;

function hasHeadline(object: Record<string, unknown>): boolean {
  return HEADLINE_OBJECT_TYPES.has(primaryApType(object.type) ?? '');
}

/**
 * The headline of a `Page`/`Article`, from its AS2 `name`, as one plain-text
 * line. Stored apart from the body (`content.title`), never folded into it.
 */
export function extractApTitle(
  object: Record<string, unknown>,
  customEmojiNames: readonly string[] = extractDeclaredCustomEmojiNames(object),
): string | undefined {
  if (!hasHeadline(object)) return undefined;
  const label = htmlToInlineLabel(object.name);
  if (label === undefined) return undefined;
  const title = normalizeInlineText(removeDeclaredCustomEmoji(label, customEmojiNames));
  if (title.length === 0) return undefined;
  return title.length > MAX_FEDERATED_TITLE_LENGTH
    ? `${title.slice(0, MAX_FEDERATED_TITLE_LENGTH - 1)}…`
    : title;
}

/**
 * The link a `Page`/`Article` is ABOUT: a Lemmy link post attaches it as
 * `{ type: 'Link', href }`, apart from the body. A `Link` to an image or video is
 * media instead ({@link isMediaLinkAttachment}), and a `Note`'s `Link`
 * attachments are FEP-8967 cards for links already in its body.
 */
export function extractApSubjectLink(object: Record<string, unknown>): string | undefined {
  if (!hasHeadline(object)) return undefined;
  for (const entry of apList(object.attachment)) {
    if (typeof entry !== 'object') continue;
    const attachment = entry as ApAttachment;
    if (primaryApType(attachment.type) !== 'Link' || isMediaLinkAttachment(attachment)) continue;
    const href = typeof attachment.href === 'string' ? attachment.href.trim() : '';
    if (href.length > 0 && href.length <= MAX_FEDERATED_LINK_LENGTH && isAbsoluteHttpUrl(href)) {
      return href;
    }
  }
  return undefined;
}

/**
 * Whether any text the importer reads off this object is longer than
 * `FEDERATION_MAX_CONTENT_LENGTH`: the body in `content` or any `contentMap`
 * language, the content warning, a headline, or a link card's title or
 * description. An oversized object is refused whole, before any of those is
 * read, which bounds what one document can cost. Every ingest road and the
 * discovery screen ask this one question.
 */
export function isOversizedApNote(object: Record<string, unknown>): boolean {
  const texts: unknown[] = [
    object.content,
    object.summary,
    hasHeadline(object) ? object.name : undefined,
    ...Object.values(getApContentMap(object) ?? {}),
  ];
  for (const attachment of apList(object.attachment)) {
    const preview = asRecord(asRecord(attachment)?.preview);
    texts.push(preview?.name, preview?.summary);
  }
  return texts.some(
    (text) => typeof text === 'string' && text.length > FEDERATION_MAX_CONTENT_LENGTH,
  );
}

/**
 * Whether built content has anything a reader would see — the ONE answer to it
 * for the create guard, the edit path and the inbox `Update`.
 */
export function hasStorableContent(
  built: Pick<
    BuiltFederatedNoteContent,
    'variants' | 'media' | 'attachments' | 'summary' | 'title'
  >,
): boolean {
  return (
    built.variants.some((variant) => variant.text.trim().length > 0) ||
    built.media.length > 0 ||
    built.attachments.length > 0 ||
    built.summary !== undefined ||
    built.title !== undefined
  );
}

/**
 * Assemble the storable fields of a federated Note from its AP object WITHOUT
 * the empty-note guard: `contentMap`-aware body extraction, hashtag
 * normalization, media materialization, the all-hashtag "don't blank" restore,
 * and `summary`/`sensitive` passthrough.
 *
 * This is the single source of truth for how a federated Note maps to Mention
 * post fields. Both the create path ({@link buildFederatedNoteContent}, which
 * layers the empty-note guard on top) and the edit path
 * ({@link buildFederatedNoteContentForEdit}, which applies the fields as-is)
 * call it, so a `contentMap`-only / CW / all-hashtag note is extracted
 * identically whether it arrives as a Create or an Update.
 */
/**
 * The primary body as plain text, completed when it is a bridged X note tweet the
 * bridge cut. The one derivation for ingest and for the mention repair, so a
 * repair can never save the cut prefix over a completed body.
 */
async function extractPrimaryBody(
  noteId: unknown,
  primaryHtml: string,
  customEmojiNames: readonly string[],
): Promise<string> {
  return completeBridgedBody(
    noteId,
    removeDeclaredCustomEmoji(
      htmlToPlainText(primaryHtml, { preserveMentionLinks: true }),
      customEmojiNames,
    ),
  );
}

async function assembleFederatedNoteContent(
  object: Record<string, unknown>,
  ownerOxyUserId: string | null | undefined,
  ctx: BuildFederatedNoteContentContext,
): Promise<BuiltFederatedNoteContent> {
  // Rewrite hashtag anchors to their visible `#name` text before ANY body
  // extraction, so a Bridgy Fed hashtag anchor is not turned into its raw
  // `bsky.app/search?q=%23Tag` href by the generic HTML→text converter. Applies
  // to `content` and every `contentMap` variant; every reader below (primary
  // body, author variants, primary-tag resolution) sees the rewritten bodies.
  const source = rewriteHashtagAnchorsInObject(object);
  const customEmojiNames = extractDeclaredCustomEmojiNames(source);
  const customEmojiRemoved = customEmojiNames.some((name) => {
    if (typeof source.content === 'string' && source.content.includes(name)) return true;
    if (typeof source.summary === 'string' && source.summary.includes(name)) return true;
    const contentMap = getApContentMap(source);
    return contentMap
      ? Object.values(contentMap).some((value) => typeof value === 'string' && value.includes(name))
      : false;
  });

  const primaryHtml = extractApContentHtml(source);
  const rawText = await extractPrimaryBody(object.id, primaryHtml, customEmojiNames);

  // Run the centralized hashtag normalizer on every path so an all-hashtag post
  // is stored identically regardless of how it was ingested. `extractApHashtags`
  // supplies the AP `tag` array so non-inline federated tags survive.
  const { content: normalizedText, hashtags } = normalizePostHashtags(
    rawText,
    extractApHashtags(object),
  );

  const extracted = extractApMedia(object);
  const { media, attachments } =
    ctx.materializeMedia === false
      ? extracted
      : await materializeFederatedMedia(extracted.media, extracted.attachments, ownerOxyUserId, {
          activityId: ctx.activityId,
          actorUri: ctx.actorUri,
          unrequested: ctx.unrequested,
        });

  const rawSummary = extractApSummary(object);
  const cleanedSummary =
    rawSummary === undefined
      ? undefined
      : normalizeInlineText(removeDeclaredCustomEmoji(rawSummary, customEmojiNames));
  const summary = cleanedSummary && cleanedSummary.length > 0 ? cleanedSummary : undefined;
  const sensitive = object.sensitive === true;

  // `normalizePostHashtags` never empties a body that carried visible text (an
  // all-hashtag post keeps its hashtags). It removes a block but NOT the line
  // breaks around it,
  // so a body that opened with one is left starting with blank lines — which the
  // client renders verbatim. Re-normalizing the result closes that gap; the
  // helper is idempotent, so it is a no-op for a body the removal did not touch.
  const text = normalizeMultilineText(normalizedText);

  // The localized bodies — the post's only body storage. `text` is handed in as
  // the primary rendition, so the body the guard/classifier see and the body
  // stored in `variants[0]` are the same string by construction. Both read from
  // `source` so `contentMap` values match the rewritten `primaryHtml`.
  const primaryTag = resolveApPrimaryTag(source, primaryHtml);
  // A HANDLE THE AUTHOR TYPED MEANS THE ACCOUNT ON THEIR OWN NETWORK.
  //
  // `@Julio_Rodr_` written on X and copied here reads as a LOCAL name, so it
  // renders as prose and, if anything links it, points at whoever holds that
  // name on this server. Qualified on ingest — the same rule and the same
  // scanner used for an actor's bio — it becomes `@Julio_Rodr_@x.com`:
  // clickable, and resolvable through the bridge lane.
  //
  // Only BARE handles are touched: a mention the Note carried in its `tag` array
  // is already a hydrated placeholder, and the shared scanner classifies it as a
  // different entity — so this cannot double-qualify or disturb one.
  const qualifiedText = ctx.identityDomain ? qualifyBareHandles(text, ctx.identityDomain) : text;
  const variants = await expandVariantTcoLinks(
    buildApAuthorVariants(source, primaryTag, qualifiedText, customEmojiNames),
  );

  const primaryText = variants[0]?.text ?? '';
  const pollChoices = extractApPoll(object);
  return {
    text: primaryText,
    media,
    attachments,
    hashtags,
    summary,
    title: extractApTitle(object, customEmojiNames),
    linkUrl: extractApSubjectLink(object),
    linkPreviews: extractApLinkPreviews(object),
    sensitive,
    variants,
    poll: pollChoices ? { ...pollChoices, question: primaryText } : null,
    customEmojiRemoved,
  };
}

/**
 * Build the storable content of a NEW federated Note (inbox `Create`, outbox
 * backfill, boost/ancestor import), applying the empty-note guard on top of the
 * shared extraction.
 *
 * Returns `{ skip: true }` when the Note carries nothing worth storing — no
 * text, no surviving media/attachments, no content-warning summary and no title
 * ({@link hasStorableContent}) — so the caller drops it instead of persisting a
 * blank post. A content-warning-only post (empty body + non-empty `summary`) is
 * intentionally KEPT: the CW label is meaningful content the frontend renders. So
 * is a title-only `Page`: a Lemmy link post is a title and a link.
 *
 * A `Question`'s poll ({@link BuiltFederatedNoteContent.poll}) is not
 * considered by the guard: it is stored after the post, and a poll note carries
 * its question in `content`, which the text check already covers.
 */
export async function buildFederatedNoteContent(
  object: Record<string, unknown>,
  ownerOxyUserId: string | null | undefined,
  ctx: BuildFederatedNoteContentContext = {},
): Promise<BuiltFederatedNoteContent | SkippedFederatedNoteContent> {
  const built = await assembleFederatedNoteContent(object, ownerOxyUserId, ctx);

  if (!hasStorableContent(built)) {
    const reason = built.customEmojiRemoved
      ? 'empty-after-custom-emoji-removal'
      : 'empty-federated-note';
    if (reason === 'empty-after-custom-emoji-removal') {
      recordContentDecision(ctx.ingestPath, reason);
    }
    return { skip: true, reason };
  }

  recordContentDecision(
    ctx.ingestPath,
    built.customEmojiRemoved ? 'custom-emoji-removed' : 'unchanged',
  );
  return built;
}

/**
 * The provenance every federated Note ingest site must stamp on the post it
 * stores — the counterpart of {@link buildFederatedNoteContent}, which owns the
 * BODY the same three sites store.
 *
 * ## Why this is a function and not an object literal
 *
 * `PostRecordFederation` is entirely optional, so an ingest site that names four
 * of its fields and forgets the fifth type-checks exactly like one that names
 * all five. `ensureFederatedNote` — the boost-original / reply-ancestor / quoted-
 * note importer — shipped without `actorUri` for precisely that reason: the
 * value was in scope one line above (it is handed to
 * {@link buildFederatedNoteContent}), and nothing anywhere objected.
 *
 * A missing `actorUri` does not degrade gracefully. It is the AUTHORIZATION key
 * for an inbound `Delete`/`Update` (both scope their query by it, so a remote
 * deletion silently matches no row), the delivery address for an outbound
 * `Like`/reply/`Announce` about the post (`resolveFederationTarget` reads it, and
 * every caller returns early without an inbox), and the discriminator every
 * "is this post federated?" query uses (`isNotNull(posts.federationActorUri)`) —
 * including the blocked-domain purge and the `instance` feed source, which
 * therefore count the post as LOCAL.
 *
 * Making both identity fields REQUIRED arguments is what stops the next site
 * repeating it: there is no shape of this call that omits one.
 *
 * `noteUrl` is raw remote JSON (hence `unknown`) and falls back to the activity
 * id, which is what all three sites did inline.
 */
export function buildFederatedNoteProvenance(input: {
  importReason?: PostRecordFederation['importReason'];
  /** The Note's own AP id — the post's globally unique federated identity. */
  activityId: string;
  /** The verified AP actor URI that authored the Note. */
  actorUri: string;
  /** The parent's AP URI, for a reply. */
  inReplyTo?: string;
  /** The Note's `url` as it arrived, unvalidated. */
  noteUrl?: unknown;
  /** The remote instance's own sensitivity flag. */
  sensitive?: boolean;
  /** The remote content warning (the Note's `summary`). */
  spoilerText?: string;
}): PostRecordFederation {
  return {
    activityId: input.activityId,
    actorUri: input.actorUri,
    ...(input.importReason ? { importReason: input.importReason } : {}),
    inReplyTo: input.inReplyTo,
    url: apNoteUrl(input.noteUrl) ?? input.activityId,
    sensitive: input.sensitive,
    spoilerText: input.spoilerText,
    // A Note whose id names its upstream post (a bird.makeup tweet id, a
    // kilogram shortcode, a Bridgy at-URI) carries that key, so the same post
    // stored from another transport collides on `post_source_keys_source_key_key`.
    ...withUpstreamPostKey(input.activityId),
  };
}

/**
 * The page a Note's `url` names for people: the string itself, or, for a `Link`
 * or a list of them (PeerTube, Pleroma), the `text/html` entry's `href`, else the
 * first entry that names one. Undefined when it names none.
 */
export function apNoteUrl(value: unknown): string | undefined {
  if (typeof value === 'string') return value || undefined;
  let first: string | undefined;
  for (const entry of apList(value)) {
    const href = apIri(entry);
    if (!href || !isAbsoluteHttpUrl(href)) continue;
    if (apMediaTypeBase(asRecord(entry)?.mediaType) === 'text/html') return href;
    first ??= href;
  }
  return first;
}

/** `{ sourcePostKey }` for a Note that names its upstream post, else no key at all. */
function withUpstreamPostKey(activityId: string): Pick<PostRecordFederation, 'sourcePostKey'> {
  const sourcePostKey = upstreamPostKey(activityId);
  return sourcePostKey ? { sourcePostKey } : {};
}

/**
 * Build the storable content of an EDITED federated Note (inbox `Update`) from
 * the same shared extraction, but WITHOUT the empty-note guard: an edit always
 * applies its consistently-extracted fields. Unlike a Create — where an empty
 * Note is dropped rather than stored blank — an Update that legitimately clears
 * the body must be applied to the existing post, never skipped or deleted. The
 * caller writes the returned fields onto the post it already found.
 */
export async function buildFederatedNoteContentForEdit(
  object: Record<string, unknown>,
  ownerOxyUserId: string | null | undefined,
  ctx: BuildFederatedNoteContentContext = {},
): Promise<BuiltFederatedNoteContent> {
  const built = await assembleFederatedNoteContent(object, ownerOxyUserId, ctx);
  const hasContent = hasStorableContent(built);
  recordContentDecision(
    ctx.ingestPath,
    !hasContent && built.customEmojiRemoved
      ? 'empty-after-custom-emoji-removal'
      : built.customEmojiRemoved
        ? 'custom-emoji-removed'
        : 'unchanged',
  );
  return built;
}

/**
 * Re-derive ONLY the localized author variants of a federated Note — the exact
 * same text pipeline {@link assembleFederatedNoteContent} runs (hashtag-anchor
 * rewrite, `contentMap` fallback, hashtag normalization, per-language variant
 * assembly) but with **no media I/O**.
 *
 * This is the outbox @mention SELF-HEAL seam: a post imported before the outbox
 * path resolved mentions kept its `@name` anchors as bare text, and the dedup pass
 * never re-inserts it. The caller has the original Note in hand (already fetched by
 * the outbox sync), applies the mention placeholders to it, then re-derives the
 * body here to `$set content.variants` — WITHOUT re-materializing media (which
 * would issue an extra remote fetch). Its only network use is
 * the `t.co` expansion every body gets, so a re-derived body never brings the
 * wrapper back.
 *
 * Returns an EMPTY array for a note with no storable body (media-only / CW-only);
 * the caller must never blank an existing post's body on an empty result.
 */
export async function buildFederatedNoteVariants(
  object: Record<string, unknown>,
): Promise<PostContentVariant[]> {
  const source = rewriteHashtagAnchorsInObject(object);
  const customEmojiNames = extractDeclaredCustomEmojiNames(source);
  const primaryHtml = extractApContentHtml(source);
  const rawText = await extractPrimaryBody(object.id, primaryHtml, customEmojiNames);
  const { content: normalizedText } = normalizePostHashtags(rawText, extractApHashtags(object));
  const text = normalizeMultilineText(normalizedText);
  const primaryTag = resolveApPrimaryTag(source, primaryHtml);
  return expandVariantTcoLinks(buildApAuthorVariants(source, primaryTag, text, customEmojiNames));
}
