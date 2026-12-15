/** Resolving `@mention` placeholders in a post body to the handles they stand for. */
import type { PostTextFacet, PostUser } from '@mention/shared-types';
import { scanTextEntities } from '@mention/shared-types/textEntities';
import { getNormalizedUserHandle } from '@oxy.so/core';
import { sourceMentionHandle } from '../../../utils/federation/sourceMentionHandle';
import { normalizeMentionIds } from '../../../utils/textProcessing';
import { isFallbackUserSummary, resolveUserSummaries } from './userSummaries';

/**
 * The text a reader actually sees: mention placeholders (`[mention:<id>]`)
 * replaced with the mentioned user's canonical handle, and every mention kept
 * as a link to its source profile pointed at the handle that link names
 * ({@link pointSourceMentions}). Runs on the RESOLVED body and on every inline
 * variant, so a language switch never exposes a raw placeholder.
 */
export async function resolveMentionText(
  text: string,
  postMentions: readonly string[],
  mentionCache: Map<string, PostUser>,
): Promise<string> {
  const resolved =
    postMentions.length === 0 || !text.includes('[mention:')
      ? text
      : await replaceMentionPlaceholders(text, postMentions, mentionCache);
  return pointSourceMentions(resolved);
}

/** A `[@label](https://…)` mention: one kept as a link to its source profile. */
const SOURCE_MENTION_TARGET = /\]\(https?:\/\//i;

/**
 * `text` with every mention kept as a link to its source profile
 * (`[@@bots@x.com](https://x.com/bots)`, an imported mention of an account
 * Mention does not hold yet) pointed at the handle it names
 * (`[@@bots@x.com](bots@x.com)`), the form a resolved mention takes: a reader
 * opens it at `/@bots@x.com`, a clean address, and the profile page resolves
 * the account. The stored body keeps the link, which is what a later read
 * resolves the mention from. A link that names no handle
 * ({@link sourceMentionHandle}) is left as it is. Pure.
 */
export function pointSourceMentions(text: string): string {
  if (!text || !SOURCE_MENTION_TARGET.test(text)) return text;
  let out = '';
  let cursor = 0;
  for (const entity of scanTextEntities(text, { kinds: ['mentionDisplay'] })) {
    const label = entity.label ?? '';
    const handle = /^https?:\/\//i.test(entity.value)
      ? sourceMentionHandle(label, entity.value)
      : undefined;
    if (!handle) continue;
    out += `${text.slice(cursor, entity.start)}[@${label}](${handle})`;
    cursor = entity.end;
  }
  return cursor === 0 ? text : out + text.slice(cursor);
}

/**
 * The served facets with each mention known only by its source profile (`url`)
 * pointed at the handle it names, as {@link pointSourceMentions} points the
 * body's markup: the facets built from the stored body carry the link, and the
 * body served beside them the handle. `text` is the plain text they index.
 */
export function pointSourceMentionFacets(text: string, facets: PostTextFacet[]): PostTextFacet[] {
  return facets.map((facet) => {
    if (facet.type !== 'mention' || facet.handle || !facet.url) return facet;
    const handle = sourceMentionHandle(text.slice(facet.start, facet.end), facet.url);
    return handle ? { type: 'mention', start: facet.start, end: facet.end, handle } : facet;
  });
}

export async function replaceMentionPlaceholders(
  text: string,
  mentions: readonly string[],
  mentionCache: Map<string, PostUser>,
): Promise<string> {
  if (!text || !Array.isArray(mentions) || mentions.length === 0) {
    return text;
  }

  // Normalize the current post's declared mention IDs via the shared coercion
  // (the SAME parsing the federation Note builder uses). The per-request cache is
  // intentionally shared across a hydration batch, so replacement must be scoped
  // to this per-post allowlist rather than every cached user.
  const declaredMentionIds = new Set<string>(normalizeMentionIds(mentions));

  // Collect declared mention placeholders present in the text but not yet in
  // the per-request cache. Only placeholders that actually appear are worth
  // resolving.
  const uncachedIds: string[] = [];
  for (const mentionId of declaredMentionIds) {
    if (text.includes(`[mention:${mentionId}]`) && !mentionCache.has(mentionId)) {
      uncachedIds.push(mentionId);
    }
  }

  // Resolve the uncached ids through the shared user-summary resolver: ONE
  // batched Redis read + ONE bulk service-token Oxy fetch for the misses, and
  // it writes the resolved summaries back to the Redis cache. A user who is
  // both a post author and a mention is already warm from `buildUserMap`, so
  // this never re-fetches them. Ids that only resolve to the degraded fallback
  // summary (empty handle, i.e. the lookup failed) are treated as unresolved
  // and left as the original placeholder.
  if (uncachedIds.length > 0) {
    const resolved = await resolveUserSummaries(uncachedIds);
    for (const mentionId of uncachedIds) {
      const value = resolved.get(mentionId);
      // Keep an unresolved result for this request too, so another post or
      // language variant cannot repeat the failed lookup. The shared cache
      // still stores only resolved identities; a later request can retry.
      if (value) mentionCache.set(mentionId, value.user);
    }
  }

  // Single-pass replacement: build the placeholder→replacement map for only
  // this post's declared mention IDs, then run ONE regex over the text. An
  // undeclared or unresolved mention is left as its original placeholder.
  const replacements = new Map<string, string>();
  for (const mentionId of declaredMentionIds) {
    const who = mentionIdentity(mentionCache.get(mentionId));
    if (who) replacements.set(mentionId, `[@${who.label}](${who.handle})`);
  }

  return text.replace(/\[mention:([^\]]+)\]/g, (placeholder, mentionId: string) => {
    return replacements.get(mentionId) ?? placeholder;
  });
}

/**
 * What a resolved mention reads as: its label and the handle it opens. The one rule for the hydrated markup above and
 * for the served plain text built from stored facets (`postTextFromStored`), so the two never disagree. None for an
 * unresolved account (no summary, the degraded fallback, or no handle).
 */
export function mentionIdentity(
  mentionUser: PostUser | undefined,
): { label: string; handle: string } | undefined {
  if (!mentionUser || isFallbackUserSummary(mentionUser)) return undefined;
  // Canonical handle (`username@domain` for federated) owns both the label
  // fallback and the link target, so they can never diverge.
  const handle = getNormalizedUserHandle(mentionUser);
  if (!handle) return undefined;
  // A mention with no display name renders as `@handle` — never `@undefined`.
  // Legacy imports sometimes stored a coerced object as the display name.
  // Never rewrite prose or an otherwise valid name containing these words.
  const label = mentionUser.name?.displayName?.trim();
  return {
    label: !label || /^(?:\[object Object\]|object Object)$/.test(label) ? handle : label,
    handle,
  };
}

/**
 * The resolved identity of each of a post's declared mentions, for the plain text built from stored facets: an id the
 * post does not declare, or one that did not resolve, is none (its placeholder stays as written, as in `text`).
 * Call after {@link resolveMentionText}, which resolves the declared ids into `mentionCache`.
 */
export function declaredMentionIdentities(
  postMentions: readonly string[],
  mentionCache: Map<string, PostUser>,
): (userId: string) => { label: string; handle: string } | undefined {
  const declared = new Set<string>(normalizeMentionIds(postMentions));
  return (userId) => (declared.has(userId) ? mentionIdentity(mentionCache.get(userId)) : undefined);
}
