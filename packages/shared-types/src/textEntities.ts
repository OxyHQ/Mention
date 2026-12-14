/**
 * THE scanner for every inline entity a post body carries, shared by every site
 * that has to find one.
 *
 * Post text is written by people and read by four subsystems — the frontend
 * linkifier, the outbound-federation HTML linkifier, the link-preview extractor
 * and the content classifiers — and each of them used to carry its own answer to
 * "where do the entities start and end?". They disagreed. `#BundesländerTurnier`
 * was the visible symptom (see `./hashtags`), but the mention placeholder had two
 * definitions that differed on whitespace and the URL run had four that differed
 * on the bare-`www.` form and on the terminator.
 *
 * WHY A SCANNER AND NOT A BAG OF REGEX SOURCES. Sharing only the sources leaves
 * every call site applying them SEQUENTIALLY, and a sequence of replaces is
 * order-sensitive in a way a single alternation is not. The classifiers really
 * did strip URLs before hashtags; reversing those two lines would have pulled the
 * `#anchor` out of `https://example.com/page#anchor` first and then matched the
 * URL against the wreckage. One pass over one pattern removes that class of
 * mistake outright — every entity is matched against the ORIGINAL text and the
 * spans come back non-overlapping — instead of leaving each call site to
 * rediscover the right sequence.
 *
 * BE PRECISE ABOUT WHICH ORDER MATTERS. Two plausible-sounding claims about this
 * file are false, and both have been believed here:
 *
 *  - {@link DEFAULT_ENTITY_KINDS} is a SET, not an order. It is read through a
 *    `Set`, so reordering it changes nothing at all.
 *  - Within the pattern, `url` sitting ahead of `hashtag` is NOT what protects
 *    `https://example.com/page#anchor`. An alternation is tried at each POSITION
 *    in turn, so the URL wins by starting earlier and running greedily to
 *    whitespace, whichever order the two alternatives are in. Moving the `url`
 *    alternative last changes no result and fails no test — measured on this file
 *    and on the two commits before it.
 *
 * Exactly ONE step of the assembly order is load-bearing — the markup forms
 * before the sigil group — and it is documented at the sequence itself, in
 * {@link createTextEntityPattern}, next to the code it constrains.
 *
 * HERMES SAFETY. This module ships into the React Native bundle, so it may not
 * contain a Unicode property escape: Hermes has them compiled out and throws at
 * runtime, and a module-load-time regex literal makes that a crash at boot. The
 * character classes come from `./hashtags`, which is generated as explicit
 * code-point ranges for exactly this reason. Neither this file nor that one may
 * write the property-escape notation even inside a comment — the regression gate
 * is a flat text scan, and a gate that needs a parser to tell code from prose is
 * one that eventually gets an exception carved into it.
 */

import type * as ClarityLinks from '@clarity.surf/sdk/links' with { 'resolution-mode': 'import' };
import { cashtagForSigned, signedCashtagSource } from './cashtags';
import { HASHTAG_BODY_SOURCE, HASHTAG_BOUNDARY_SOURCE } from './hashtags';
import type { PostTextFacet } from './post';
import {
  UNICODE_LETTER_RANGES,
  UNICODE_MARK_RANGES,
  UNICODE_NUMBER_RANGES,
} from './hashtagRanges.generated';

/**
 * Links are Clarity's (`@clarity.surf/sdk/links`), as for every Oxy app: full URLs, `www.` hosts and bare domains
 * (`mention.org`) whose last label is a real TLD, the trailing-punctuation trim and the scheme a bare link opens with.
 * This module keeps what is Mention's (the mention markup, handles, hashtags and cashtags) and composes Clarity's link
 * pattern into its one alternation, so precedence is still decided once.
 *
 * `require`, not `import`: this package emits CommonJS and the SDK's declarations are ESM-only (TS1479); the SDK ships
 * a CommonJS build under the `require` condition of the same subpath (as `./job` reads its vocabularies).
 */
declare const require: (id: string) => unknown;
const clarityLinks = require('@clarity.surf/sdk/links') as typeof ClarityLinks;

/** Split a matched link from the sentence punctuation trailing it (Clarity's `trimUrlTrailingPunctuation`). */
export const trimUrlTrailingPunctuation: typeof ClarityLinks.trimUrlTrailingPunctuation =
  clarityLinks.trimUrlTrailingPunctuation;

/** A link with a scheme, so it can be opened or fetched (Clarity's `toOpenableUrl`): a bare one gets `https://`. */
export const toOpenableUrl: typeof ClarityLinks.toOpenableUrl = clarityLinks.toOpenableUrl;

/** A link as X shows it (Clarity's `displayUrl`): no scheme, no `www.`, cut with `…`. */
export const displayUrl: typeof ClarityLinks.displayUrl = clarityLinks.displayUrl;

