import { stripHandlePrefix } from '@mention/shared-types/handle';
import { apList } from '@oxy.so/federation';
import { MAX_MENTIONS_PER_POST, MAX_PROFILE_LINKS_PER_BODY } from '@mention/shared-types/mentions';
import { scanTextEntities } from '@mention/shared-types/textEntities';
import { logger } from '../../utils/logger';
import { findActorByUri } from '../../db/federation/actorRepository';
import {
  isProfileLikeHref,
  lookupExistingActorByProfileHref,
  resolveHrefIdentity,
  resolveProfileLinkIdentity,
  type MentionActorResolution,
  type RemoteMentionResolver,
} from '../../services/posts/profileLinkMentions';
import { actorService } from './actor.service';
import { getApContentMap } from './apLanguage';
import { primaryApType } from './apSchemas';
import { bridgedMentionAnchorHrefs } from './bridgy';
import { PostVisibility } from '@mention/shared-types';
import { ownProfileUrlHandle } from '@mention/shared-types/profileUrls';
import { apAddressees, mapApVisibility, runWithTimeout } from './helpers';
import { OWN_DOMAINS } from './ownDomain';
import { resolveMentionAccount, type UnrequestedImport } from '../shared/admissionPolicy';

/**
 * INBOUND @mention ingestion for federated ActivityPub Notes.
 *
 * A remote Note carries its @mentions in TWO parallel places:
 *   1. the visible content HTML — a Mastodon-style anchor,
 *      `<span class="h-card"><a href="…" class="u-url mention">@<span>alice</span></a></span>`;
 *   2. the machine-readable `tag` array — one `{ type:'Mention', href:<actorUri>,
 *      name:'@alice@host' }` per mention.
 *
 * The `tag` array is authoritative (it carries the actor URI); the anchor is what
 * the reader sees. Left untouched, {@link htmlToPlainText} strips the anchor to the
 * bare visible text `@alice` — no domain, no link — and the `tag` array is ignored,
 * so the mention renders as dead plain text.
 *
 * This module resolves each `Mention` tag's actor URI to the synced federated (or
 * local) Oxy user id, then rewrites the matching content anchor into Mention's
 * internal `[mention:<oxyUserId>]` placeholder — the SAME placeholder the native
 * composer and the outbound Note builder use. Once stored as a placeholder,
 * {@link PostHydrationService} renders it back into `@alice@host` linking to that
 * user's profile via `getNormalizedUserHandle`, exactly like a native mention.
 *
 * A PROFILE LINK with no `Mention` tag behind it — someone pasted
 * `https://mastodon.social/@alice` into a post, or the origin's tag failed to
 * resolve — is resolved the same way and rewritten into the same placeholder, but
 * STRICTLY LOOKUP-ONLY: see {@link resolveProfileLinkIdentity}, which lives in
 * `services/posts/profileLinkMentions` because a post composed HERE now asks the same
 * question of the same URL at ITS write boundary.
 *
 * Anchor↔tag matching is BY HREF (never the ambiguous bare `@username` text): the
 * anchor's `href` is compared against the deterministic candidates each resolved
 * tag implies — the actor URI itself (Pleroma, and our own round-tripped posts)
 * and the reconstructed human profile URLs `https://<domain>/@<user>`
 * (Mastodon/Misskey, whose in-content anchor points at the profile page, not the
 * actor URI). See {@link reconstructProfileHrefs} for why the domain must come
 * from the actor URI's origin and not only from the tag `name`. An anchor that
 * matches none is left untouched and degrades to the prior bare-text behavior
 * rather than mis-linking.
 */

/** One `Mention` entry extracted from an AP object's `tag` array. */
export interface InboundMentionTag {
  /** The mentioned actor's URI (the tag's `href`). */
  href: string;
  /** The `@user@domain` handle (the tag's `name`), when present. */
  name?: string;
}

/** The resolved mentions of a single inbound Note. */
export interface ResolvedInboundMentions {
  /**
   * Every resolved mentioned Oxy user id (federated AND local), deduped — stored
   * verbatim as the post's `mentions` allowlist so hydration can render each
   * `[mention:<id>]` placeholder. Never longer than `MAX_MENTIONS_PER_POST`.
   */
  ids: string[];
  /**
   * The subset of {@link ids} that are LOCAL Mention users — the only mention
   * recipients with a Mention inbox, and thus the only notification targets.
   */
  localIds: string[];
  /**
   * Normalized candidate anchor `href` → mentioned Oxy user id, consumed by
   * {@link applyMentionPlaceholders} to rewrite in-content anchors. Empty when no
   * tag resolved (the common no-mention case), which makes the rewrite a no-op.
   */
  anchorMap: Map<string, string>;
}

