import { resolvePageLimit } from '@oxy.so/utils/paging';
import { stripHandlePrefix } from '@mention/shared-types/handle';
import { respondWithApiError } from '../utils/error';
import express, { type Response } from 'express';
import { and, arrayContains, eq, exists, gte, lte, sql, type SQL } from 'drizzle-orm';
import { getDb } from '../db/postgres';
import { QUERY_CANCELED, sqlStateOf } from '@oxy.so/db';
import { posts } from '../db/schema/posts';
import { postAuthorships, postMentions } from '../db/schema/postContent';
import { findPostSearchPage, findPostSearchPageByViews } from '../services/search/postSearch';
import { postSearchText } from '../services/search/cashtagSearch';
import {
  VideoSearchFilterError,
  decodeViewsCursor,
  encodeViewsCursor,
  parseVideoSearchFilters,
  videoSearchConditions,
  searchMediaMatch,
  viewsKeyset,
  type VideoSearchFilters,
  type ViewsAnchor,
} from '../services/search/videoSearchFilters';
import { relevantSearchResults, searchSubject } from '../services/search/relevance';
import { orderSearchPage } from '../services/quality/consume/search';
import { collectReadable } from '../services/webshell/readablePage';
import { logger } from '../utils/logger';
import { postHydrationService } from '../services/posts/PostHydrationService';
import { hydrationOptionsFor } from '../utils/hydrationOptions';
import { createScopedOxyClient } from '../utils/oxyHelpers';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import { config } from '../config';
import { getRuntimeOxyClient } from '../runtime/oxyClient';
import { PostVisibility, SEARCH_OVERVIEW_LANE_LIMIT } from '@mention/shared-types';
import { chronoKeyset, decodeChronoCursor, encodeChronoCursor } from '../utils/chronoCursor';
import { scanTextEntities } from '@mention/shared-types/textEntities';
import { isAbsoluteHttpUrl } from '../connectors/shared/url';
import { discoverySafeSql, showsSensitivePost, viewersPostSql } from '../mtn/feed/feedSafety';
import { audienceSql } from '../mtn/feed/feedLanguage';
import { resolveViewerBaseLanguages } from '../mtn/feed/feedContext';
import {
  loadViewerLanguages,
  readerLanguageTags,
  requestLanguageCandidates,
} from '../utils/viewerLanguage';
import { notCollapsedCrosspostSql } from '../utils/feedQueryBuilder';
import {
  loadMuteWords,
  loadShowSensitiveContent,
} from '../services/moderation/safety/viewerSafety';
import {
  NO_FOLLOWED_AUTHORS,
  compileMuteWords,
  isMutedSubject,
} from '../services/moderation/safety/muteWordMatcher';
import { loadFollowedAuthorIds } from '../services/feed/viewerFollowGraph';
import { resolveViewerPrivacyAndGraph } from '../utils/privacyHelpers';
import { searchRateLimiter } from '../middleware/security';

const router = express.Router();

if (config.runtime.isProduction) {
  router.use(searchRateLimiter);
}

/** Search result page size. */
const DEFAULT_SEARCH_LIMIT = 20;

/** One candidate row of a posts search. */
type SearchRow = Awaited<ReturnType<typeof findPostSearchPage>>[number];
/**
 * Is this query nothing but a handle — `@alice`, `@alice@x.com`?
 *
 * Decided with the SHARED entity scanner rather than a regex written here, so
 * "what is a handle" has one definition across the composer, the renderer, the
 * bio qualifier and this route. The test is structural: exactly one entity, of a
 * handle kind, spanning the entire trimmed query.
 */
function isHandleOnlyQuery(query: string): boolean {
  const trimmed = query.trim();
  if (!trimmed.startsWith('@')) return false;
  const [entity, ...rest] = scanTextEntities(trimmed);
  return (
    rest.length === 0 &&
    entity !== undefined &&
    (entity.kind === 'federatedHandle' || entity.kind === 'bareHandle') &&
    entity.start === 0 &&
    entity.end === trimmed.length
  );
}