/** Every inline entity kind this module knows how to find. */
export type TextEntityKind =
  | 'url'
  | 'mentionPlaceholder'
  | 'mentionDisplay'
  | 'federatedHandle'
  | 'bareHandle'
  | 'hashtag'
  | 'cashtag';

/**
 * One entity located in a body.
 *
 * `raw`/`start`/`end` describe the span to REPLACE (sigil and markup included),
 * while `value` is the payload to act on. Keeping both is what lets a caller
 * rebuild the text around a match without re-deriving where the match began —
 * the arithmetic every one of these call sites used to do by hand, differently.
 */
export interface TextEntity {
  kind: TextEntityKind;
  /** The full matched text, including `#`, `$`, or the surrounding markup. */
  raw: string;
  /** Index of the first character of {@link raw} in the scanned string. */
  start: number;
  /** Index one past the last character of {@link raw}. */
  end: number;
  /**
   * The entity's payload, sigil and markup stripped:
   *
   *  - `url`                the link exactly as written (no scheme normalization,
   *                         no trailing-punctuation trim — see
   *                         {@link trimUrlTrailingPunctuation}): a full URL, a
   *                         `www.` host or a bare domain
   *  - `mentionPlaceholder` the Oxy user id
   *  - `mentionDisplay`     a username, `handle@instance`, or source HTTP(S) URL
   *  - `bareHandle`         the handle without its `@`
   *  - `hashtag`            the tag without its `#`
   *  - `cashtag`            the symbol without its `$` (or its sign, `⊜FAIR`)
   */
  value: string;
  /** The visible label. `mentionDisplay` only; `undefined` for every other kind. */
  label?: string;
}

/** Options for {@link scanTextEntities}. */
export interface ScanTextEntitiesOptions {
  /**
   * Which kinds to look for. Defaults to all of them.
   *
   * This is a filter on the ONE pattern, not a different pattern: a kind that is
   * switched off still cannot be matched by another kind, because precedence is
   * decided before the filter applies. Turning off `url` therefore does not make
   * `https://example.com/#tag` start yielding a `#tag` hashtag.
   */
  kinds?: readonly TextEntityKind[];
  /**
   * Where a URL run stops.
   *
   *  - `'whitespace'` (default) — at whitespace, for plain text.
   *  - `'html'` — at whitespace or `<`, for a body being rendered INTO HTML,
   *    where a following tag would otherwise be swallowed into the href.
   */
  urlTerminator?: 'whitespace' | 'html';
  /**
   * Whether a link written without a scheme counts: `www.example.com` and a bare
   * domain such as `mention.org` (Clarity's `schemeless`). Default `true`.
   *
   * Off for callers that COUNT links as a bot/spam signal or resolve them as
   * citations: those need a thing that is definitely a link, and a bare `www.`
   * run has no scheme to fetch. On for callers that linkify or preview, where
   * the user plainly meant a link and {@link toOpenableUrl} can supply the
   * scheme.
   */
  bareWww?: boolean;
}

/**
 * The default SET of kinds — every kind, because a caller who asks for nothing
 * specific wants everything found.
 *
 * NOT the match order, despite reading like one: this is consumed as a `Set`, so
 * reordering it changes nothing. The alternation order is the
 * `alternatives.push` sequence in {@link createTextEntityPattern}, and the one
 * step of it that is load-bearing is explained there, next to the code it
 * constrains.
 */
const DEFAULT_ENTITY_KINDS: readonly TextEntityKind[] = [
  'mentionDisplay',
  'federatedHandle',
  'mentionPlaceholder',
  'url',
  'bareHandle',
  'hashtag',
  'cashtag',
];

/**
 * The `[@Label](target)` form the backend hydrates a stored mention into
 * (`PostHydrationService`). Inbound federation can also store an unresolved
 * mention with its source HTTP(S) URL as target; the API serves it pointed at the
 * handle that URL names (`pointSourceMentions`), so a reader opens `/@user@host`.
 * The label is the actual display text (including its `@`).
 *
 * Both parts are "anything up to the closing bracket", because a display name is
 * arbitrary user text — it may contain spaces, punctuation, or another `@`.
 */
const MENTION_DISPLAY_SOURCE = '\\[@(?<mdLabel>[^\\]]+)\\]\\((?<mdTarget>[^)]+)\\)';

/**
 * The `[mention:<id>]` placeholder a mention is STORED as.
 *
 * The id may not contain whitespace. This was the stricter of the two
 * definitions that used to exist, and it is the right one: ids are Oxy user ids,
 * the write boundary that reconciles a post's mentions against its allowlist
 * already used it, and under the looser `[^\]]+` a hand-typed
 * `[mention:foo bar]` was consumed here as a placeholder while being incapable
 * of ever matching an authorized id. Rejecting it outright — so it renders as
 * the literal text somebody typed — is what the two ends already agreed on
 * everywhere it mattered.
 */