/** Matches a whole `<a …>…</a>` anchor, capturing its `href`. Anchors never nest. */
const MENTION_ANCHOR_REGEX = /<a\b[^>]*?\bhref="([^"]*)"[^>]*>.*?<\/a>/gis;

/**
 * Canonicalize an actor/profile href for equality matching: drop the fragment and
 * any trailing slash and lowercase the whole thing, so `https://Host/@Alice#x/` and
 * `https://host/@alice` compare equal. Both sides of every comparison run through
 * this, so lowercasing the path (usernames are matched case-insensitively) is safe.
 */
function normalizeActorHref(href: string): string {
  try {
    const url = new URL(href);
    url.hash = '';
    let normalized = url.toString().toLowerCase();
    if (normalized.endsWith('/')) normalized = normalized.slice(0, -1);
    return normalized;
  } catch {
    return href.trim().toLowerCase().replace(/#.*$/, '').replace(/\/$/, '');
  }
}

/**
 * Reconstruct the human profile URL(s) (`https://<domain>/@<user>`) a `Mention`
 * tag implies. This is the in-content anchor href Mastodon and Misskey emit
 * (their anchor points at the profile page, not the actor URI), so it is the
 * candidate that lets those servers' anchors match their own `Mention` tag.
 *
 * The domain comes from TWO independent places, because the tag `name` alone is
 * not enough: Mastodon writes `name` RELATIVE TO THE AUTHOR, so a mention of
 * someone on the author's own instance is the BARE `@user` with no `@domain`
 * suffix — only a cross-instance mention carries `@user@domain`. Deriving the
 * domain solely from `name` therefore produced NO candidate at all for the most
 * common shape of all (two users of the same remote instance talking to each
 * other): the anchor matched nothing, stayed raw, and `htmlToPlainText` stripped
 * it to dead `@user` text with no domain and no link.
 *
 * So the username is taken from `name` (never guessed from the href path, which
 * carries an opaque id on servers like Misskey) and paired with the domain from
 * `name` when it has one AND with the tag href's own origin. Both are emitted;
 * an extra candidate that no anchor uses is inert, since matching is by exact
 * normalized href.
 *
 * Returns an empty array when the name is absent or carries no usable username.
 */
function reconstructProfileHrefs(tag: InboundMentionTag): string[] {
  const cleaned = stripHandlePrefix(tag.name ?? '');
  if (!cleaned) return [];

  const at = cleaned.indexOf('@');
  const local = at === -1 ? cleaned : cleaned.slice(0, at);
  const nameDomain = at === -1 ? undefined : cleaned.slice(at + 1) || undefined;
  if (!local) return [];

  const hrefs: string[] = [];
  if (nameDomain) hrefs.push(`https://${nameDomain}/@${local}`);

  // The actor URI's own origin — the instance that actually serves the profile
  // page, and the only source of the domain when `name` is the bare form.
  let actorOrigin: string | undefined;
  try {
    actorOrigin = new URL(tag.href).origin;
  } catch {
    actorOrigin = undefined;
  }
  if (actorOrigin) hrefs.push(`${actorOrigin}/@${local}`);

  return hrefs;
}

/** Parse the `Mention` entries out of an AP object's `tag` (one tag or a list). Pure. */
export function extractMentionTags(object: Record<string, unknown>): InboundMentionTag[] {
  const tags: InboundMentionTag[] = [];
  for (const entry of apList(object.tag)) {
    if (typeof entry !== 'object') continue;
    const record = entry as { type?: unknown; href?: unknown; name?: unknown };
    if (primaryApType(record.type as string | string[] | undefined) !== 'Mention') continue;
    if (typeof record.href !== 'string' || record.href.trim().length === 0) continue;
    tags.push({
      href: record.href.trim(),
      name: typeof record.name === 'string' ? record.name.trim() : undefined,
    });
  }
  return tags;
}

/**
 * Live-path remote resolver: resolve — and SYNC/CREATE if new — the remote actor
 * through {@link ActorService.getOrFetchActor}. Used only by the inbox ingest path,
 * where discovering a first-seen mentioned actor is desired.
 */
const fetchOrCreateRemoteActorOxyId: RemoteMentionResolver = async (href) => {
  const actor = await actorService.getOrFetchActor(href);
  return actor?.oxyUserId ? String(actor.oxyUserId) : null;
};

/**
 * The remote resolver of an ingest. A post somebody asked for finds or creates
 * the mentioned account; one nobody asked for (`unrequested`) answers to the
 * admission policy, which under `enforce` only finds one already held.
 */
function ingestMentionResolver(unrequested: UnrequestedImport | undefined): RemoteMentionResolver {
  return (href) =>
    resolveMentionAccount(
      unrequested,
      () => lookupHeldRemoteActorOxyId(href),
      () => fetchOrCreateRemoteActorOxyId(href),
    );
}

/**
 * Repair-path remote resolver: resolve the remote actor against ALREADY-STORED
 * `federated_actors` rows ONLY (keyed by its URI, exactly as `getOrFetchActor` keys
 * its own lookup). NEVER performs a network fetch and NEVER creates a row — an
 * actor with no stored row (or a stored row not yet linked to an Oxy user)
 * resolves to `null`, so the caller SKIPS it. That is what keeps a bulk one-shot
 * repair from minting 0-post ghost federated actors for every account a legacy
 * post happened to mention (including deleted/spam accounts that now 410 Gone).
 */
const lookupExistingRemoteActorOxyId: RemoteMentionResolver = async (href) => {
  const actor = await findActorByUri(href);
  return actor?.oxyUserId ?? null;
};

/**
 * Whether an account a tag names is already held, under any spelling of it: the
 * actor URI, or a profile URL of it (`/@user`). What a post nobody asked for
 * resolves a mention against, so an account held here stays a mention.
 */
const lookupHeldRemoteActorOxyId: RemoteMentionResolver = async (href) =>
  (await lookupExistingRemoteActorOxyId(href)) ?? (await lookupExistingActorByProfileHref(href));

/**
 * The distinct profile-shaped anchor hrefs of a note's HTML bodies that no
 * resolved `Mention` tag already claims — the candidates for
 * {@link addContentProfileMentions}. Ordinary links are filtered out by shape
 * before any I/O, so the common case costs one regex pass and nothing else. Pure.
 */
function collectContentProfileHrefs(
  object: Record<string, unknown>,
  anchorMap: ReadonlyMap<string, string>,
  limit: number,
): string[] {
  if (limit <= 0) return [];

  const bodies: string[] = [];
  if (typeof object.content === 'string') bodies.push(object.content);
  const contentMap = getApContentMap(object);
  if (contentMap) {
    for (const value of Object.values(contentMap)) {
      if (typeof value === 'string') bodies.push(value);
    }
  }

  const seen = new Set<string>();
  const hrefs: string[] = [];
  for (const body of bodies) {
    if (!body.includes('<a')) continue;
    for (const match of body.matchAll(MENTION_ANCHOR_REGEX)) {
      const href = match[1];
      if (!href) continue;
      const normalized = normalizeActorHref(href);
      // Already claimed by a resolved tag, or already collected from another body.
      if (anchorMap.has(normalized) || seen.has(normalized)) continue;
      if (!isProfileLikeHref(href)) continue;
      seen.add(normalized);
      hrefs.push(href);
      if (hrefs.length >= limit) return hrefs;
    }
  }
  return hrefs;
}

/**
 * Fold every in-content PROFILE LINK that resolves to a known identity into the
 * note's mentions, so a pasted `https://mastodon.social/@alice` renders as the
 * real `@alice@mastodon.social` mention — display name, working profile link —
 * instead of a raw URL with a bogus link-preview card behind it.
 *
 * A resolved profile link becomes a FULL mention (it lands in `ids` AND, for a
 * local user, in `localIds`), because the reader is shown a mention and half a
 * mention would be the odd behavior: the id has to be in the post's `mentions`
 * allowlist for hydration to render the placeholder at all, and that same
 * allowlist is what puts the post in the mentioned user's mentions feed — so
 * withholding only the notification would be an inconsistency, not a safeguard.
 * The bound on that is {@link MAX_PROFILE_LINKS_PER_BODY}, further narrowed to
 * whatever headroom the note's `Mention` tags left under
 * {@link MAX_MENTIONS_PER_POST} — the two mention sources share ONE per-post
 * ceiling, so a tag-saturated note spends no lookups on its links at all.
 *
 * Fail-soft and lookup-only per link (see {@link resolveProfileLinkIdentity}): a
 * link that resolves to nothing is left exactly as it is today. The resolution
 * itself lives in `services/posts/profileLinkMentions`, because the NATIVE write
 * boundary asks the identical question about the identical URL — a profile link
 * has to mean the same thing whether the author was federated or local.
 */
async function addContentProfileMentions(
  object: Record<string, unknown>,
  into: { ids: Set<string>; localIds: Set<string>; anchorMap: Map<string, string> },
): Promise<void> {
  const headroom = MAX_MENTIONS_PER_POST - into.ids.size;
  const hrefs = collectContentProfileHrefs(
    object,
    into.anchorMap,
    Math.min(MAX_PROFILE_LINKS_PER_BODY, headroom),
  );
  if (hrefs.length === 0) return;

  await Promise.all(
    hrefs.map(async (href) => {
      try {
        const resolved = await resolveProfileLinkIdentity(href);
        if (!resolved) return;
        into.ids.add(resolved.oxyUserId);
        if (resolved.isLocal) into.localIds.add(resolved.oxyUserId);
        into.anchorMap.set(normalizeActorHref(href), resolved.oxyUserId);
      } catch (err) {
        logger.warn('[Federation] failed to resolve inbound profile link', { error: err });
      }
    }),
  );
}

/**
 * Resolve ONE extracted `Mention` tag to its mentioned actor, or `null` when it
 * cannot be resolved (leaving its anchor as bare text). This is the single seam
 * {@link buildResolvedInboundMentions} varies across its callers: the live inbox
 * path resolves through {@link resolveHrefIdentity} with the fetch-and-create
 * remote resolver, the one-shot repair path resolves lookup-only, and the batched
 * outbox path resolves from a precomputed map with NO further I/O.
 */
type MentionTagResolver = (tag: InboundMentionTag) => Promise<MentionActorResolution | null>;

/**
 * The `Mention` tags of ONE note, deduped by actor href and cut to
 * {@link MAX_MENTIONS_PER_POST}, keeping the FIRST distinct actors in the order the
 * note declared them.
 *
 * Document order is the only ordering the origin actually committed to, so it is
 * the only one that makes the kept set reproducible across a redelivery, an edit
 * and a re-ingest — resolution order is not, since the resolutions run
 * concurrently. Every path that resolves a note's mentions goes through this, so
 * the batched outbox path spends remote fetches on exactly the actors the per-note
 * assembly will keep, and never on the surplus it is about to discard.
 *
 * Surplus tags are simply not resolved: their anchors stay untouched and degrade to
 * the bare `@user` text an unresolved mention has always produced — never a broken
 * link, and never a stored id with no placeholder behind it. `total` is returned so
 * the caller can log the truncation rather than lose mentions quietly.
 */
function cappedDistinctMentionTags(object: Record<string, unknown>): {
  kept: InboundMentionTag[];
  total: number;
} {
  const byHref = new Map<string, InboundMentionTag>();
  for (const tag of extractMentionTags(object)) {
    if (!byHref.has(tag.href)) byHref.set(tag.href, tag);
  }
  return { kept: [...byHref.values()].slice(0, MAX_MENTIONS_PER_POST), total: byHref.size };
}

/**
 * Shared engine behind {@link resolveInboundMentions},
 * {@link resolveInboundMentionsExisting} and {@link resolveInboundMentionsForNotes}:
 * extract the `Mention` tags, resolve each DISTINCT actor href AT MOST once (no
 * N+1), and build the id/localId sets plus the candidate-anchor map. Fail-soft per
 * mention (a tag that fails to resolve is simply absent, leaving its anchor as bare
 * text). The ONLY behavioural difference between the callers is `resolveTag` —
 * whether an unknown remote actor is fetched-and-created, looked up read-only, or
 * read from a precomputed batch map — so all cover the exact same set of anchor
 * href forms.
 *
 * The tag pass is followed by {@link addContentProfileMentions}, which picks up
 * the profile links no tag claimed. That pass is lookup-only on every caller, so
 * it needs no seam of its own.
 *
 * Both passes share ONE per-note ceiling, {@link MAX_MENTIONS_PER_POST} — the tag
 * pass via {@link cappedDistinctMentionTags}, the link pass via whatever headroom
 * the tags left. A remote note's `tag` array is entirely author-controlled and was
 * measured at up to 34 entries per post in a reply-all pile-up; resolving it
 * unbounded means one inbound note can make us fetch-and-create that many remote
 * actors, store that many ids, and hand that many placeholders to hydration.
 */
async function buildResolvedInboundMentions(
  object: Record<string, unknown>,
  resolveTag: MentionTagResolver,
): Promise<ResolvedInboundMentions> {
  const anchorMap = new Map<string, string>();
  const ids = new Set<string>();
  const localIds = new Set<string>();

  const { kept, total } = cappedDistinctMentionTags(object);
  if (total > kept.length) {
    logger.warn('[Federation] truncated inbound mentions above the per-post ceiling', {
      mentioned: total,
      kept: kept.length,
    });
  }
  if (kept.length > 0) {
    await Promise.all(
      kept.map(async (tag) => {
        try {
          const resolved = await resolveTag(tag);
          if (!resolved) return;
          ids.add(resolved.oxyUserId);
          if (resolved.isLocal) localIds.add(resolved.oxyUserId);
          // Map every candidate anchor href to this id so the content anchor
          // matches regardless of which form the origin server used: the actor URI
          // (Pleroma / our own posts), the reconstructed `https://<domain>/@<user>`
          // profile URL (Mastodon/Misskey), and — for a bridged Bluesky mention —
          // the `https://bsky.app/profile/<did|handle>` web-profile forms Bridgy Fed
          // uses in-content.
          anchorMap.set(normalizeActorHref(tag.href), resolved.oxyUserId);
          for (const profileHref of reconstructProfileHrefs(tag)) {
            anchorMap.set(normalizeActorHref(profileHref), resolved.oxyUserId);
          }
          for (const bridged of bridgedMentionAnchorHrefs(tag)) {
            anchorMap.set(normalizeActorHref(bridged), resolved.oxyUserId);
          }
        } catch (err) {
          logger.warn('[Federation] failed to resolve inbound mention', { error: err });
        }
      }),
    );
  }

  await addContentProfileMentions(object, { ids, localIds, anchorMap });

  return { ids: [...ids], localIds: [...localIds], anchorMap };
}

/**
 * Resolve every `Mention` tag on an inbound Note to its Oxy user id, batched (each
 * distinct actor href is resolved AT MOST once — no N+1). Fail-soft per mention: a
 * tag that fails to resolve is simply absent from the result, leaving its anchor as
 * bare text. A Note with no `Mention` tags still goes through the lookup-only
 * profile-link pass ({@link addContentProfileMentions}).
 *
 * This is the LIVE ingest path: an unknown remote actor is fetched-and-synced (a
 * `federated_actors` row is created) so a first-seen mention still links, unless
 * the post is one nobody asked for ({@link ingestMentionResolver}). For the
 * one-shot repair use {@link resolveInboundMentionsExisting}, which never fetches
 * or creates an actor.
 */
export async function resolveInboundMentions(
  object: Record<string, unknown>,
  unrequested?: UnrequestedImport,
): Promise<ResolvedInboundMentions> {
  const resolveRemote = ingestMentionResolver(unrequested);
  return buildResolvedInboundMentions(object, (tag) =>
    resolveHrefIdentity(tag.href, resolveRemote),
  );
}

/**
 * Lookup-only variant of {@link resolveInboundMentions} for the one-shot repair
 * path: resolve each mention against ALREADY-KNOWN identities only — local Oxy
 * users and EXISTING `federated_actors` rows — and NEVER fetch or create a remote
 * actor. A mentioned actor that is not already stored is SKIPPED (its anchor is
 * left as raw text), which is strictly better than minting a 0-post ghost
 * federated actor for every account a legacy post happened to mention (deleted or
 * spam Mastodon accounts that now 410 Gone included). Same
 * {@link ResolvedInboundMentions} shape and same anchor-form coverage as the live
 * path — the create-vs-lookup choice is the only difference.
 */
export async function resolveInboundMentionsExisting(
  object: Record<string, unknown>,
): Promise<ResolvedInboundMentions> {
  return buildResolvedInboundMentions(object, (tag) =>
    resolveHrefIdentity(tag.href, lookupExistingRemoteActorOxyId),
  );
}

/** Tuning for {@link resolveInboundMentionsForNotes}'s bounded remote fan-out. */
export interface BatchMentionResolveOptions {
  /** Max distinct mention actors resolved in parallel per batch. */
  concurrency: number;
  /**
   * Per-actor wall-clock budget. A remote actor fetch that exceeds it resolves to
   * "unresolved" (its anchor stays bare text) rather than stalling the batch.
   */
  perActorTimeoutMs: number;
  /** Set when nobody asked for these notes ({@link ingestMentionResolver}). */
  unrequested?: UnrequestedImport;
}

/**
 * Batched, BOUNDED variant of {@link resolveInboundMentions} for the outbox
 * backfill path, which imports a whole PAGE of Notes in one pass. Returns each
 * note's {@link ResolvedInboundMentions}, keyed by the input object reference.
 *
 * The outbox path must resolve the UNION of the page's @mentions without either
 * (a) re-resolving an actor several notes mention, or (b) fanning out one
 * UNBOUNDED remote actor fetch per mention across the page — the exact failure
 * mode that once hung a Bluesky re-ingest. So every DISTINCT mention actor across
 * all notes is resolved AT MOST once, in batches of `concurrency`, each remote
 * resolution capped by `perActorTimeoutMs`; a slow/dead/throwing actor yields
 * `null` and its anchor stays bare text instead of stalling or aborting the page.
 *
 * Like {@link resolveInboundMentions} (and unlike the repair path), a first-seen
 * mentioned actor IS fetched-and-created so its mention links, unless the notes
 * are ones nobody asked for. The per-note
 * placeholder/id assembly then runs against the shared resolution map with no
 * further TAG I/O, reusing the identical anchor-matching logic as the single-note
 * paths via {@link buildResolvedInboundMentions} — including its profile-link
 * pass, whose per-note lookups are indexed, capped by
 * {@link MAX_PROFILE_LINKS_PER_BODY}, and never a remote fetch.
 */
export async function resolveInboundMentionsForNotes(
  objects: ReadonlyArray<Record<string, unknown>>,
  options: BatchMentionResolveOptions,
): Promise<Map<Record<string, unknown>, ResolvedInboundMentions>> {
  const byNote = new Map<Record<string, unknown>, ResolvedInboundMentions>();
  if (objects.length === 0) return byNote;

  // 1. Union of DISTINCT mention actor hrefs across every note in the page —
  //    counting only each note's CAPPED tag set, so the page never spends a remote
  //    fetch on an actor the per-note assembly in step 3 is going to discard.
  const distinctHrefs = new Set<string>();
  for (const object of objects) {
    for (const tag of cappedDistinctMentionTags(object).kept) distinctHrefs.add(tag.href);
  }

  // 2. Resolve each distinct href AT MOST once (fetch-and-create) in bounded
  //    batches, each capped by the per-actor timeout. A timeout, a null, or a
  //    thrown error leaves the href unresolved — never aborts the batch.
  const resolutions = new Map<string, MentionActorResolution>();
  const hrefs = [...distinctHrefs];
  const resolveRemote = ingestMentionResolver(options.unrequested);
  const concurrency = Math.max(1, options.concurrency);
  for (let i = 0; i < hrefs.length; i += concurrency) {
    const batch = hrefs.slice(i, i + concurrency);
    const resolved = await Promise.all(
      batch.map((href) =>
        runWithTimeout(resolveHrefIdentity(href, resolveRemote), options.perActorTimeoutMs).catch(
          (err) => {
            logger.warn('[Federation] failed to resolve outbox mention', { error: err });
            return null;
          },
        ),
      ),
    );
    for (let j = 0; j < batch.length; j++) {
      const value = resolved[j];
      if (value) resolutions.set(batch[j], value);
    }
  }

  // 3. Assemble each note's placeholders/ids from the shared map — NO I/O, same
  //    anchor-matching engine as the single-note paths.
  for (const object of objects) {
    byNote.set(
      object,
      await buildResolvedInboundMentions(object, (tag) =>
        Promise.resolve(resolutions.get(tag.href) ?? null),
      ),
    );
  }
  return byNote;
}

/**
 * True when a stored body keeps an unresolved mention as a link to its source
 * profile (`[@@user@host](https://…)`) — the form a mention takes when its actor
 * could not be resolved to an identity. Pure.
 */
export function hasSourceMentionLink(text: string): boolean {
  return scanTextEntities(text, { kinds: ['mentionDisplay'] }).some((entity) =>
    /^https?:\/\//i.test(entity.value),
  );
}

/**
 * Replace every in-content mention anchor whose `href` matches a resolved mention
 * with the internal `[mention:<oxyUserId>]` placeholder. Anchors that match no
 * resolved mention (hashtag anchors, bare links, an unresolved mention) are left
 * untouched — {@link htmlToPlainText} handles those downstream. Pure.
 */
export function rewriteMentionAnchors(
  html: string,
  anchorMap: ReadonlyMap<string, string>,
): string {
  if (!html || anchorMap.size === 0) return html;
  return html.replace(MENTION_ANCHOR_REGEX, (match, href: string) => {
    const oxyUserId = anchorMap.get(normalizeActorHref(href));
    return oxyUserId ? `[mention:${oxyUserId}]` : match;
  });
}

/**
 * Return a shallow copy of an AP Note object whose HTML bodies (`content` and every
 * `contentMap` variant) have had their mention anchors rewritten to
 * `[mention:<id>]` placeholders. The original object is never mutated; when the
 * anchor map is empty the object is returned unchanged (zero cost for the common
 * no-mention case). Every body is rewritten with the SAME map so the primary body
 * and its `contentMap` counterpart stay byte-consistent for the language extractor.
 */
export function applyMentionPlaceholders(
  object: Record<string, unknown>,
  anchorMap: ReadonlyMap<string, string>,
): Record<string, unknown> {
  if (anchorMap.size === 0) return object;

  const rewritten: Record<string, unknown> = { ...object };
  if (typeof object.content === 'string') {
    rewritten.content = rewriteMentionAnchors(object.content, anchorMap);
  }

  const contentMap = getApContentMap(object);
  if (contentMap) {
    const rewrittenMap: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(contentMap)) {
      rewrittenMap[key] =
        typeof value === 'string' ? rewriteMentionAnchors(value, anchorMap) : value;
    }
    rewritten.contentMap = rewrittenMap;
  }

  return rewritten;
}

