/**
 * Feed language gating — the SINGLE source of truth for the reader-language
 * predicate applied to DISCOVERY candidates.
 *
 * Why this exists, in the same shape and for the same reason as {@link
 * ./feedSafety}: the language rule was previously spread across a soft ranking
 * penalty (`languageMismatchPenalty`), a per-lane `arrayOverlaps` that read a
 * DIFFERENT input (the learned `preferredLanguages`), and a tuner that was never
 * fed — and the one surface nobody wired, `popularSource`, was the whole
 * anonymous For You feed. Measured against production on 2026-09-05, that feed
 * was 48% `de` for a corpus that is 6.8% `de`: a 7x over-selection, because
 * engagement was the only axis the discovery lanes sorted on.
 *
 * SCOPE — this is deliberately NOT applied everywhere:
 *   - DISCOVERY lanes (topics / region / trending / global) and the popular
 *     fallback: FILTERED. Nobody asked for these posts, so they have to be
 *     readable to be worth a slot.
 *   - CHOSEN lanes (following / subscribed lists): NEVER filtered. A post from an
 *     account the reader deliberately followed is the reader's own business,
 *     whatever language it is in.
 *   - AFFINITY: FILTERED, despite being `trusted` to the discovery gate.
 *     `resolveAffinityAuthorIds` excludes everyone the viewer follows, so the lane
 *     is by construction "people you did not choose". Engagement vouches for an
 *     author's quality; it does not teach the reader a language.
 *   - Discover (`explore`), Videos and Media: FILTERED. Discover was exempt at
 *     first, as the open window on the whole network — but measured on production
 *     2026-09-05 the window was 56% `ja`, from misskey.io / fedibird.com posts
 *     carrying likes=0, replies=0 and only federated boosts, riding pure recency.
 *     An open window onto one language nobody asked for is not discovery.
 *
 * It is a SQL predicate rather than an in-memory filter because each discovery
 * lane is capped at 15–30 rows: filtering after the fetch shrinks the pool,
 * where filtering inside it spends the cap on posts the reader can read.
 *
 * UNITS. The reader's languages arrive as ISO 639-1 BASE subtags (`es`, not
 * `es-ES`) — `loadViewerFeedContext` normalizes once, at the boundary, so no
 * call site re-derives them. `posts.classification_languages` and
 * `posts.translated_languages` store the same base form, so each comparison is
 * a direct `&&` array overlap served by its GIN index
 * (`posts_classification_languages_gin`, `posts_translated_languages_gin`).
 *
 * TRANSLATIONS. A post translated into the reader's language is readable, so it
 * passes. Translations exist only once some reader asked for one
 * (`POST /posts/:id/translate`); this never translates anything itself.
 *
 * AUDIENCE. An author can TARGET a post at languages (`posts.audience_languages`,
 * base subtags plus `zxx` "no linguistic content" and `und` "everyone"). NULL —
 * almost every post — is untargeted and everything above holds unchanged. Set, it
 * REPLACES the text-language test, on every lane, chosen or discovered:
 *   - a reader whose languages are unknown sees it (the same fail-soft rule, and
 *     Mention Watch's `filmAudioShownTo`);
 *   - its author always sees it (not in the engagement scans, whose side table
 *     holds no author: see `readableInLanguagesSql`);
 *   - `zxx` or `und` shows it to everyone, whatever its caption is written in;
 *   - otherwise only a reader with a listed language sees it. A translation into
 *     the reader's language does NOT admit it: the author said who it is for.
 * A repost shows its original, and a quote carries its subject, so either is
 * hidden from a reader outside the audience of the post it points at
 * ({@link audienceReferencesSql}). Direct links, the author's profile and saved
 * posts never ask any of this.
 */