const MENTION_PLACEHOLDER_SOURCE = '\\[mention:(?<mentionId>[^\\]\\s]+)\\]';

/**
 * A stock ticker: `$AAPL`, `$BRK.B`. Upper-case only and short, because the
 * lower-case and long forms are overwhelmingly prose (`$100`, `$ave`).
 */
const CASHTAG_SOURCE = '\\$(?<cashtag>[A-Z]{1,6}(?:\\.[A-Z]{1,2})?)';

/**
 * A bare `@handle` typed into prose, as opposed to the two markup forms.
 *
 * Letters, numbers, combining marks, `_`, `.` and `-`. Marks are in for the same
 * reason they are in a hashtag: in Devanagari, Arabic, Thai and decomposed
 * Vietnamese a written letter is not one code point, so a class without them
 * ends the handle mid-grapheme and leaves the orphaned marks behind as prose.
 *
 * `@` is deliberately NOT in the class, which together with the shared leading
 * boundary is what keeps this off an email-shaped `someone@instance.tld`: the
 * `@` there is preceded by `e`, a continuation character, so no handle opens.
 * That hazard is real and documented — trending once harvested this instance's
 * own domain out of `@someone@mention.earth` — and it is why a two-part
 * federated handle stays a DIFFERENT entity, owned by `termExtraction`, rather
 * than being folded in here.
 *
 * `-` is last in the class body so it reads as a literal, not a range.
 */
const HANDLE_BODY_SOURCE = `[${UNICODE_LETTER_RANGES}${UNICODE_NUMBER_RANGES}${UNICODE_MARK_RANGES}_.-]+`;

/**
 * The sigil entities (`#tag`, `$TICKER`, `@handle`) share one leading
 * word-boundary guard, so a sigil landing inside a word opens nothing — `a#b`,
 * `US$5` and the `@` of `someone@instance.tld` are not entities.
 *
 * The guard CONSUMES the preceding character rather than using a lookbehind. A
 * lookbehind would be tidier and Hermes is documented to support it, but this
 * regex is built at module load on a phone: if that documentation is wrong the
 * app does not mis-render, it fails to boot. The consuming form is what is
 * already proven on device, and the cost of keeping it — adjusting `start` past
 * the boundary character — is paid once, here, instead of at every call site.
 */
function sigilSource(kinds: ReadonlySet<TextEntityKind>): string {
  const alternatives: string[] = [];
  if (kinds.has('hashtag')) alternatives.push(`#(?<hashtag>${HASHTAG_BODY_SOURCE})`);
  if (kinds.has('cashtag')) {
    alternatives.push(CASHTAG_SOURCE);
    // A symbol written with its own sign in the `$`'s place (`⊜FAIR`, the registry's): the same
    // cashtag, so a post that writes it is stored and served as `$FAIR` is.
    const signed = signedCashtagSource();
    if (signed) alternatives.push(`(?<signedCashtag>${signed})(?![A-Za-z0-9_])`);
  }
  // BEFORE `bareHandle`, and that order is the whole thing: both can match at the
  // same index, and the first alternative written wins. Put the bare form first
  // and `@expo@x.com` yields `@expo` — a handle that names a DIFFERENT account,
  // the local one, which is exactly the misrouting this kind exists to stop.
  if (kinds.has('federatedHandle')) {
    // The dot is required IN THE PATTERN, not checked after the fact. A rejection
    // in `classify` comes too late: the regex has already consumed the span, so
    // `@a@b` — two handles typed back to back, far more common than an account on
    // a dotless host — would match here, be refused, and yield NOTHING at all,
    // where it used to yield two bare handles.
    alternatives.push(
      `@(?<fedLocal>${HANDLE_BODY_SOURCE})@(?<fedDomain>${HANDLE_BODY_SOURCE}\\.${HANDLE_BODY_SOURCE})`,
    );
  }
  if (kinds.has('bareHandle')) alternatives.push(`@(?<handle>${HANDLE_BODY_SOURCE})`);
  if (alternatives.length === 0) return '';
  return `(?<boundary>^|${HASHTAG_BOUNDARY_SOURCE})(?:${alternatives.join('|')})`;
}

/**
 * Compile the one pattern for a given option set.
 *
 * A fresh `RegExp` per scan is deliberate. A shared `/g` instance carries mutable
 * `lastIndex`, so two concurrent scans — or one that returns early — corrupt each
 * other; that is a bug that reproduces only under interleaving and is invisible in
 * a unit test. Compilation is cheap next to the work every caller does with the
 * result, and callers that scan in a hot loop hold their own compiled pattern via
 * {@link createTextEntityPattern}.
 */
