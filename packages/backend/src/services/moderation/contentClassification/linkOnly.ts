/**
 * THE definition of a link-only post: a body that is links and mentions and
 * nothing else, on a post that carries nothing besides its body.
 *
 * A mention is the same mention typed as `@handle` or `@handle@domain`, stored as
 * a `[mention:<id>]` placeholder, or stored as a `[@handle](target)` link. The
 * deterministic scores read a link-only post with every mention written the one
 * way, a typed handle, so they come out the same for each.
 *
 * Narrow on purpose: any other word, number, emoji, hashtag or punctuation mark
 * makes the body something else, and it is scored as written. Length is never
 * part of the answer.
 */

import { scanTextEntities, type TextEntity } from '@mention/shared-types/textEntities';
import type { PostContent } from '@mention/shared-types';

const LINK_AND_MENTION_SCAN = {
  kinds: ['url', 'mentionPlaceholder', 'mentionDisplay', 'federatedHandle', 'bareHandle'],
  bareWww: false,
} as const;

/** The typed handle every other mention form is read as. */
const NEUTRAL_HANDLE = '@m';

/**
 * What a placeholder's id is written in: one opaque token. Not an id format (see
 * `scripts/validate-id-shape.mjs`); it keeps a URL from being read as an id.
 */
const ID_TOKEN = /^[A-Za-z0-9_-]+$/;
/** The label of a mention link, after its opening `[@`: one handle. */
const LINK_LABEL = /^@?[\p{L}\p{M}\p{N}_.-]+(?:@[\p{L}\p{M}\p{N}_.-]+)?$/u;
/** The target of a mention link: one URL or username. */
const LINK_TARGET = /^\S+$/;

/** The entity as a link-only body reads it, or `undefined` when it is neither. */
function linkOrMention(entity: TextEntity): string | undefined {
  switch (entity.kind) {
    case 'url':
    case 'bareHandle':
      return entity.raw;
    case 'federatedHandle':
      return NEUTRAL_HANDLE;
    case 'mentionPlaceholder':
      return ID_TOKEN.test(entity.value) ? NEUTRAL_HANDLE : undefined;
    case 'mentionDisplay':
      return LINK_LABEL.test(entity.label ?? '') && LINK_TARGET.test(entity.value)
        ? NEUTRAL_HANDLE
        : undefined;
    default:
      return undefined;
  }
}

/**
 * A link-only body with every mention written as a typed handle. Any other body
 * is returned exactly as given.
 */
export function readLinkOnlyBody(text: string): string {
  const entities = scanTextEntities(text, LINK_AND_MENTION_SCAN);
  if (!entities.some((entity) => entity.kind === 'url')) return text;

  let result = '';
  let cursor = 0;
  for (const entity of entities) {
    const gap = text.slice(cursor, entity.start);
    const read = linkOrMention(entity);
    if (gap.trim() !== '' || read === undefined) return text;
    result += `${gap || (cursor > 0 ? ' ' : '')}${read}`;
    cursor = entity.end;
  }
  const rest = text.slice(cursor);
  return rest.trim() === '' ? result + rest : text;
}

const BODY_FIELDS: ReadonlySet<string> = new Set(['text', 'textLang', 'variants']);

function isAbsent(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    value === '' ||
    (Array.isArray(value) && value.length === 0)
  );
}

/**
 * Whether a post's content is its text alone: no media, poll, title or anything
 * else attached, to the post or to one of its renditions. A field this does not
 * know counts as something attached.
 */
export function carriesOnlyText(content: PostContent): boolean {
  return (
    Object.entries(content).every(([field, value]) => BODY_FIELDS.has(field) || isAbsent(value)) &&
    (content.variants ?? []).every((variant) => isAbsent(variant.media) && !variant.article)
  );
}