import {
  AUDIENCE_LANGUAGES_FOR_EVERYONE,
  MtnConfig,
  audienceIsEveryone,
  toBaseLanguages,
} from '@mention/shared-types';
import { qualified } from '@oxy.so/db';
import { and, arrayOverlaps, or, sql, type SQL } from 'drizzle-orm';
import { posts } from '../../db/schema';
import { postAuthorships } from '../../db/schema/postContent';
import { isViewersStoredPost, type AuthoredPostShape, viewersPostSql } from './feedSafety';

/**
 * The reader-language predicate for a DISCOVERY query, or `undefined` when no
 * predicate should be applied.
 *
 * Returns `undefined` — i.e. filters NOTHING — when the filter is disabled or
 * when `viewerLanguages` is empty. An empty set means the reader's languages are
 * UNKNOWN (an anonymous request with no `Accept-Language`, an account with no
 * locales, or a failed lookup), and an unknown reader must never be filtered,
 * only an unmatched one. That is the same fail-soft contract
 * `languageMismatchPenalty` already holds.
 *
 * A post with NO resolvable language does not match: an unverifiable language is
 * not a match. Measured cost is 1.9% of production (4 of 212 sampled posts) —
 * measured on `classification_languages` itself, since the scalar `language`
 * diverges from it and reads lower. What it drops is media-only/sub-12-character
 * posts plus legacy pre-port rows the language backfill has not swept.
 *
 * This was briefly an `allowUnclassified` config knob. It was not one: `MtnConfig`
 * is `as const`, so the flag's type was the literal `false` and the widening
 * branch behind it could never execute — a documented lever that was really a
 * dead branch.
 *
 * @param viewerLanguages ISO 639-1 base subtags, primary first. Already
 *   normalized by `loadViewerFeedContext`.
 */
export function viewerLanguageSql(
  viewerLanguages: readonly string[] | undefined,
  viewerId?: string,
): SQL | undefined {
  const languages = viewerLanguageFilter(viewerLanguages);
  return languages
    ? (and(
        readableInLanguagesSql(languages, viewerId),
        audienceReferencesSql(languages, viewerId),
      ) as SQL)
    : undefined;
}

/**
 * The audience gate an ENGAGEMENT scan's caller adds to its `where` when the scan
 * itself gets no reader languages (`EngagementRankScan.languages` is the
 * {@link viewerLanguageFilter} list, and the scan states the audience with it):
 * `undefined` whenever that list exists, or the reader's languages are unknown.
 */
export function audienceWithoutLanguageFilterSql(viewer: AudienceViewer): SQL | undefined {
  return viewerLanguageFilter(viewer.viewerBaseLanguages) ? undefined : audienceSql(viewer);
}

/**
 * What a DISCOVERY lane states about language as a condition: the reader-language
 * predicate ({@link viewerLanguageSql}), and when that filters nothing for a
 * reader whose languages ARE known — the discovery-language switch off — still
 * the audience gate ({@link audienceSql}). An audience is the author's choice
 * about who is shown the post, not a ranking lever, so no switch turns it off.
 * `undefined` only for a reader whose languages are unknown.
 */
export function discoveryLanguageSql(viewer: AudienceViewer): SQL | undefined {
  return viewerLanguageSql(viewer.viewerBaseLanguages, viewer.currentUserId) ?? audienceSql(viewer);
}

/**
 * The languages {@link viewerLanguageSql} filters by, or `undefined` when it
 * filters nothing (an unknown reader, or the predicate switched off). For a scan
 * that needs the list itself: `selectPostsByEngagementRank` states the same
 * predicate over `posts` AND over `post_engagement_ranks.languages`.
 */
export function viewerLanguageFilter(
  viewerLanguages: readonly string[] | undefined,
): string[] | undefined {
  // Cheapest guard first. Both branches return `undefined`, so the order is only
  // about cost: an undeclared reader (anonymous, no `Accept-Language`) is the
  // common case on the anonymous feed, and this way they never reach the env
  // parse behind the flag.
  if (!viewerLanguages || viewerLanguages.length === 0) return undefined;
  if (!MtnConfig.feed.discoveryLanguage.enabled) {
    return undefined;
  }
  return [...viewerLanguages];
}