export function createTextEntityPattern(options: ScanTextEntitiesOptions = {}): RegExp {
  const { kinds = DEFAULT_ENTITY_KINDS, urlTerminator = 'whitespace', bareWww = true } = options;

  const wanted = new Set(kinds);
  const alternatives: string[] = [];

  // THIS SEQUENCE IS THE ALTERNATION ORDER. One step of it is load-bearing: the
  // MARKUP forms must come before the sigil group.
  //
  // An alternation only decides between alternatives that can begin at the SAME
  // index, which is why most of this order is free — moving `url` last changes
  // no result and fails no test. `[@Ada](ada)` is the exception. `[` is not a
  // word character, so it is a legal leading boundary for a sigil, and the sigil
  // group can therefore match `@Ada` at the very same index 0 where the
  // display-mention markup starts. Whichever is written first wins; if that were
  // the sigil group, every hydrated mention in the product would degrade to a
  // bare handle carrying the display NAME instead of a link to the account.
  //
  // Moving `sigilSource` above these two turns seven tests red, the first of
  // which asserts this rule by name rather than tripping over it. Only reachable
  // since `bareHandle` was added: before it the sigil group could not begin with
  // `@` at all, and no ordering in this function changed anything.
  // A labelled mention is atomic even for URL-only scans: its destination
  // must not turn into a document preview or its label into another mention.
  alternatives.push(MENTION_DISPLAY_SOURCE);
  if (wanted.has('mentionPlaceholder')) alternatives.push(MENTION_PLACEHOLDER_SOURCE);
  if (wanted.has('url')) {
    alternatives.push(
      clarityLinks.linkPatternSource({ terminator: urlTerminator, schemeless: bareWww }),
    );
  }
  // The sigil entities share ONE boundary group, so they contribute a single
  // alternative rather than one each — which is also why they cannot be
  // reordered relative to one another.
  const sigils = sigilSource(wanted);
  if (sigils) alternatives.push(sigils);

  if (wanted.size === 0) {
    throw new Error('scanTextEntities: `kinds` selected no entity kinds to match');
  }

  // `u` is required: the hashtag class bodies carry astral escapes.
  return new RegExp(alternatives.join('|'), 'gu');
}

/**
 * Find every entity in `text`, in reading order, non-overlapping.
 *
 * The returned spans partition the text with the plain runs between them, which
 * is what both linkifiers need: walk the list, emit `text.slice(cursor, start)`
 * as plain text, emit the entity, set `cursor = end`.
 */
/**
 * Compiled patterns, keyed by option set.
 *
 * `createTextEntityPattern` assembles an alternation of a dozen sources and calls
 * `new RegExp` — measured at ~29 µs, and FIXED rather than text-length dependent,
 * so a 10-character body costs the same as a 200-character one. That is fine for
 * the callers this module was written for, and it is not fine for the feed's
 * discovery gate: `detectLowEffort` scans AND strips (two compiles) for every
 * candidate, and the gate now runs on ~90 candidates per Discover request. ~5 ms
 * of blocking event-loop CPU per request, to recompile the same handful of
 * patterns over and over.
 *
 * Bounded by construction: the key is the whole option set, and the callers in
 * this repo use three of them. Safe to share because the ONE consumer is
 * `matchAll` below, which per spec clones the regex and copies `lastIndex` rather
 * than advancing the original — a shared instance carries no state between calls.
 *
 * {@link createTextEntityPattern} deliberately keeps returning a FRESH instance:
 * it is exported, and an external caller driving `.exec()` in a loop would mutate
 * the `lastIndex` of anything it shared. Every current external caller only reads
 * `.source`, but that is their choice to change, not ours to assume.
 */
const patternCache = new Map<string, RegExp>();

function cachedTextEntityPattern(options: ScanTextEntitiesOptions): RegExp {
  const { kinds = DEFAULT_ENTITY_KINDS, urlTerminator = 'whitespace', bareWww = true } = options;
  const key = `${[...kinds].join(',')}|${urlTerminator}|${bareWww}`;

  const hit = patternCache.get(key);
  if (hit) return hit;

  const pattern = createTextEntityPattern(options);
  patternCache.set(key, pattern);
  return pattern;
}

/** Where `pattern` (global) next matches at or after `from`, for non-decreasing `from`. */
function forwardIndex(text: string, pattern: RegExp): (from: number) => number {
  let found: number | undefined;
  return (from) => {
    if (found === undefined || (found !== -1 && found < from)) {
      pattern.lastIndex = from;
      found = pattern.exec(text)?.index ?? -1;
    }
    return found;
  };
}

