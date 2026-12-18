import { parseHomiioCaseUrl } from '@mention/shared-types/homiio';
import type { ClarityDocument } from '@mention/shared-types';
import { ownProfileUrlHandle } from '@mention/shared-types/profileUrls';

import { createHash } from 'node:crypto';
import { config } from '../config';
import { createCache } from './cache';
import { getClarityClient } from './clarityClient';
import { extractUrls } from './extractUrls';
import { logger } from './logger';
import { networkUrlOf } from './federation/mirrorTransports';

/**
 * The one place Mention turns a body's links into Clarity documents. Every
 * surface that shows a link card reads through here: post hydration, the
 * pending-documents follow-up (`POST /posts/documents`) and the composer
 * (`POST /posts/link-previews`). The app never talks to Clarity itself; it asks this
 * backend, which calls Clarity with the service's own credentials.
 */

/**
 * The hosts whose `/@alice` URLs name a user in OUR namespace.
 *
 * These must be the same hosts the app recognises
 * (`main:packages/frontend/utils/ownProfileLinks.ts`, which derives its list from the
 * app's `WEB_BASE_URL` and is shared by the reader's linkifier and the composer's
 * mention summary), because the decisions are halves of one behaviour: the
 * renderer turns such a URL into a mention, and {@link previewableUrls} withholds
 * the preview card that would otherwise sit under it. If the lists disagree the
 * reader sees the mismatch — a mention with a redundant card, or a link that lost
 * its card for no visible reason.
 *
 * The federation domain rather than `FRONTEND_URL`: they agree in production,
 * but `FRONTEND_URL` is a CORS origin and is `http://localhost:8110` in
 * development, where the app's own base URL is not. `ACTOR_DOMAIN` defaults to
 * the same value and is only distinct when actor URIs are served elsewhere. Read
 * from `config` (the same values `connectors/activitypub/constants` exports) so a
 * link-card helper does not reach into the ActivityPub connector.
 *
 * Plus every web host (`config.web.hosts`: `MENTION_WEB_ORIGIN` and its aliases,
 * mention.earth and mention.org on the public instance), the same hosts the app
 * adds from `WEB_ALIAS_HOSTS`: a profile served on mention.org is ours too
 * (docs/mention-org-domain-move.md).
 */
const OWN_PROFILE_HOSTS: readonly string[] = [
  ...new Set(
    [config.federation.domain, config.federation.actorDomain, ...config.web.hosts].filter(
      (host): host is string => Boolean(host),
    ),
  ),
];

/**
 * True when a URL names a profile on this instance — the URLs the reader is
 * shown a MENTION for rather than a link.
 *
 * The same `ownProfileUrlHandle` the linkifier decides with, so the two cannot
 * drift into disagreeing about a URL. Purely syntactic, so this costs a `URL`
 * parse per extracted link and no I/O.
 */
export function isOwnProfileLink(url: string): boolean {
  return ownProfileUrlHandle(url, OWN_PROFILE_HOSTS) !== undefined;
}

/**
 * The links in a body that get a card, in text order.
 *
 * {@link extractUrls} applies the `MAX_POST_DOCUMENTS` cap BEFORE the profile
 * filter, so a body carrying more than that many links, one of which is a profile
 * link, renders one card fewer instead of promoting the next link into the freed
 * slot. Moving the filter ahead of the cap would mean teaching a generally-named
 * URL extractor about profile links, which is a worse trade for a case that needs
 * five links in one body to reach.
 */
export function previewableUrls(text: string, isQuoted?: (url: string) => boolean): string[] {
  return extractUrls(text, undefined, isQuoted).filter(
    (url) => !isOwnProfileLink(url) && parseHomiioCaseUrl(url) === null,
  );
}

/**
 * The links a POST gets cards for, in card order: the link a federated `Page`
 * is about (`content.linkUrl`, which its title links to) first, then the links
 * in the body. The one answer for the ingest warm and for hydration.
 */
export function postPreviewableUrls(
  content: { linkUrl?: string } | null | undefined,
  text: string | null | undefined,
  isQuoted?: (url: string) => boolean,
): string[] {
  return [
    ...new Set([
      ...previewableUrls(content?.linkUrl ?? '', isQuoted),
      ...previewableUrls(text ?? '', isQuoted),
    ]),
  ];
}

/**
 * The URLs that name a quoted post: its federation URL and AP id, the upstream
 * spelling of each when it is a mirror's, and our own `/p/<id>` page. A quote
 * embed already shows that post, so a link to it in the body must not also get a
 * card. A federated note often ends with exactly that link (X, Mastodon `RE:`).
 */