/**
 * The reader-language predicate over `posts` for a known, non-empty list.
 *
 * Readable = written in one of the reader's languages, OR translated into one
 * (`posts.translated_languages`, kept from the post's machine renditions). A
 * Spanish-only reader sees an English post someone already translated into
 * Spanish, served in Spanish (`resolveViewerTag`). Both arms are GIN-indexed;
 * ranking applies the same rule (`readableInViewerLanguages`).
 *
 * A post TARGETED at languages (`audience_languages` set) is readable by its
 * audience alone: a reader whose languages it lists, or anyone when it lists
 * `zxx`/`und`. What its caption is written in or translated into does not count.
 *
 * `post_engagement_ranks.languages` is what its trigger derives from the same
 * three arrays (`drizzle/0241`), so `languages && readerLanguageKeys($list)`
 * holds for exactly the rows this does; a change to this rule is a change to
 * that trigger.
 */
export function readableInLanguagesSql(languages: readonly string[], viewerId?: string): SQL {
  const list = [...languages];
  const audience = audienceMatchList(list);
  // The author always sees their own TARGETED post: its author, a channel
  // post's writer, or an accepted collaborator (`viewersPostSql`; a pending
  // invitee is not one). Untargeted posts keep the rule above for them too, so
  // the first conjunct's author arms are limited to targeted posts, and each arm
  // has an index (`viewerTargetedPostArms`), so the disjunction stays
  // BitmapOr-able. Omitted by the shared caches and the engagement scans, which
  // hold no reader (see `EngagementRankScan`).
  // Two conjuncts rather than `untargeted and readable or targeted and admitted`,
  // so the first stays a plain disjunction of three GIN-indexed overlaps that a
  // BitmapOr can serve (`posts_audience_languages_gin` is the third arm). The
  // second is TRUE for every untargeted post, which the column's statistics
  // tell the planner (0240 analyzed it), so it does not skew the estimate.
  //   untargeted: (written or translated) and true  → the rule above;
  //   targeted:   (… or admitted) and admitted      → admitted alone.
  return and(
    or(
      arrayOverlaps(posts.classificationLanguages, list),
      arrayOverlaps(posts.translatedLanguages, list),
      arrayOverlaps(posts.audienceLanguages, audience),
      ...(viewerId ? viewerTargetedPostArms(viewerId) : []),
    ),
    or(
      sql`${qualified(posts.audienceLanguages)} is null`,
      arrayOverlaps(posts.audienceLanguages, audience),
      viewerId ? viewersPostSql(viewerId) : undefined,
    ),
  ) as SQL;
}

/**
 * The reader's own TARGETED posts, as disjunction arms that each have an index:
 * authored (`posts_owner_chrono_idx`), written as a channel's
 * (`posts_written_by_oxy_user_id_idx`), and collaborated on, through the
 * primary key over the reader's accepted collaborator rows
 * (`post_authorships_author_chrono_idx`; collaborations are few, where owner rows
 * are one per post an author ever wrote). The same set {@link viewersPostSql}
 * names, restricted to targeted posts.
 */
function viewerTargetedPostArms(viewerId: string): SQL[] {
  const targeted = sql`${qualified(posts.audienceLanguages)} is not null`;
  const collaborations = sql`array(
    select ${qualified(postAuthorships.postId)} from ${postAuthorships}
    where ${qualified(postAuthorships.oxyUserId)} = ${viewerId}
      and ${qualified(postAuthorships.role)} = 'collaborator'
      and ${qualified(postAuthorships.status)} = 'accepted'
  )`;
  return [
    sql`(${qualified(posts.oxyUserId)} = ${viewerId} and ${targeted})`,
    sql`(${qualified(posts.writtenByOxyUserId)} = ${viewerId} and ${targeted})`,
    sql`(${qualified(posts.id)} = any(${collaborations}) and ${targeted})`,
  ];
}