const DISPLAY_OPENER = '[@';
const PLACEHOLDER_OPENER = '[mention:';

/**
 * `text` with the bracket of every markup opener that can never close replaced by
 * `{`, so the pattern does not try it.
 *
 * Both markup forms read forward to the character that closes them. Deciding
 * each opener here, from positions that only move forward, keeps a scan linear
 * in the length of the body whatever the body holds.
 *
 * The matches are unchanged. To every other alternative, and inside both markup
 * forms, `{` is what `[` is: no word, handle or tag character, ordinary in a URL
 * and in a label. It is one code unit too, so every position holds.
 */
function disarmUnclosedMarkup(text: string): string {
  let bracket = text.indexOf('[');
  if (bracket === -1) return text;

  const labelEnd = forwardIndex(text, /\]/g);
  const targetEnd = forwardIndex(text, /\)/g);
  const idEnd = forwardIndex(text, /[\]\s]/g);
  /** `[@label](target)`, as `MENTION_DISPLAY_SOURCE` reads it. */
  const displayCloses = (at: number): boolean => {
    const label = at + DISPLAY_OPENER.length;
    const close = labelEnd(label);
    if (close <= label || text[close + 1] !== '(') return false;
    return targetEnd(close + 2) > close + 2;
  };
  /** `[mention:id]`, as `MENTION_PLACEHOLDER_SOURCE` reads it. */
  const placeholderCloses = (at: number): boolean => {
    const id = at + PLACEHOLDER_OPENER.length;
    const close = idEnd(id);
    return close > id && text[close] === ']';
  };

  let result = '';
  let copied = 0;
  for (; bracket !== -1; bracket = text.indexOf('[', bracket + 1)) {
    const dead =
      (text.startsWith(DISPLAY_OPENER, bracket) && !displayCloses(bracket)) ||
      (text.startsWith(PLACEHOLDER_OPENER, bracket) && !placeholderCloses(bracket));
    if (!dead) continue;
    result += `${text.slice(copied, bracket)}{`;
    copied = bracket + 1;
  }
  return copied === 0 ? text : result + text.slice(copied);
}

export function scanTextEntities(
  text: string,
  options: ScanTextEntitiesOptions = {},
): TextEntity[] {
  if (!text) return [];

  const pattern = cachedTextEntityPattern(options);
  const wanted = options.kinds ? new Set(options.kinds) : null;
  const entities: TextEntity[] = [];

  for (const match of disarmUnclosedMarkup(text).matchAll(pattern)) {
    const groups = match.groups ?? {};
    const matchStart = match.index ?? 0;

    // The boundary character is context, not part of the entity — step over it
    // so `start` points at the `#` or `$` itself.
    const boundary = groups.boundary ?? groups.linkBoundary ?? '';
    const start = matchStart + boundary.length;
    // Read off the text as written, not off the disarmed copy that was matched.
    const raw = text.slice(start, matchStart + match[0].length);

    const entity = classify(groups, raw, start);
    if (entity && (!wanted || wanted.has(entity.kind))) entities.push(entity);
  }

  return entities;
}

/**
 * Turn one match's named groups into a {@link TextEntity}. A group that may hold
 * a `[` is read back out of `raw` by its length (see `disarmUnclosedMarkup`).
 */
