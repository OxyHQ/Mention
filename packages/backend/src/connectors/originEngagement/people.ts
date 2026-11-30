/**
 * The people a post's own network lists as having liked or reposted it, read when
 * somebody opens that list (`FEDERATION_ORIGIN_PEOPLE`). Nothing is read ahead,
 * nothing is stored in Postgres, and no account is created for anybody listed.
 *
 * - **Shared, never per viewer.** A page is the origin's answer, cached in Redis
 *   for {@link PEOPLE_TTL_SECONDS} for everybody; what one viewer may see of it
 *   is decided after (`services/engagement/originPeople`). Concurrent readers in
 *   one process share one read, and the claim keeps the other processes out.
 * - **Budgets** are `limits.ts`'s `list` budget: the per-host and per-network
 *   counters and backoffs of every origin read, a higher ceiling because a person
 *   waits, and 600 reads (`LIST_READS_PER_HOUR`) an hour fleet-wide. A refused
 *   claim answers `unavailable`; without Redis nothing is read.
 * - **Bounded.** {@link MAX_PEOPLE_PAGES} pages a list. A cached page is at most
 *   {@link MAX_CACHED_PAGE_BYTES} (pictures are left out of one that is larger,
 *   and one still larger is not kept), and the list rate ceilings (68 requests a
 *   minute) allow at most about 410 pages to be alive: under 17 MB at worst, a
 *   few MB at the usual page size.
 * - **A server that publishes no list** (`closed`) is remembered for
 *   {@link CLOSED_HOST_TTL_SECONDS}, and costs no further budget.
 *
 * In `shadow` the claim is taken, so the budget is measured as it would be spent,
 * and nothing is sent or cached.
 */

import { createHash } from 'node:crypto';
import type { PostEngagementListKind } from '@mention/shared-types';
import { config } from '../../config';
import { createCache } from '../../utils/cache';
import { logger } from '../../utils/logger';
import { metrics } from '../../utils/metrics';
import { knownMastodonApiSupport } from '../activitypub/mastodonPublicStatuses';
import { failureResult, settleOriginFailure } from './failure';
import { claimOriginReads } from './limits';
import {
  fetchOriginPeople,
  isOriginCursor,
  mastodonStatusRef,
  type OriginPersonRecord,
  publishesList,
} from './peopleFetch';
import type { OriginTarget } from './target';

export const PEOPLE_TTL_SECONDS = 5 * 60;
export const MAX_PEOPLE_PAGES = 5;
export const MAX_CACHED_PAGE_BYTES = 40 * 1024;
export const CLOSED_HOST_TTL_SECONDS = 6 * 60 * 60;
/** How long one page's claim keeps other processes from reading it. */
export const PAGE_CLAIM_MS = 30_000;
/** Statuses of Bluesky's AppView that are about the host; its 500 is about one post. */
const APPVIEW_HOST_STATUSES: ReadonlySet<number> = new Set([429, 502, 503, 504]);

/** Which page of a list: its number from 0, and the origin's own cursor for it. */
export interface OriginPageRef {
  page: number;
  cursor?: string;
}

export type OriginPeoplePage =
  | { status: 'ok'; people: OriginPersonRecord[]; next?: OriginPageRef; truncated?: boolean }
  | { status: 'not-exposed' }
  | { status: 'unavailable' };

export interface OriginPeopleRequest {
  postId: string;
  target: OriginTarget;
  kind: PostEngagementListKind;
  page: OriginPageRef;
}

const pageCache = createCache({ name: 'OriginPeoplePages', ttlSeconds: PEOPLE_TTL_SECONDS });
const closedCache = createCache({
  name: 'OriginPeopleClosedHosts',
  ttlSeconds: CLOSED_HOST_TTL_SECONDS,
});
const inFlight = new Map<string, Promise<OriginPeoplePage>>();

/** The opaque cursor a client sends back for `ref`. */
export function encodeOriginCursor({ page, cursor = '' }: OriginPageRef): string {
  return `${page}.${Buffer.from(cursor).toString('base64url')}`;
}

/** The page a client's cursor names (the first without one), or `null` for junk. */
export function decodeOriginCursor(
  source: OriginTarget['source'],
  value: string | undefined,
): OriginPageRef | null {
  if (!value) return { page: 0 };
  const [, number, encoded] = /^(\d)\.([A-Za-z0-9_-]{1,700})$/.exec(value) ?? [];
  const page = Number(number);
  if (!encoded || page < 1 || page >= MAX_PEOPLE_PAGES) return null;
  const cursor = Buffer.from(encoded, 'base64url').toString('utf8');
  return isOriginCursor(source, cursor) ? { page, cursor } : null;
}

/** A page's name in the claim and the cache. */
export function originPageId({ postId, kind, page }: OriginPeopleRequest): string {
  const cursor = page.cursor
    ? createHash('sha256').update(page.cursor).digest('base64url').slice(0, 16)
    : '';
  return `${postId}:${kind}:${page.page}${cursor && `:${cursor}`}`;
}