/** The base languages that admit a reader of `languages` to a targeted post: theirs, `zxx`, `und`. */
export function audienceMatchList(languages: readonly string[]): string[] {
  return [...new Set([...languages, ...AUDIENCE_LANGUAGES_FOR_EVERYONE])];
}

/**
 * The value `post_engagement_ranks.languages` holds for a post targeted at
 * everyone (`zxx`/`und`): no language tag can equal it (`drizzle/0241`).
 */
export const RANKED_EVERYONE_KEY = '*';

/**
 * The list a side-table scan overlaps `post_engagement_ranks.languages` with, so
 * that `languages && readerLanguageKeys(L)` holds exactly when
 * {@link readableInLanguagesSql}`(L)` does over `posts`: the reader's languages
 * (an untargeted post's written/translated ones, a targeted post's audience)
 * plus {@link RANKED_EVERYONE_KEY}.
 */
export function readerLanguageKeys(languages: readonly string[]): string[] {
  return [...languages, RANKED_EVERYONE_KEY];
}

/**
 * Who a feed or search is for, as the audience predicates read it.
 * `FeedEngineContext` is one.
 */
export interface AudienceViewer {
  /** ISO 639-1 base subtags; empty or absent means unknown: nothing is filtered. */
  viewerBaseLanguages?: readonly string[];
  currentUserId?: string;
}

/** The reader's languages when the audience gate applies to them, else `undefined`. */
function audienceLanguagesOf(viewer: AudienceViewer): string[] | undefined {
  const languages = viewer.viewerBaseLanguages;
  return languages && languages.length > 0 ? [...languages] : undefined;
}

/**
 * The audience gate for a CHOSEN lane (Following, lists, a profile's mentions, a
 * custom feed), where the text language never filters: a targeted post the
 * reader is outside of, or a repost/quote of one, is dropped; everything else
 * passes. `undefined` — filters nothing — for a reader whose languages are
 * unknown. Discovery lanes use {@link viewerLanguageSql}, which already states
 * the post's own audience.
 *
 * Cheap on every lane: the own-audience test is a filter `IS NULL` answers for
 * almost every row, and the reference test only probes the primary key for a
 * repost or a quote, after the cheaper conditions (Postgres orders quals by
 * cost).
 */
export function audienceSql(viewer: AudienceViewer): SQL | undefined {
  const languages = audienceLanguagesOf(viewer);
  if (!languages) return undefined;
  return and(
    ownAudienceSql(languages, viewer.currentUserId),
    audienceReferencesSql(languages, viewer.currentUserId),
  ) as SQL;
}

/** `posts` itself: untargeted, admitted, or the reader's own. */
function ownAudienceSql(languages: readonly string[], viewerId: string | undefined): SQL {
  const audience = audienceMatchList(languages);
  return or(
    sql`${qualified(posts.audienceLanguages)} is null`,
    arrayOverlaps(posts.audienceLanguages, audience),
    viewerId ? viewersPostSql(viewerId) : undefined,
  ) as SQL;
}

/**
 * A repost or quote whose original/subject is targeted away from the reader
 * (and is not the reader's own) is hidden: a repost renders its original, a quote
 * embeds its subject. One primary-key probe per repost/quote row, and none for
 * any other row.
 */
export function audienceReferencesSql(languages: readonly string[], viewerId?: string): SQL {
  const audience = audienceMatchList(languages);
  const repostOf = qualified(posts.repostOf);
  const quoteOf = qualified(posts.quoteOf);
  return sql`(
    (${repostOf} is null and ${quoteOf} is null)
    or not exists (
      select 1 from ${posts} as "audience_ref"
      where "audience_ref"."id" in (${repostOf}, ${quoteOf})
        and "audience_ref"."audience_languages" is not null
        and not ("audience_ref"."audience_languages" && ${sql.param(audience)}::text[])
        ${
          viewerId
            ? sql`and not (
                "audience_ref"."oxy_user_id" is not distinct from ${viewerId}
                or "audience_ref"."written_by_oxy_user_id" is not distinct from ${viewerId}
                or exists (
                  select 1 from ${postAuthorships}
                  where ${qualified(postAuthorships.postId)} = "audience_ref"."id"
                    and ${qualified(postAuthorships.oxyUserId)} = ${viewerId}
                    and ${qualified(postAuthorships.status)} = 'accepted'
                )
              )`
            : sql``
        }
    )
  )`;
}