const MAX_SEARCH_LIMIT = 100;
/**
 * Parse search operators from query string.
 * Supported operators:
 *   from:username    - filter posts by author username (`from:me` = the viewer)
 *   to:username      - filter posts mentioning a user (`to:me` = the viewer)
 *   since:YYYY-MM-DD - posts after date
 *   until:YYYY-MM-DD - posts before date
 *   has:media        - posts with media attachments
 *   has:links        - posts with links
 *   min_likes:N      - minimum likes count
 *   min_reposts:N    - minimum reposts count (`min_boosts` is a deprecated alias)
 *
 * Returns the remaining text query and the extracted operators. This function is
 * PURE and viewer-less: the `me` alias is a property of the request, so it is
 * resolved at the use site (see {@link resolveOperatorUserId}), not here.
 */
interface ParsedOperators {
  textQuery: string;
  from?: string;
  to?: string;
  since?: string;
  until?: string;
  hasMedia?: boolean;
  hasLinks?: boolean;
  minLikes?: number;
  minReposts?: number;
}

function parseSearchOperators(raw: string): ParsedOperators {
  const result: ParsedOperators = { textQuery: '' };

  // Match operator:value patterns (value can be quoted or unquoted)
  const operatorRegex =
    /\b(from|to|since|until|has|min_likes|min_reposts|min_boosts):("[^"]*"|[^\s]+)/gi;
  let remaining = raw;

  let match: RegExpExecArray | null;
  while ((match = operatorRegex.exec(raw)) !== null) {
    const key = match[1].toLowerCase();
    // Strip surrounding quotes if present
    const value = match[2].replace(/^"|"$/g, '');

    switch (key) {
      case 'from':
        result.from = stripHandlePrefix(value);
        break;
      case 'to':
        result.to = stripHandlePrefix(value);
        break;
      case 'since':
        if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
          result.since = value;
        }
        break;
      case 'until':
        if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
          result.until = value;
        }
        break;
      case 'has':
        if (value === 'media') result.hasMedia = true;
        if (value === 'links') result.hasLinks = true;
        break;
      case 'min_likes': {
        const n = parseInt(value, 10);
        if (!isNaN(n) && n >= 0) result.minLikes = n;
        break;
      }
      case 'min_reposts':
      case 'min_boosts': {
        const n = parseInt(value, 10);
        if (!isNaN(n) && n >= 0) result.minReposts = n;
        break;
      }
    }

    // Remove the matched operator from the remaining text
    remaining = remaining.replace(match[0], '');
  }

  result.textQuery = remaining.replace(/\s+/g, ' ').trim();
  return result;
}

/**
 * Resolve a `from:` / `to:` operand to an Oxy user id, or `undefined` when it
 * names nobody this request can search for.
 *
 * `me` means the viewer. The alias is genuinely ambiguous — a real Oxy account
 * could be named `me` — and it is resolved in favour of the VIEWER, the same
 * call Twitter and Bluesky make: an account literally named `me` is still
 * reachable by any other search, while "my own posts" has no other spelling.
 * Resolving it locally also skips the Oxy round trip entirely.
 *
 * An anonymous viewer has no `me`, so the operator resolves to nobody — the same
 * terminal state as an unknown username, which the caller turns into an empty
 * result set rather than silently dropping the filter (a dropped filter would
 * answer a DIFFERENT question than the one asked).
 */
async function resolveOperatorUserId(
  operand: string,
  currentUserId: string | undefined,
): Promise<string | undefined> {
  if (operand.toLowerCase() === 'me') return currentUserId;
  try {
    const profile = await getRuntimeOxyClient().users.byUsername(operand.toLowerCase());
    return profile?.id ? String(profile.id) : undefined;
  } catch {
    return undefined;
  }
}