/** Where a stored federated note may be read, as {@link resolveApAudience} decides it. */
export interface ApAudience {
  visibility: PostVisibility;
  /** A `direct` note's addressees as Oxy user ids; empty for any other visibility. */
  recipients: string[];
  /** The subset of {@link recipients} who are OUR users — the ones to notify. */
  localRecipients: string[];
}

/**
 * Who a federated note is for, or `null` when it must not be stored.
 *
 * Public and followers-only notes keep the audience {@link mapApVisibility}
 * reads off their addressing. Anything else is a direct message (or a limited
 * audience of named actors): stored as `direct`, addressed to every actor in its
 * `to`/`cc` — resolved to Oxy users the way its mentions are, fetching a
 * first-seen remote actor through `resolveRemote` — and readable by nobody else.
 * A direct note that names none of our users concerns nobody here and is
 * dropped, and that is checked BEFORE any remote actor is fetched: a DM between
 * two remote people seen on an outbox page costs no lookups at all.
 *
 * The author, the public collection and the author's followers collection are
 * never recipients; any other collection simply fails to resolve to a user.
 * Bounded by {@link MAX_MENTIONS_PER_POST}, like the mentions it parallels.
 */
export async function resolveApAudience(
  note: Record<string, unknown>,
  author: { uri: string; followersUrl?: string | null },
  resolveRemote: RemoteMentionResolver = fetchOrCreateRemoteActorOxyId,
): Promise<ApAudience | null> {
  const visibility = mapApVisibility(note.to, note.cc, author.followersUrl);
  if (visibility !== PostVisibility.DIRECT) {
    return { visibility, recipients: [], localRecipients: [] };
  }
  const addressees = [...new Set(apAddressees(note.to, note.cc))]
    .filter((href) => href !== author.uri && href !== author.followersUrl)
    .slice(0, MAX_MENTIONS_PER_POST);
  if (!addressees.some((href) => ownProfileUrlHandle(href, OWN_DOMAINS) !== undefined)) {
    return null;
  }

  const resolved = await Promise.all(
    addressees.map((href) =>
      resolveHrefIdentity(href, resolveRemote).catch((err) => {
        logger.warn('[Federation] failed to resolve a direct-message addressee', { error: err });
        return null;
      }),
    ),
  );
  const recipients = new Set<string>();
  const localRecipients = new Set<string>();
  for (const entry of resolved) {
    if (!entry) continue;
    recipients.add(entry.oxyUserId);
    if (entry.isLocal) localRecipients.add(entry.oxyUserId);
  }
  if (localRecipients.size === 0) return null;
  return {
    visibility,
    recipients: [...recipients],
    localRecipients: [...localRecipients],
  };
}