function classify(
  groups: Record<string, string | undefined>,
  raw: string,
  start: number,
): TextEntity | null {
  const end = start + raw.length;

  if (groups.mdTarget !== undefined) {
    const labelStart = DISPLAY_OPENER.length;
    return {
      kind: 'mentionDisplay',
      raw,
      start,
      end,
      value: raw.slice(-1 - groups.mdTarget.length, -1),
      label: raw.slice(labelStart, labelStart + (groups.mdLabel ?? '').length),
    };
  }
  if (groups.mentionId !== undefined) {
    const value = raw.slice(PLACEHOLDER_OPENER.length, -1);
    return { kind: 'mentionPlaceholder', raw, start, end, value };
  }
  if (groups.linkUrl !== undefined || groups.linkDomain !== undefined) {
    // A bare domain whose last label is no TLD is no link, and its span is taken all the same: what it holds (labels,
    // dots, a path) is nothing else either. A shorter host its labels allow is the link (`mention.org.Thanks`).
    const link = clarityLinks.linkFromMatch(groups);
    if (!link) return null;
    // Read off the text as written (`raw`), not the disarmed copy the groups hold.
    const value = raw.slice(0, link.value.length);
    return { kind: 'url', raw: value, start, end: start + value.length, value };
  }
  if (groups.fedLocal !== undefined && groups.fedDomain !== undefined) {
    // A domain cannot end in `.` or `-` either, and prose puts a full stop right
    // after a handle — same trim, same reason, as the bare form below.
    // A domain cannot end in `.` or `-`; the pattern already guarantees it
    // contains one interior dot.
    const domain = trimHandleEnding(groups.fedDomain);
    if (!domain.includes('.')) return null;
    const value = `${groups.fedLocal}@${domain}`;
    return {
      kind: 'federatedHandle',
      raw: `@${value}`,
      start,
      end: start + value.length + 1,
      value,
    };
  }
  if (groups.handle !== undefined) {
    // `.` and `-` are in the handle class because a handle can legitimately
    // contain them (`@alice.bsky.social`, `@some-name`) — but it cannot END with
    // one, and prose puts a full stop straight after a handle constantly. Left
    // as matched, `Now building @thinkymachines.` yielded the handle
    // `thinkymachines.` with the sentence's period inside it: every consumer
    // then linkified, stored or qualified a handle nobody typed.
    //
    // Trimmed HERE rather than at a call site because there are nine of them and
    // "what may end a handle" is a property of the handle, not of any one
    // consumer. Same reasoning as {@link trimUrlTrailingPunctuation} for URLs.
    const handle = trimHandleEnding(groups.handle);
    // A handle of nothing but punctuation (`@...`) is not a handle at all.
    if (handle.length === 0) return null;
    return {
      kind: 'bareHandle',
      raw: `@${handle}`,
      start,
      end: start + handle.length + 1,
      value: handle,
    };
  }
  if (groups.hashtag !== undefined) {
    return { kind: 'hashtag', raw, start, end, value: groups.hashtag };
  }
  if (groups.cashtag !== undefined) {
    return { kind: 'cashtag', raw, start, end, value: groups.cashtag };
  }
  if (groups.signedCashtag !== undefined) {
    const entry = cashtagForSigned(groups.signedCashtag);
    return entry ? { kind: 'cashtag', raw, start, end, value: entry.symbol } : null;
  }
  return null;
}

/** Remove punctuation that may occur inside, but never at the end of, a handle. */
function trimHandleEnding(value: string): string {
  let end = value.length;
  while (end > 0 && (value[end - 1] === '.' || value[end - 1] === '-')) {
    end -= 1;
  }
  return value.slice(0, end);
}

/** Options for {@link stripTextEntities}. */
export interface StripTextEntitiesOptions extends ScanTextEntitiesOptions {
  /**
   * What each entity is replaced BY. Defaults to a single space.
   *
   * A space rather than an empty string, because these strips feed text
   * ANALYSIS: deleting a `#tag` outright fuses the words either side of it into
   * one token that nobody wrote.
   *
   * A function receives the entity and returns its replacement, for a caller
   * that keeps part of it — {@link toReaderText} keeps a mention's label.
   */
  replacement?: string | ((entity: TextEntity) => string);
}

/**
 * Remove every matching entity from `text`, for callers that measure the PROSE
 * left behind rather than the entities themselves — the spam and low-effort
 * classifiers, which ask how much a post says once its decoration is discounted.
 *
 * Shares the scan with the linkifiers on purpose: a body's decoration is exactly
 * what the renderer turns into links, so the two answers agreeing is the point.
 * Before this, the classifiers accepted `#2026` as a tag while the extractor did
 * not, and cut a Devanagari tag mid-grapheme, leaving its orphaned combining
 * marks behind to be counted as prose.
 */
export function stripTextEntities(text: string, options: StripTextEntitiesOptions = {}): string {
  if (!text) return text;

  const { replacement = ' ', ...scanOptions } = options;

  let out = '';
  let cursor = 0;
  for (const entity of scanTextEntities(text, scanOptions)) {
    out +=
      text.slice(cursor, entity.start) +
      (typeof replacement === 'function' ? replacement(entity) : replacement);
    cursor = entity.end;
  }
  return out + text.slice(cursor);
}

const MENTION_DISPLAY_ONLY: readonly TextEntityKind[] = ['mentionDisplay'];

/**
 * A hydrated post body as a reader sees it, for a surface that shows plain text
 * instead of rendering the body: a page's meta description and structured data,
 * a share sheet, a screen reader's summary of a row.
 *
 * Each `[@Label](target)` mention becomes its label, exactly what the app draws
 * for it — `Nate` for a resolved mention (`[@Nate](nate)`), and
 * `@alice@example.social` for an unresolved one kept as a link to its source
 * profile (`[@@alice@example.social](https://…)`). Printed as stored, a reader
 * sees the markup instead: a doubled `@`, brackets and the target URL.
 *
 * Everything else is left as written; a URL stays a URL a reader can follow.
 */
export function toReaderText(text: string): string {
  return stripTextEntities(text, {
    kinds: MENTION_DISPLAY_ONLY,
    replacement: (entity) => entity.label ?? '',
  });
}