router.get('/', async (req: AuthRequest, res: Response) => {
  try {
    const {
      query,
      type = 'all',
      dateFrom,
      dateTo,
      minLikes,
      minBoosts: legacyMinReposts,
      minReposts: minRepostsParam,
      mediaType,
      hasMedia,
      language,
      cursor,
    } = req.query;

    const currentUserId = req.user?.id;
    const results: { posts: unknown[]; hasMore?: boolean; nextCursor?: string } = { posts: [] };

    // Duration, upload date, sort and orientation (`services/search/videoSearchFilters.ts`).
    let videoFilters: VideoSearchFilters;
    try {
      videoFilters = parseVideoSearchFilters(req.query);
    } catch (error) {
      if (error instanceof VideoSearchFilterError) {
        return res.status(400).json({ message: error.message });
      }
      throw error;
    }
    const byViews = videoFilters.sort === 'views';

    if (type === 'all' || type === 'posts') {
      // Parse search operators from query string
      const rawQuery = typeof query === 'string' ? query.trim() : '';
      const operators = parseSearchOperators(rawQuery);

      /**
       * A PASTED URL IS NOT A TEXT QUERY, and the reason matters to whoever
       * touches this next.
       *
       * It started as a performance defence. A tokenising text index makes a
       * multi-term search an OR, so `https://x.com/thinkymachines`
       * became roughly `https OR x.com OR thinkymachines`, `https` alone
       * appeared in a large share of every post ever written, and sorting by
       * `createdAt` rather than by text score forced the engine to collect EVERY
       * match before ordering — blowing through `config.search.maxTimeMS` at an
       * observed 3017/3036/3119/3078 ms against a 3000 ms cap. A typed-alone
       * handle failed the same way: `@betomoedano@x.com` tokenised to roughly
       * `betomoedano OR x OR com`, and `com` matched most of the collection.
       *
       * NEITHER failure mode exists here, measured on this schema's own
       * `english` configuration:
       *
       *   websearch_to_tsquery('https://x.com/thinkymachines')
       *     => 'https' & '/x.com/thinkymachines'     -- AND, not OR
       *   to_tsvector('see https://example.org/a and text')
       *     => '/a' 'example.org' 'example.org/a' 'see' 'text'
       *                                             -- no bare 'https' lexeme
       *   websearch_to_tsquery('@betomoedano@x.com')
       *     => 'betomoedano@x.com'                  -- ONE email token
       *
       * The parser folds the scheme into the url token, so a document carrying
       * a URL does not carry `https` as a lexeme at all, and the AND makes the
       * query demand one. Both examples match nothing, through the GIN index,
       * in no time.
       *
       * What survives untouched is the half that was never about cost: somebody
       * pasting a profile URL is naming an ACCOUNT, and the people lane answers
       * that (`federatedUsernameFromUpstreamUrl`, the bridge resolution lane).
       * The posts lane has nothing to say about it.
       *
       * So the branch stays, and its job here is to make the empty answer
       * INTENTIONAL rather than incidental. Postgres happens to agree with it
       * today only because `websearch_to_tsquery` ANDs; a later move to
       * `plainto_tsquery`, an added `or`, or a different text-search
       * configuration would turn that silent agreement back into noise with
       * nothing to catch it.
       *
       * ALONE is the condition, and it is doing real work: `@alice what did you
       * think` is a sentence about somebody and stays an ordinary text search.
       * Only a query that is nothing but a handle short-circuits, and posts
       * MENTIONING an account already have their own operator, `to:`.
       */
      if (isAbsoluteHttpUrl(operators.textQuery) || isHandleOnlyQuery(operators.textQuery)) {
        res.json({ posts: [], hasMore: false });
        return;
      }
      // The text match itself — the GIN-indexed `search_vector` on the
      // renditions, bounded by time windows newest first — is applied by
      // `findPostSearchPage` below. See `services/search/postSearch.ts`.

      // The viewer's safety rules. Search is a DISCOVERY surface, so it is subject to
      // the same two per-user gates every feed applies — the sensitive/NSFW opt-in and
      // the viewer's muted words. Both loaders short-circuit for an anonymous viewer
      // (no opt-in, no mutes) and soft-fail to their safe default.
      // The `from:`/`to:` operator lookups need nothing from the rules, so all
      // four reads share one round trip.
      const [showSensitiveContent, muteWords, authorId, mentionedId, accountLanguages] =
        await Promise.all([
          loadShowSensitiveContent(currentUserId),
          loadMuteWords(currentUserId),
          operators.from ? resolveOperatorUserId(operators.from, currentUserId) : undefined,
          operators.to ? resolveOperatorUserId(operators.to, currentUserId) : undefined,
          // The reader's languages, on the feed's rungs: account locales, else
          // `?langs=`, `?lang=`, `Accept-Language`. Soft-fails to `[]` (unknown).
          loadViewerLanguages(currentUserId, createScopedOxyClient(req)),
        ]);
      const viewerBaseLanguages = resolveViewerBaseLanguages(
        accountLanguages,
        readerLanguageTags(requestLanguageCandidates(req)),
      );
      const compiledMuteWords = compileMuteWords(muteWords);

      // Build query with filters
      const conditions: SQL[] = [
        eq(posts.visibility, PostVisibility.PUBLIC),
        eq(posts.status, 'published'),
        notCollapsedCrosspostSql(),
      ];
      // Sensitive/NSFW exclusion happens in the QUERY (not post-hoc) so a safe-mode
      // viewer's page is filled with results they can actually see. Same clause the
      // ranked/discovery feeds use — `mtn/feed/feedSafety` is the one definition of
      // "sensitive", never re-implemented here.
      // Their own posts are never among what is excluded.
      if (!showSensitiveContent) {
        const safe = discoverySafeSql();
        conditions.push(currentUserId ? sql`(${safe} or ${viewersPostSql(currentUserId)})` : safe);
      }
      // A post targeted at languages the reader does not read, or a repost or
      // quote of one, is not a search result for them (`feedLanguage.ts`).
      // Inside the LIMIT, like the safety gate above. Unknown languages: none.
      const audience = audienceSql({ viewerBaseLanguages, currentUserId });
      if (audience) conditions.push(audience);

      // --- Operator-based filters ---

      // from:username — posts AUTHORED by that user (`from:me` = the viewer).
      if (operators.from) {
        if (!authorId) {
          // Nobody to search for (unknown username, or `me` with no session).
          res.json({ posts: [], hasMore: false });
          return;
        }
        conditions.push(
          exists(
            getDb()
              .select({ one: sql`1` })
              .from(postAuthorships)
              .where(
                and(
                  eq(postAuthorships.postId, posts.id),
                  eq(postAuthorships.oxyUserId, authorId),
                  eq(postAuthorships.status, 'accepted'),
                ),
              ),
          ) as SQL,
        );
      }

      // to:username — posts MENTIONING that user (`to:me` = the viewer).
      // `mentions` holds oxyUserIds and is indexed twice (plain, plus the
      // compound `{mentions, createdAt}` that also serves this query's sort), so
      // containment is an index lookup rather than a scan. The scalar matches any
      // post mentioning them.
      if (operators.to) {
        if (!mentionedId) {
          res.json({ posts: [], hasMore: false });
          return;
        }
        conditions.push(
          exists(
            getDb()
              .select({ one: sql`1` })
              .from(postMentions)
              .where(
                and(eq(postMentions.postId, posts.id), eq(postMentions.oxyUserId, mentionedId)),
              ),
          ) as SQL,
        );
      }

      // since: / until: operators
      const effectiveDateFrom =
        operators.since || (typeof dateFrom === 'string' ? dateFrom : undefined);
      const effectiveDateTo = operators.until || (typeof dateTo === 'string' ? dateTo : undefined);

      if (effectiveDateFrom || effectiveDateTo) {
        const dateBounds: SQL[] = [];
        let fromDate: Date | undefined;
        let toDate: Date | undefined;

        if (effectiveDateFrom) {
          fromDate = new Date(effectiveDateFrom);
          if (isNaN(fromDate.getTime())) {
            return res.status(400).json({ message: 'Invalid dateFrom format' });
          }
          dateBounds.push(gte(posts.createdAt, fromDate));
        }
        if (effectiveDateTo) {
          toDate = new Date(effectiveDateTo);
          if (isNaN(toDate.getTime())) {
            return res.status(400).json({ message: 'Invalid dateTo format' });
          }
          dateBounds.push(lte(posts.createdAt, toDate));
        }

        // Validate date range span
        if (fromDate && toDate) {
          const maxRangeMs = config.search.maxDateRangeDays * 24 * 60 * 60 * 1000;
          if (toDate.getTime() - fromDate.getTime() > maxRangeMs) {
            return res.status(400).json({
              message: `Date range cannot exceed ${config.search.maxDateRangeDays} days`,
            });
          }
          if (toDate < fromDate) {
            return res.status(400).json({ message: 'dateTo must be after dateFrom' });
          }
        }

        // Only attach the date filter when at least one valid bound was parsed.
        conditions.push(...dateBounds);
      }

      // Engagement filters - operators take precedence over query params
      const effectiveMinLikes =
        operators.minLikes ?? (typeof minLikes === 'string' ? parseInt(minLikes, 10) : undefined);
      if (effectiveMinLikes !== undefined && !isNaN(effectiveMinLikes) && effectiveMinLikes >= 0) {
        conditions.push(gte(posts.statsLikesCount, effectiveMinLikes));
      }

      const effectiveMinReposts =
        operators.minReposts ??
        (typeof (minRepostsParam ?? legacyMinReposts) === 'string'
          ? parseInt((minRepostsParam ?? legacyMinReposts) as string, 10)
          : undefined);
      if (
        effectiveMinReposts !== undefined &&
        !isNaN(effectiveMinReposts) &&
        effectiveMinReposts >= 0
      ) {
        conditions.push(gte(posts.statsRepostsCount, effectiveMinReposts));
      }

      // Media filters - operators take precedence
      const textSearch = Boolean(operators.textQuery);
      const specificVideo = Boolean(videoFilters.duration || videoFilters.orientation);
      const kind =
        mediaType === 'image' || mediaType === 'video' || mediaType === 'gif'
          ? mediaType
          : undefined;
      const requiresMedia = Boolean(
        kind || specificVideo || operators.hasMedia || hasMedia === 'true',
      );
      if (kind && !(specificVideo && kind === 'video')) {
        conditions.push(searchMediaMatch(textSearch, kind));
      } else if (!kind && !specificVideo && requiresMedia) {
        conditions.push(searchMediaMatch(textSearch));
      }

      // has:links operator - match URLs in post text
      if (operators.hasLinks) {
        conditions.push(eq(posts.hasLinks, true));
      }

      conditions.push(...videoSearchConditions(videoFilters, new Date(), textSearch));

      // Language filter — match the canonical multi-language array (multikey
      // index). The scalar matches any post whose `postClassification.languages` contains it.
      if (language && typeof language === 'string') {
        conditions.push(arrayContains(posts.classificationLanguages, [language]));
      }

      // Cursor-based pagination. The keyset matches the `(created_at DESC, id
      // DESC)` sort below exactly; the id bound is a plain `text` comparison.
      // `sort=views` pages on `(views, id)` with its own cursor; every other sort on `(createdAt, id)`.
      let requestCursor: { createdAt: Date; id: string } | undefined;
      let requestViewsCursor: ViewsAnchor | undefined;
      if (cursor !== undefined) {
        if (byViews) {
          requestViewsCursor = typeof cursor === 'string' ? decodeViewsCursor(cursor) : undefined;
          if (!requestViewsCursor) {
            return res.status(400).json({ message: 'Invalid search cursor' });
          }
        } else {
          const decodedCursor = typeof cursor === 'string' ? decodeChronoCursor(cursor) : undefined;
          if (!decodedCursor) {
            return res.status(400).json({ message: 'Invalid search cursor' });
          }
          requestCursor = decodedCursor;
        }
      }
      // Validate and normalize limit (max 100)
      const limitNum = resolvePageLimit(req.query.limit, {
        fallback: DEFAULT_SEARCH_LIMIT,
        max: MAX_SEARCH_LIMIT,
      });

      // Newest first through `chronoOrderBy()`, never a bare `desc()` — see
      // `CursorBuilder.ts`: drizzle emits `.desc()` in INDEX DDL as
      // `DESC NULLS LAST` while a query's `desc()` means `NULLS FIRST`, so the
      // bare spelling matches none of the chronological indexes on `posts`.
      // Planned per search, not from a cached generic plan, and a text match is
      // read one time window at a time — the reasons, and the measurements, are
      // in `services/search/postSearch.ts`.
      // A cashtag's alias alone (`#FairCoin`) is that cashtag's search: its posts under every alias, never the bare word.
      const searchText = operators.textQuery ? postSearchText(operators.textQuery) : undefined;
      // The All tab has no cursor. Its small response can draw from a
      // wider pool without changing the page boundaries of Posts or Videos.
      const preview =
        req.query.preview === 'true' && cursor === undefined && videoFilters.sort === 'relevance';
      const topicPreview =
        preview &&
        !requiresMedia &&
        rawQuery === operators.textQuery &&
        Boolean(searchSubject(rawQuery));
      const fetchAfter = (last: SearchRow | undefined, size: number) => {
        if (byViews) {
          const viewsAnchor = last
            ? { views: last.stats.viewsCount, id: last.id }
            : requestViewsCursor;
          return findPostSearchPageByViews(
            and(...conditions, ...(viewsAnchor ? [viewsKeyset(viewsAnchor)] : [])),
            size,
            searchText,
          );
        }
        const anchor = last ?? requestCursor;
        return findPostSearchPage(
          and(...conditions, ...(anchor ? [chronoKeyset(posts, anchor)] : [])),
          size,
          searchText
            ? { ...searchText, requiresMedia, topicPreview, newest: anchor?.createdAt }
            : undefined,
        );
      };

      // Hydrate posts with viewer-scoped state and embedded quoted/boost
      // originals. Pass the request's oxyClient so viewer-scoped fields
      // (privacy, interactions, viewerState) resolve, and maxDepth:1 so quoted
      // posts and boost originals are embedded (a maxDepth:0 boost renders
      // blank). Mirrors the profile/posts.controller hydration path.
      //
      // `includeFullArticleBody: false` matches the feed's own choice (full
      // article bodies aren't needed in a result card) — but `includeFullMetadata`
      // stays at its default (`true`): the mute-word filter below reads
      // `post.metadata?.hashtags`, which `includeFullMetadata: false` would drop
      // entirely, silently disabling muted-hashtag filtering in search.
      const scopedOxyClient = createScopedOxyClient(req);
      // Start on the first non-empty batch, and reuse the same authoritative
      // viewer context across follow-up batches and the mute-word filter.
      let viewerRelations: ReturnType<typeof resolveViewerPrivacyAndGraph> | undefined;
      const loadViewerRelations = () => {
        viewerRelations ??= resolveViewerPrivacyAndGraph(currentUserId, scopedOxyClient);
        return viewerRelations;
      };
      let followedAuthors: Promise<ReadonlySet<string>> | undefined;
      const hydrate = async (rows: SearchRow[]) => {
        if (rows.length === 0) return [];
        if (compiledMuteWords?.needsFollowState) {
          followedAuthors ??= loadFollowedAuthorIds(
            currentUserId,
            scopedOxyClient,
            loadViewerRelations().then((context) => context?.viewerGraph.followingIds ?? []),
          );
        }
        const [hydrated, followedAuthorIds] = await Promise.all([
          postHydrationService.hydratePosts(rows, {
            ...hydrationOptionsFor(req, scopedOxyClient),
            loadViewerRelations,
            maxDepth: 1,
            includeLinkMetadata: true,
            includeFullArticleBody: false,
          }),
          followedAuthors ?? NO_FOLLOWED_AUTHORS,
        ]);
        // Muted words are matched on the HYDRATED post — the rendition and
        // canonical hashtags the viewer would actually be shown — which is
        // exactly what the feed tuner matches, so a muted word means the same
        // thing on both surfaces.
        return hydrated.filter(
          (post) =>
            // The query above reads each row's own flags; a quote's or a boost's
            // embedded post is only known once hydrated.
            (showSensitiveContent || !showsSensitivePost(post, { viewerId: currentUserId })) &&
            !isMutedSubject(
              compiledMuteWords,
              {
                text: post.content?.text,
                hashtags: post.metadata?.hashtags,
                authorId: post.user?.id,
              },
              followedAuthorIds,
            ),
        );
      };

      // The page, `hasMore` and the cursor describe READABLE posts only — see
      // `services/webshell/readablePage.ts`. Taken from the raw rows, they answered
      // "does a hidden post match this query" (`from:` a private profile, a
      // keyword, `limit=1`) and the cursor carried the hidden row's id.
      const entries = await collectReadable({
        want: preview ? DEFAULT_SEARCH_LIMIT : limitNum + 1,
        // A preview never pages or refills with increasingly old results.
        scanBudget: preview ? DEFAULT_SEARCH_LIMIT : undefined,
        fetchAfter,
        hydrate,
      });
      const hasMoreResults = !preview && entries.length > limitNum;
      const page = preview ? entries : entries.slice(0, limitNum);
      const anchor = hasMoreResults ? page[page.length - 1]?.row : undefined;
      // After the cursor is chosen: this only reorders the page, never trims it. `date` and
      // `views` promise an exact order, so only `relevance` (the default) is reordered.
      const items = page.map((entry) => entry.item);
      results.posts =
        videoFilters.sort === 'relevance'
          ? [
              ...(await orderSearchPage(
                relevantSearchResults(items, operators, topicPreview ? 'preview' : 'page'),
                operators,
                {
                  id: currentUserId,
                  oxyClient: scopedOxyClient,
                },
              )),
            ]
          : items;
      if (preview) {
        results.posts = results.posts.slice(0, Math.min(SEARCH_OVERVIEW_LANE_LIMIT, limitNum));
      }
      results.hasMore = hasMoreResults;
      results.nextCursor = anchor
        ? byViews
          ? encodeViewsCursor({ views: anchor.stats.viewsCount, id: anchor.id })
          : encodeChronoCursor(anchor.createdAt, anchor.id)
        : undefined;
    }

    res.json(results);
  } catch (error) {
    if (respondWithApiError(res, error)) return;
    // A query that ran out of time is a CAPACITY answer, not a fault. It was
    // reaching the client as a 500, which reads as "the server is broken" and
    // hides the real one behind the same status as a genuine crash. 503 says
    // what happened and is retryable.
    //
    // The log previously carried `errorName` ALONE — so the production incident
    // this branch was diagnosed from showed the error class name and nothing else:
    // no code, no message, nothing that named the query or the limit. Diagnosing
    // it needed the source and a stopwatch against the cap. Carry the SQLSTATE
    // and the message so the next one is readable from the logs.
    //
    // Read through `sqlStateOf`, never `error.code`: drizzle re-wraps the driver
    // error and the SQLSTATE lives on `cause`, so the direct read this replaces
    // matched nothing — it tested for a code Postgres does not produce, which
    // made the 503 branch unreachable and every timed-out search a 500.
    const sqlState = sqlStateOf(error);
    const isTimeout = sqlState === QUERY_CANCELED;
    logger.error('Search request failed', {
      errorName: error instanceof Error ? error.name : 'UnknownError',
      sqlState,
      reason: error instanceof Error ? error.message : 'unknown',
      timedOut: isTimeout,
    });
    res.status(isTimeout ? 503 : 500).json({
      message: isTimeout ? 'Search timed out' : 'Error performing search',
    });
  }
});

export default router;