/** How long ingest trusts a stored author without a followers collection before re-reading it. */
export const AUTHOR_FOLLOWERS_RECHECK_MS = 60 * 60 * 1000;

/** How {@link authorFollowersUrl} re-reads a stored author. */
export interface AuthorRefreshOptions {
  /** Re-read a row without a followers collection fetched longer ago than this. */
  recheckAfterMs?: number;
  /** The caller's memo of refreshes by author URI. */
  refreshes?: Map<string, Promise<{ followersUrl: string | undefined } | null>>;
}

/** A stored author as {@link authorFollowersUrl} reads it. */
export interface ApAudienceAuthor {
  uri: string;
  followersUrl?: string | null;
  lastFetchedAt?: Date | null;
}

/**
 * The author's followers collection, which is what tells a non-public note's
 * followers-only audience from a direct one ({@link resolveApAudience}).
 *
 * A stored row without one may simply be stale — read before the resolver
 * understood an embedded collection (`@oxy.so/federation` 2.16.0), or partial —
 * and judging a followers-only note against it drops (or hides) it as a direct
 * message to nobody. So such a row is re-read through the shared resolver
 * (`actorService.fetchRemoteActor`: domain policy, bounded fetch) when it was
 * last fetched more than `recheckAfterMs` ago and the note is not public. A
 * public note never needs it.
 *
 * `refreshes` memoizes the refresh per author for its owner (an outbox page, a
 * repair run), so a batch of one author's notes re-reads it once.
 *
 * Returns `null` when that refresh FAILED (unreachable, refused, blocked): the
 * caller then knows it lacks the author, rather than that the author has no
 * followers collection.
 */