export function quotedPostUrls(
  quoted:
    | { id?: string; federation?: { url?: string; activityId?: string } | null }
    | null
    | undefined,
): string[] {
  if (!quoted) return [];
  const urls = [quoted.federation?.url, quoted.federation?.activityId].filter(
    (url): url is string => typeof url === 'string' && url.length > 0,
  );
  const out = new Set<string>();
  for (const url of urls) {
    out.add(url);
    const upstream = networkUrlOf(url);
    if (upstream) out.add(upstream);
  }
  if (quoted.id && config.frontendUrl) out.add(`${config.frontendUrl}/p/${quoted.id}`);
  return [...out];
}

/** Whether a URL names the quoted post (compared as parsed hrefs, fragment and trailing slash dropped). */
export function quotedPostUrlMatcher(quotedUrls: readonly string[]): (url: string) => boolean {
  const key = (url: string) => {
    try {
      const parsed = new URL(url);
      parsed.hash = '';
      return parsed.href.replace(/\/$/, '');
    } catch {
      return url;
    }
  };
  const quoted = new Set(quotedUrls.map(key));
  return (url) => quoted.has(key(url));
}

/**
 * Clarity statuses that mean "still working on it": asking again later can
 * produce a document. `blocked`, `failed` and `removed` are final, so a URL in
 * one of those states is never reported as pending and nobody retries it.
 */
const IN_PROGRESS_STATUSES: ReadonlySet<string> = new Set([
  'queued',
  // Admission is temporary; keep warming this URL when crawl capacity frees.
  'throttled',
  'discovered',
  'fetching',
  'extracted',
]);

export interface ResolvedClarityDocuments {
  /** Requested URL → its document, for every URL Clarity has one for. */
  documents: Map<string, ClarityDocument>;
  /** URLs still indexing, including any with a provisional URL-only title. */
  pending: Set<string>;
}

/**
 * A document with only the images Clarity itself serves.
 *
 * A reader's device must never load a link card's image or favicon from the
 * linked site: that tells the site who read what, and loads whatever it chooses
 * to serve. Clarity hands out its own copies (`/images/...`, `/favicons/...` on
 * its API origin), so any image URL on another origin is dropped here rather
 * than passed on — the card shows without that image instead of hotlinking it.
 * This is the one door every card goes through (hydration, the pending-card
 * follow-up and the composer), so no other code path can leak an origin URL.
 *
 * The extracted article body (`content`) is dropped here too. A card shows a
 * title, a description and an image; no client reads the body. It was riding
 * along in every feed, profile, post and search response that carried a link —
 * measured on production's `for_you` page: 17 KB of one article's text in one
 * row, 26.6 KB of 89 KB across the page, half the compressed response
 * (22.6 → 11.7 KB gzip) — and was persisted with the row in the app's caches.
 */
export function clarityHostedDocument(document: ClarityDocument): ClarityDocument {
  const { imageUrl, faviconUrl, content: _content, ...rest } = document;
  return {
    ...rest,
    ...(isClarityAssetUrl(imageUrl) ? { imageUrl } : {}),
    ...(isClarityAssetUrl(faviconUrl) ? { faviconUrl } : {}),
  };
}

function isClarityAssetUrl(value: string | undefined): value is string {
  if (!value) return false;
  try {
    return new URL(value).origin === new URL(config.clarityApiUrl).origin;
  } catch {
    return false;
  }
}

/**
 * Resolved documents by URL, shared by every caller of
 * {@link resolveClarityDocuments}. Every hydrated read that carries a link asked
 * Clarity again for a document it had already resolved; a resolved card does not
 * change within minutes, so it is served from here for that long. A confirmed
 * refusal or removal is shared for only one minute of Clarity's cooldown.
 * A URL-derived title can outlive that minute as display evidence only.
 * Never cache pending work, unconfirmed failures or post-specific fallbacks.
 */
const documentCache = createCache({ name: 'ClarityDocumentCache', ttlSeconds: 10 * 60 });

const REFUSAL_TTL_SECONDS = 60;
type CachedCard = ClarityDocument | 'absent';
// Cover Clarity's 30-minute transient cooldown without extending the
// refusal TTL or storing a second key. After refreshAt always ask again.
type CachedTitle = { urlTitle: ClarityDocument; refreshAt: number };
const TITLE_RETENTION_SECONDS = 45 * 60;

function documentCacheKey(url: string): string {
  return `clarity-doc:v1:${createHash('sha256').update(url).digest('hex')}`;
}

/**
 * The most URLs Clarity's `POST /v1/resolve` accepts in one call; a larger body
 * is a 400 for the whole batch (`urlsSchema` in Clarity's `search-platform.ts`).
 */
export const CLARITY_RESOLVE_BATCH = 50;