/**
 * Whether an audience list admits a reader of `viewerBaseLanguages`: untargeted
 * (`null`/absent), unknown reader, `zxx`/`und`, or an overlap. The in-memory
 * twin of the own-audience half of {@link audienceSql}.
 */
export function audienceAdmits(
  audience: readonly string[] | null | undefined,
  viewerBaseLanguages: readonly string[] | undefined,
): boolean {
  if (!audience) return true;
  if (!viewerBaseLanguages || viewerBaseLanguages.length === 0) return true;
  if (audienceIsEveryone(audience)) return true;
  return audience.some((language) => viewerBaseLanguages.includes(language));
}

/**
 * Whether `viewer` may see this stored post by its own audience: admitted, or
 * theirs — author, channel writer or ACCEPTED collaborator (`isViewersStoredPost`;
 * a pending invitee is not one). Reads `authorship`, which a shell record
 * (`assembleShellRecords`) does not carry: the engine looks collaborations up for
 * those (`findAcceptedCollaborations`).
 */
export function postAudienceAdmits(
  post: AuthoredPostShape & { audienceLanguages?: readonly string[] | null },
  viewer: AudienceViewer,
): boolean {
  if (isViewersStoredPost(post, viewer.currentUserId)) return true;
  return audienceAdmits(post.audienceLanguages, viewer.viewerBaseLanguages);
}

/**
 * Whether a reader of `viewerBaseLanguages` can read the post: a language the
 * author wrote or detected, or one it has been translated into — or, for a post
 * targeted at languages, one of its audience (`zxx`/`und`: everyone). The one rule
 * behind {@link viewerLanguageSql} and the ranking signals
 * (`languageMismatchPenalty`, the personalization language boost), in memory.
 */
export function readableInViewerLanguages(
  post: {
    postClassification?: { languages?: readonly string[] | null } | null;
    translatedLanguages?: readonly string[] | null;
    audienceLanguages?: readonly string[] | null;
  },
  viewerBaseLanguages: readonly string[],
): boolean {
  // A targeted post is readable by its audience alone (see the module doc).
  if (post.audienceLanguages) {
    return audienceAdmits(post.audienceLanguages, viewerBaseLanguages);
  }
  const languages = [
    ...(post.postClassification?.languages ?? []),
    ...(post.translatedLanguages ?? []),
  ];
  return toBaseLanguages(languages).some((language) => viewerBaseLanguages.includes(language));
}

/**
 * The language keys a post is readable under, in memory, exactly as the
 * `post_engagement_ranks` trigger derives them (`drizzle/0241`): an untargeted
 * post's written and translated languages; a targeted post's audience, or
 * `[*]` ({@link RANKED_EVERYONE_KEY}) when it names `zxx`/`und`. For the
 * shared candidate hints (topic and video windows) that pre-filter a recent
 * inventory by reader language before SQL rechecks the current row.
 */
export function readableLanguageKeys(post: {
  classificationLanguages?: readonly string[] | null;
  translatedLanguages?: readonly string[] | null;
  audienceLanguages?: readonly string[] | null;
}): string[] {
  const audience = post.audienceLanguages;
  if (audience) return audienceIsEveryone(audience) ? [RANKED_EVERYONE_KEY] : [...audience];
  return [...(post.classificationLanguages ?? []), ...(post.translatedLanguages ?? [])];
}

/** Whether {@link readableLanguageKeys} admit a reader of `languages`. */
export function languageKeysAdmit(keys: readonly string[], languages: readonly string[]): boolean {
  return (
    keys.includes(RANKED_EVERYONE_KEY) || languages.some((language) => keys.includes(language))
  );
}