/** The kinds a post's facets are made of: a bare `@name` stays prose, as on every reading surface. */
const FACET_KINDS: readonly TextEntityKind[] = [
  'mentionDisplay',
  'federatedHandle',
  'url',
  'hashtag',
  'cashtag',
];

/**
 * A hydrated post body as plain text and the entities in it ({@link PostTextFacet}), for the API to serve beside the
 * body: the text is {@link toReaderText}'s (a mention is its label), and each facet points into it by offset, so a
 * client draws links, mentions and tags without parsing anything. One scan, the same the renderers use.
 */
export function toPostText(text: string): { text: string; facets: PostTextFacet[] } {
  const facets: PostTextFacet[] = [];
  if (!text) return { text: text ?? '', facets };
  let out = '';
  let cursor = 0;
  for (const entity of scanTextEntities(text, { kinds: FACET_KINDS })) {
    out += text.slice(cursor, entity.start);
    const start = out.length;
    if (entity.kind === 'mentionDisplay') {
      out += entity.label ?? '';
      const target = entity.value;
      facets.push(
        /^https?:\/\//i.test(target)
          ? { type: 'mention', start, end: out.length, url: target }
          : { type: 'mention', start, end: out.length, handle: target.replace(/^@+/, '') },
      );
    } else if (entity.kind === 'url') {
      const { url, trailing } = trimUrlTrailingPunctuation(entity.value);
      out += url;
      facets.push({
        type: 'link',
        start,
        end: out.length,
        url: toOpenableUrl(url),
        display: displayUrl(url),
      });
      out += trailing;
    } else {
      out += entity.raw;
      const end = out.length;
      if (entity.kind === 'federatedHandle') {
        facets.push({ type: 'mention', start, end, handle: entity.value });
      } else {
        facets.push({
          type: entity.kind === 'hashtag' ? 'hashtag' : 'cashtag',
          start,
          end,
          tag: entity.value,
        });
      }
    }
    cursor = entity.end;
  }
  return { text: out + text.slice(cursor), facets };
}

/**
 * One entity of a STORED body (`post_content_variants.body_facets`), by its UTF-16 offsets in that body: found once,
 * when the body is written, so a read never scans it again.
 *
 * A stored body holds a local mention as its placeholder (`[mention:<id>]`, `userId`), which becomes a label only at
 * read time, and an imported one as its markup (`label`, and `handle` or `url`); everything else as written. The
 * served facets ({@link PostTextFacet}) point into the plain text built from these by {@link postTextFromStored}.
 */
export interface StoredTextFacet {
  type: 'mention' | 'link' | 'hashtag' | 'cashtag';
  start: number;
  end: number;
  userId?: string;
  label?: string;
  handle?: string;
  url?: string;
  display?: string;
  tag?: string;
}

/** The kinds a stored body's facets are made of: {@link FACET_KINDS} and the placeholder a local mention is stored as. */
const STORED_FACET_KINDS: readonly TextEntityKind[] = [...FACET_KINDS, 'mentionPlaceholder'];

/** The entities of a body as stored, for `body_facets`: the one scan, at write time. */
export function toStoredFacets(body: string): StoredTextFacet[] {
  const facets: StoredTextFacet[] = [];
  if (!body) return facets;
  for (const entity of scanTextEntities(body, { kinds: STORED_FACET_KINDS })) {
    const { start } = entity;
    if (entity.kind === 'mentionPlaceholder') {
      facets.push({ type: 'mention', start, end: entity.end, userId: entity.value });
    } else if (entity.kind === 'mentionDisplay') {
      const target = entity.value;
      facets.push(
        /^https?:\/\//i.test(target)
          ? { type: 'mention', start, end: entity.end, label: entity.label ?? '', url: target }
          : {
              type: 'mention',
              start,
              end: entity.end,
              label: entity.label ?? '',
              handle: target.replace(/^@+/, ''),
            },
      );
    } else if (entity.kind === 'url') {
      const { url } = trimUrlTrailingPunctuation(entity.value);
      if (!url) continue;
      facets.push({
        type: 'link',
        start,
        end: start + url.length,
        url: toOpenableUrl(url),
        display: displayUrl(url),
      });
    } else if (entity.kind === 'federatedHandle') {
      facets.push({ type: 'mention', start, end: entity.end, handle: entity.value });
    } else {
      facets.push({
        type: entity.kind === 'hashtag' ? 'hashtag' : 'cashtag',
        start,
        end: entity.end,
        tag: entity.value,
      });
    }
  }
  return facets;
}

/** Whether a body carries a link (`posts.has_links`): a full URL, a `www.` host or a bare domain, from its facets. */
export function storedFacetsHaveLink(facets: readonly StoredTextFacet[]): boolean {
  return facets.some((facet) => facet.type === 'link');
}