/** The longest URL Clarity stores (`MAX_URL_LENGTH` in Clarity's `query-primitives.ts`). */
const CLARITY_MAX_URL_LENGTH = 2_048;

/**
 * Whether Clarity's `/v1/resolve` accepts this URL at all: public http(s), no
 * embedded credentials, at most {@link CLARITY_MAX_URL_LENGTH} characters once the
 * fragment is dropped (the rule of Clarity's `publicUrlSchema`). Clarity rejects
 * the WHOLE call with a 400 for one URL that fails it, so a single tracking-heavy
 * link used to take the cards of up to 49 other links down with it, and — being
 * permanent — it could never produce a card itself. Such a URL is skipped here:
 * not pending, because asking again cannot help.
 */
export function isResolvableByClarity(value: string): boolean {
  try {
    const url = new URL(value);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return false;
    url.hash = '';
    return url.toString().length <= CLARITY_MAX_URL_LENGTH;
  } catch {
    return false;
  }
}

function hasCard(document: ClarityDocument): boolean {
  return Boolean(document.title?.trim() || document.description?.trim() || document.imageUrl);
}

// Only share non-waiting reads of public web metadata. Composer requests
// have a different deadline. Never retain a settled promise or viewer state.
type CardResult = ClarityDocument | 'pending' | undefined;
const resolving = new Map<string, Promise<CardResult>>();
const visibleReads = new Map<string, Promise<CardResult>>();

interface CardOptions {
  /** Limit this feed reader's wait for uncached metadata, not the shared request. */
  feedRead?: boolean;
  waitMs?: number;
  visible?: boolean;
}

async function resolveBatch(
  batch: string[],
  { waitMs, visible }: CardOptions,
): Promise<CardResult[]> {
  try {
    const client = await getClarityClient();
    const request = {
      urls: batch,
      includeContent: false,
      ...(visible ? { visible: true } : {}),
      ...(waitMs !== undefined ? { waitMs } : {}),
    };
    const started = Date.now();
    const response = await client.indexing.resolve(request);
    const fresh: [string, ClarityDocument][] = [];
    const refusals: [string, CachedCard][] = [];
    const titles: [string, CachedTitle][] = [];
    const results = batch.map((url, index): CardResult => {
      const resolution = response.data[index];
      const pending = !resolution || IN_PROGRESS_STATUSES.has(resolution.status);
      const card = resolution?.document && clarityHostedDocument(resolution.document);
      const document = card && hasCard(card) ? card : undefined;
      if (resolution?.status === 'failed' || resolution?.status === 'removed') {
        // Clarity may confirm a transient failure is still in its crawl
        // cooldown. Older servers provide no hint. Never infer one from a
        // network error, and recheck within a minute for out-of-band updates.
        const error = resolution.error;
        const seconds =
          resolution.status === 'failed' && error?.retryable && 'retryAfterSeconds' in error
            ? error.retryAfterSeconds
            : undefined;
        const cooldown =
          typeof seconds === 'number' && Number.isSafeInteger(seconds) && seconds > 0
            ? Math.min(seconds, REFUSAL_TTL_SECONDS)
            : 0;
        if (
          resolution.status === 'failed' &&
          document?.id.startsWith('url:') &&
          document.title &&
          !document.imageUrl &&
          !document.description
        ) {
          titles.push([
            documentCacheKey(url),
            {
              urlTitle: document,
              refreshAt:
                error?.retryable === false
                  ? Date.now() + REFUSAL_TTL_SECONDS * 1000
                  : started + cooldown * 1000,
            },
          ]);
        } else if (error?.retryable === false || (!document && cooldown === REFUSAL_TTL_SECONDS)) {
          refusals.push([
            documentCacheKey(url),
            resolution.status === 'removed' ? 'absent' : (document ?? 'absent'),
          ]);
        }
        if (resolution.status === 'removed') return undefined;
      } else if (document && !pending) {
        fresh.push([documentCacheKey(url), document]);
      }
      return document ?? (pending ? 'pending' : undefined);
    });
    if (titles.length) void documentCache.setMany(titles, { ttlSeconds: TITLE_RETENTION_SECONDS });
    if (fresh.length) void documentCache.setMany(fresh);
    if (refusals.length) void documentCache.setMany(refusals, { ttlSeconds: REFUSAL_TTL_SECONDS });
    return results;
  } catch (error) {
    logger.warn('[ClarityDocuments] Failed to resolve documents from Clarity', {
      count: batch.length,
      reason: error instanceof Error ? error.message : 'unknown',
    });
    return batch.map(() => 'pending');
  }
}

/**
 * Overlay completed cards on an already authorized cached page. A cache miss
 * stays pending. The reader's follow-up handles it, so a hot page never waits
 * on the crawler or enqueues work on every cache hit.
 */