export async function authorFollowersUrl(
  note: Record<string, unknown>,
  author: ApAudienceAuthor,
  options: AuthorRefreshOptions = {},
): Promise<{ followersUrl: string | undefined } | null> {
  const recheckAfterMs = options.recheckAfterMs ?? AUTHOR_FOLLOWERS_RECHECK_MS;
  if (author.followersUrl) return { followersUrl: author.followersUrl };
  if (mapApVisibility(note.to, note.cc) === PostVisibility.PUBLIC) {
    return { followersUrl: undefined };
  }
  const fetchedAt = author.lastFetchedAt?.getTime();
  if (fetchedAt !== undefined && Date.now() - fetchedAt < recheckAfterMs) {
    return { followersUrl: undefined };
  }
  let refresh = options.refreshes?.get(author.uri);
  if (!refresh) {
    refresh = (async () => {
      try {
        const actor = await actorService.fetchRemoteActor(author.uri);
        return actor ? { followersUrl: actor.followersUrl ?? undefined } : null;
      } catch {
        return null;
      }
    })();
    options.refreshes?.set(author.uri, refresh);
  }
  return refresh;
}

/**
 * {@link resolveApAudience} for ingest: the author's followers collection comes
 * from {@link authorFollowersUrl}, falling back to what is stored when a
 * refresh fails (the note is then judged as before).
 */
export async function resolveApAudienceFor(
  note: Record<string, unknown>,
  author: ApAudienceAuthor,
  options: AuthorRefreshOptions = {},
): Promise<ApAudience | null> {
  const followers = await authorFollowersUrl(note, author, options);
  return resolveApAudience(note, {
    uri: author.uri,
    followersUrl: followers?.followersUrl ?? author.followersUrl,
  });
}

/** {@link resolveApAudience} against already-stored actors only — never a fetch. */
export function resolveApAudienceExisting(
  note: Record<string, unknown>,
  author: { uri: string; followersUrl?: string | null },
): Promise<ApAudience | null> {
  return resolveApAudience(note, author, lookupExistingRemoteActorOxyId);
}