export const originPeopleKeys = {
  page: (pageId: string) => `engagement:origin:people:v1:${pageId}`,
  /** One list of one server: a server may publish reposts and not likes. */
  closed: (origin: string, kind: PostEngagementListKind) =>
    `engagement:origin:people-closed:v1:${kind}:${origin}`,
};

function count(request: OriginPeopleRequest, result: string): void {
  metrics.incrementCounter('federation_origin_people_total', 1, {
    mode: config.federation.originPeople,
    source: request.target.source,
    kind: request.kind,
    result,
  });
}

/** Whether the list is known to be unpublished without asking anybody. */
async function knownClosed({ target, kind }: OriginPeopleRequest): Promise<boolean> {
  if (!publishesList(target, kind)) return true;
  if (target.source !== 'activitypub') return false;
  const origin = mastodonStatusRef(target.uri)?.origin;
  if (!origin) return true;
  const support = await knownMastodonApiSupport(origin);
  if (support && !support.statuses) return true;
  return closedCache.has(originPeopleKeys.closed(origin, kind));
}

async function remember(pageId: string, page: OriginPeoplePage): Promise<void> {
  let stored = page;
  const size = (value: OriginPeoplePage) => Buffer.byteLength(JSON.stringify(value));
  if (stored.status === 'ok' && size(stored) > MAX_CACHED_PAGE_BYTES) {
    stored = { ...stored, people: stored.people.map(({ avatarUrl: _, ...person }) => person) };
  }
  if (size(stored) <= MAX_CACHED_PAGE_BYTES) {
    await pageCache.set(originPeopleKeys.page(pageId), stored);
  }
}

async function read(request: OriginPeopleRequest, pageId: string): Promise<OriginPeoplePage> {
  const { target, kind, page } = request;
  const enforce = config.federation.originPeople === 'enforce';
  const claim = await claimOriginReads({
    budget: 'list',
    source: target.source,
    host: target.host,
    // In shadow nothing is cached, so the claim stands for the cached page.
    posts: [{ postId: pageId, intervalMs: enforce ? PAGE_CLAIM_MS : PEOPLE_TTL_SECONDS * 1000 }],
  });
  if (claim.status !== 'ok' || claim.claimed.length === 0) {
    count(request, claim.status === 'ok' ? 'busy' : claim.status);
    return { status: 'unavailable' };
  }
  if (!enforce) {
    count(request, 'would_send');
    return { status: 'unavailable' };
  }

  const answer = await fetchOriginPeople(target, kind, page.cursor);
  if (answer.kind === 'closed') {
    count(request, 'closed');
    const origin =
      target.source === 'activitypub' ? mastodonStatusRef(target.uri)?.origin : undefined;
    if (origin) await closedCache.set(originPeopleKeys.closed(origin, kind), true);
    return { status: 'not-exposed' };
  }
  if (answer.kind !== 'ok') {
    count(request, failureResult(answer));
    await settleOriginFailure({
      failure: answer,
      host: target.host,
      claims: [pageId],
      claimedAt: claim.claimedAt,
      budget: 'list',
      aboutHost:
        target.source === 'atproto' ? (status) => APPVIEW_HOST_STATUSES.has(status) : undefined,
    });
    return { status: 'unavailable' };
  }

  count(request, 'ok');
  const more = answer.next !== undefined;
  const last = page.page + 1 >= MAX_PEOPLE_PAGES;
  const result: OriginPeoplePage = {
    status: 'ok',
    people: answer.people,
    next: more && !last ? { page: page.page + 1, cursor: answer.next } : undefined,
    truncated: more && last ? true : undefined,
  };
  await remember(pageId, result);
  return result;
}

/**
 * One page of one list, from the shared cache or the origin. Never throws. The
 * caller has checked that the viewer may see the post and its lists.
 */
export async function readOriginPeople(request: OriginPeopleRequest): Promise<OriginPeoplePage> {
  if (config.federation.originPeople === 'off') return { status: 'unavailable' };
  const pageId = originPageId(request);
  try {
    if (await knownClosed(request)) {
      count(request, 'not-exposed');
      return { status: 'not-exposed' };
    }
    const cached = await pageCache.get<OriginPeoplePage>(originPeopleKeys.page(pageId));
    if (cached) {
      count(request, 'cached');
      return cached;
    }
    let pending = inFlight.get(pageId);
    if (!pending) {
      pending = read(request, pageId).finally(() => inFlight.delete(pageId));
      inFlight.set(pageId, pending);
    }
    return await pending;
  } catch (error) {
    logger.warn('[OriginEngagement] could not read a list', {
      source: request.target.source,
      error: error instanceof Error ? error.message : String(error),
    });
    // The claim lapses by itself ({@link PAGE_CLAIM_MS}).
    count(request, 'failed');
    return { status: 'unavailable' };
  }
}

/** Test seam. */
export function resetOriginPeople(): void {
  inFlight.clear();
}