export async function cachedClarityDocuments(
  urls: readonly string[],
): Promise<Map<string, CachedCard>> {
  const unique = [...new Set(urls)];
  const hits = new Map<string, CachedCard>();
  if (!unique.length) return hits;
  const cached = await documentCache.getMany<CachedCard | CachedTitle>(
    unique.map(documentCacheKey),
  );
  unique.forEach((url, i) => {
    const card = cached[i];
    if (card && card !== 'absent' && 'urlTitle' in card) {
      hits.set(
        url,
        card.refreshAt > Date.now() ? card.urlTitle : { ...card.urlTitle, status: 'discovered' },
      );
    } else if (card === 'absent' || (card && hasCard(card))) hits.set(url, card);
  });
  return hits;
}

/**
 * Resolve a deduped URL set against Clarity, in calls of at most
 * {@link CLARITY_RESOLVE_BATCH} URLs run side by side. Without the split, a page
 * carrying more than 50 distinct links lost EVERY card on it to one 400.
 *
 * `waitMs` is how long Clarity may hold the call open for URLs it has not
 * finished. Every read omits it and answers with what Clarity already has
 * (issue #1140), so a first-seen URL comes back pending; only the composer's
 * link previews pass one. A URL resolved in the last ten minutes is answered from
 * {@link documentCache} without asking Clarity.
 *
 * Results are matched to the URLs we sent BY POSITION: Clarity answers one result
 * per requested URL, in request order, but echoes each URL canonicalised (fragment
 * dropped, host lower-cased, a bare origin given its `/`), so matching on
 * `resolution.url` silently dropped the card of any link it rewrote.
 *
 * Never throws. When a call fails (Clarity unreachable, or its crawl quota
 * exhausted — a 429) its URLs are reported pending: the failure is transient,
 * and a later ask can still produce the card.
 */
export async function resolveClarityDocuments(
  urls: readonly string[],
  options: CardOptions = {},
): Promise<ResolvedClarityDocuments> {
  const documents = new Map<string, ClarityDocument>();
  const pending = new Set<string>();
  const unique = [...new Set(urls)].filter(
    (url) => parseHomiioCaseUrl(url) === null && isResolvableByClarity(url),
  );
  if (unique.length === 0) return { documents, pending };

  const cached = await cachedClarityDocuments(unique);
  const unresolved: string[] = [];
  // An in-flight background read cannot promote the crawl for a visible card.
  const inflight = options.visible ? visibleReads : resolving;
  const reads = new Map<string, Promise<CardResult>>();
  unique.forEach((url) => {
    const hit = cached.get(url);
    // The composer can ask for a fresh read even during a refusal cooldown.
    // A warm-up may join an already promoted read. The reverse would
    // silently lose the visible card's priority.
    const existing = options.waitMs === undefined && (visibleReads.get(url) ?? inflight.get(url));
    if (hit === 'absent' && options.waitMs === undefined) return;
    const document = hit === 'absent' ? undefined : hit;
    const refresh =
      document?.status === 'discovered' ||
      (options.waitMs !== undefined &&
        (document?.status === 'failed' || document?.status === 'removed'));
    if (document && !refresh) documents.set(url, document);
    else if (existing) reads.set(url, existing);
    else unresolved.push(url);
  });
  for (let start = 0; start < unresolved.length; start += CLARITY_RESOLVE_BATCH) {
    const batch = unresolved.slice(start, start + CLARITY_RESOLVE_BATCH);
    const response = resolveBatch(batch, options);
    batch.forEach((url, index) => {
      const result = response.then((results) => results[index]);
      reads.set(url, result);
      if (options.waitMs === undefined) {
        inflight.set(url, result);
        void result.finally(() => inflight.delete(url));
      }
    });
  }
  // A slow origin must not hold up an entire feed. Give all batches one
  // shared budget. The in-flight reads still populate the cache and a card
  // refresh can join them. Composer and follow-up reads keep their deadlines.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline =
    options.feedRead && reads.size > 0
      ? new Promise<'pending'>((done) => {
          timer = setTimeout(() => done('pending'), 200);
        })
      : undefined;
  try {
    await Promise.all(
      [...reads].map(async ([url, read]) => {
        const result = await (deadline ? Promise.race([read, deadline]) : read);
        if (result === 'pending') {
          pending.add(url);
          const title = cached.get(url);
          if (options.visible && title && title !== 'absent' && title.status === 'discovered')
            documents.set(url, title);
        } else if (result) {
          documents.set(url, result);
          if (IN_PROGRESS_STATUSES.has(result.status)) pending.add(url);
        }
      }),
    );
  } finally {
    if (timer) clearTimeout(timer);
  }
  return { documents, pending };
}