/**
 * A stored body as the API serves it beside `text` ({@link toPostText}'s answer), from the facets stored with it:
 * no scan. `mention` names a placeholder's account (its label and handle) when it resolves; an unresolved placeholder
 * stays as written, as it does in `text`.
 */
export function postTextFromStored(
  body: string,
  stored: readonly StoredTextFacet[],
  mention: (userId: string) => { label: string; handle: string } | undefined,
): { text: string; facets: PostTextFacet[] } {
  const facets: PostTextFacet[] = [];
  let out = '';
  let cursor = 0;
  for (const facet of stored) {
    if (facet.start < cursor || facet.end > body.length) continue;
    out += body.slice(cursor, facet.start);
    const start = out.length;
    if (facet.type === 'mention' && facet.userId !== undefined) {
      const who = mention(facet.userId);
      if (!who) {
        out += body.slice(facet.start, facet.end);
      } else {
        out += who.label;
        facets.push({ type: 'mention', start, end: out.length, handle: who.handle });
      }
    } else if (facet.type === 'mention' && facet.label !== undefined) {
      out += facet.label;
      facets.push(
        facet.url !== undefined
          ? { type: 'mention', start, end: out.length, url: facet.url }
          : { type: 'mention', start, end: out.length, handle: facet.handle ?? '' },
      );
    } else {
      out += body.slice(facet.start, facet.end);
      const { userId: _userId, label: _label, start: _start, end: _end, ...rest } = facet;
      facets.push({ ...rest, start, end: out.length });
    }
    cursor = facet.end;
  }
  return { text: out + body.slice(cursor), facets };
}

/** Count located entities by kind, for callers that need both the strip and the tally. */
export function countTextEntities(entities: readonly TextEntity[], kind: TextEntityKind): number {
  let total = 0;
  for (const entity of entities) if (entity.kind === kind) total += 1;
  return total;
}

/**
 * Qualify the bare `@handle`s in a federated actor's own text with the network
 * they belong to: `@thinkymachines` → `@thinkymachines@x.com`.
 *
 * WHY THE TEXT IS AMBIGUOUS WITHOUT IT. A bio or post written on X says
 * `@openai` and means the account on X. Copied onto the fediverse verbatim, that
 * same string reads as a LOCAL handle — so a reader on mention.earth sees
 * `@openai` and, if anything links it, is sent to whoever holds that name here.
 * The handle is only meaningful next to the network it was written on, and that
 * context is lost the moment the text crosses over.
 *
 * WHY AT WRITE TIME. Storing the qualified form means every reader — feed,
 * profile, search, export, another server pulling our actor — gets the same
 * unambiguous text from the same field, with no renderer left to re-derive it
 * and no chance of two of them disagreeing. A render-time rewrite would have to
 * carry the origin network to every surface that displays a bio.
 *
 * WHAT IT DELIBERATELY LEAVES ALONE, all decided by {@link scanTextEntities}
 * rather than re-tested here:
 *
 *  - anything inside a URL — `https://x.com/@handle` is one `url` entity, and
 *    the `@handle` within it is never a separate match;
 *  - an email-shaped `someone@instance.tld`, which opens no handle at all;
 *  - a handle that is ALREADY qualified. The scanner treats a two-part handle as
 *    a different entity it does not own, so `@alice@mastodon.social` arrives as
 *    the bare `@alice` — appending blindly would produce
 *    `@alice@x.com@mastodon.social`. The `@` that follows is what tells them
 *    apart, and it is the one case this function has to judge for itself.
 *
 * Pure and allocation-light: one scan, and the string is only rebuilt when there
 * is something to change.
 */
export function qualifyBareHandles(text: string, networkDomain: string): string {
  const domain = networkDomain.trim().toLowerCase();
  if (!text || !domain) return text;

  // Scanned with EVERY kind, never `kinds: ['bareHandle']`. Precedence is
  // decided before the filter, so narrowing the scan does not stop a URL's
  // `@handle` from matching — it stops the URL from being reported while the
  // handle inside it still is. The full scan is what keeps links intact.
  const entities = scanTextEntities(text);

  let result = '';
  let cursor = 0;
  for (const entity of entities) {
    // Only the BARE form. An already-qualified handle is a `federatedHandle`
    // entity now, so it is skipped by this one test rather than by a lookahead
    // for a following `@` — that check existed while the scanner reported
    // `@alice@mastodon.social` as the bare `@alice`, and mutation confirmed it
    // is dead once the two-part form has its own kind, so it is gone.
    if (entity.kind !== 'bareHandle') continue;
    result += `${text.slice(cursor, entity.end)}@${domain}`;
    cursor = entity.end;
  }
  return cursor === 0 ? text : result + text.slice(cursor);
}
