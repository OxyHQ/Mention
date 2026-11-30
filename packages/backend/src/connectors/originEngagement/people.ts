/**
 * The people a post's own network lists as having liked or reposted it, read when
 * somebody opens that list (`FEDERATION_ORIGIN_PEOPLE`). Nothing is read ahead,
 * nothing is stored in Postgres, and no account is created for anybody listed.
 *
 * - **Shared, never per viewer.** A page is the origin's answer, cached in Redis
 *   for {@link PEOPLE_TTL_SECONDS} for everybody; what one viewer may see of it
 *   is decided after (`services/engagement/originPeople`). Concurrent readers in
 *   one process share one read, and the claim keeps the other processes out.
 * - **Budgets** are `limits.ts`'s `list` budget: its own per-host and
 *   per-network counters (the view refresh keeps all of its own), the host
 *   backoffs every origin read obeys, 600 reads an hour fleet-wide
 *   (`LIST_READS_PER_HOUR`) and 60 of them for one person
 *   (`LIST_READS_PER_PERSON_PER_HOUR`). A refused claim answers `unavailable`;
 *   without Redis nothing is read.
 * - **A page cursor is ours.** It is signed with the post, the list and its page
 *   number, so only a page the origin led to can be asked for.
 * - **Bounded.** {@link MAX_PEOPLE_PAGES} pages a list. A cached page is at most
 *   {@link MAX_CACHED_PAGE_BYTES} (pictures are left out of one that is larger,
 *   and one still larger is not kept), and the list rate ceilings (68 requests a
 *   minute) allow at most about 410 pages to be alive: under 17 MB at worst, a
 *   few MB at the usual page size.
 * - **A server that publishes no list** (`closed`) is remembered for
 *   {@link CLOSED_HOST_TTL_SECONDS}, and costs no further budget.
 *
 * In `shadow` the claim is taken on a budget of its own, so the demand is measured
 * as it would be spent without spending anything a real read needs, and nothing is
 * sent or cached.
 */

import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { PostEngagementListKind } from '@mention/shared-types';
import { config, getMediaHmacRoot } from '../../config';
import { createCache } from '../../utils/cache';
import { logger } from '../../utils/logger';
import { metrics } from '../../utils/metrics';
import { knownMastodonApiSupport } from '../activitypub/mastodonPublicStatuses';
import { failureResult, isAppViewHostFailure, settleOriginFailure } from './failure';
import { claimOriginReads, releaseOriginClaims } from './limits';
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
/** Domain separation for the cursor's subkey of the media HMAC root. */
const CURSOR_KEY_LABEL = 'mention:origin-people-cursor:v1';
const CURSOR_SIGNATURE_BYTES = 16;

/** Which page of a list: its number from 0, and the origin's own cursor for it. */
export interface OriginPageRef {
  page: number;
  cursor?: string;
}

export type OriginPeoplePage =
  | {
      status: 'ok';
      people: OriginPersonRecord[];
      next?: OriginPageRef;
      truncated?: boolean;
      /** The origin listed somebody who is left out. */
      omitted?: boolean;
    }
  | { status: 'not-exposed' }
  | { status: 'unavailable' };

export interface OriginPeopleRequest {
  postId: string;
  target: OriginTarget;
  kind: PostEngagementListKind;
  page: OriginPageRef;
  /** The person the page is read for, whose hourly bound a read counts against. */
  viewerId: string;
}

/** This reader's own bound refused the read: the next reader may still make it. */
const PERSON_REFUSED: OriginPeoplePage = { status: 'unavailable' };

const pageCache = createCache({ name: 'OriginPeoplePages', ttlSeconds: PEOPLE_TTL_SECONDS });
const closedCache = createCache({
  name: 'OriginPeopleClosedHosts',
  ttlSeconds: CLOSED_HOST_TTL_SECONDS,
});
const inFlight = new Map<string, Promise<OriginPeoplePage>>();

type ListRef = Pick<OriginPeopleRequest, 'postId' | 'kind'>;

function cursorSignature(
  { postId, kind }: ListRef,
  { page, cursor = '' }: OriginPageRef,
): Buffer | undefined {
  const root = getMediaHmacRoot();
  if (!root) return undefined;
  const key = createHmac('sha256', root).update(CURSOR_KEY_LABEL).digest();
  return createHmac('sha256', key)
    .update(JSON.stringify([postId, kind, page, cursor]))
    .digest()
    .subarray(0, CURSOR_SIGNATURE_BYTES);
}

/**
 * The opaque cursor a client sends back for `ref`, or `undefined` where nothing
 * can sign one: the list then ends at this page.
 */
export function encodeOriginCursor(list: ListRef, ref: OriginPageRef): string | undefined {
  const signature = cursorSignature(list, ref);
  if (!signature) return undefined;
  const cursor = Buffer.from(ref.cursor ?? '').toString('base64url');
  return `${ref.page}.${cursor}.${signature.toString('base64url')}`;
}

/**
 * The page a client's cursor names (the first without one), or `null` for one
 * this server did not hand out for this list.
 */
export function decodeOriginCursor(
  list: ListRef,
  source: OriginTarget['source'],
  value: string | undefined,
): OriginPageRef | null {
  if (!value) return { page: 0 };
  const [, number, encoded, signature] =
    /^(\d)\.([A-Za-z0-9_-]{1,700})\.([A-Za-z0-9_-]{22})$/.exec(value) ?? [];
  const page = Number(number);
  if (!encoded || page < 1 || page >= MAX_PEOPLE_PAGES) return null;
  const ref = { page, cursor: Buffer.from(encoded, 'base64url').toString('utf8') };
  const expected = cursorSignature(list, ref);
  const provided = Buffer.from(signature, 'base64url');
  if (!expected || provided.length !== expected.length) return null;
  return timingSafeEqual(provided, expected) && isOriginCursor(source, ref.cursor) ? ref : null;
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

/**
 * The answer already known without asking anybody and without a claim: a list the
 * origin does not publish, or a server that lately would not say what it runs.
 */
async function knownAnswer({
  target,
  kind,
}: OriginPeopleRequest): Promise<OriginPeoplePage | undefined> {
  const notExposed: OriginPeoplePage = { status: 'not-exposed' };
  if (!publishesList(target, kind)) return notExposed;
  if (target.source !== 'activitypub') return undefined;
  const origin = mastodonStatusRef(target.uri)?.origin;
  if (!origin) return notExposed;
  const support = await knownMastodonApiSupport(origin);
  if (support === null) return { status: 'unavailable' };
  if (support && !support.statuses) return notExposed;
  return (await closedCache.has(originPeopleKeys.closed(origin, kind))) ? notExposed : undefined;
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
  const { target, kind, page, viewerId: person } = request;
  const enforce = config.federation.originPeople === 'enforce';
  const budget = enforce ? 'list' : 'list-shadow';
  const claim = await claimOriginReads({
    budget,
    person,
    source: target.source,
    host: target.host,
    // In shadow nothing is cached, so the claim stands for the cached page.
    posts: [{ postId: pageId, intervalMs: enforce ? PAGE_CLAIM_MS : PEOPLE_TTL_SECONDS * 1000 }],
  });
  if (claim.status !== 'ok' || claim.claimed.length === 0) {
    count(request, claim.status === 'ok' ? 'busy' : claim.status);
    return claim.status === 'person' ? PERSON_REFUSED : { status: 'unavailable' };
  }
  if (!enforce) {
    count(request, 'would_send');
    return { status: 'unavailable' };
  }

  const answer = await fetchOriginPeople(target, kind, page.cursor);
  if (answer.kind === 'unknown-server') {
    count(request, answer.kind);
    // Nothing was asked of the list: the claim and the request are given back.
    await releaseOriginClaims([pageId], claim.claimedAt, budget, {
      person,
      unsent: { source: target.source, host: target.host },
    });
    return { status: 'unavailable' };
  }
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
      budget,
      person,
      aboutHost: target.source === 'atproto' ? isAppViewHostFailure : undefined,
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
    omitted: answer.omitted,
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
    const known = await knownAnswer(request);
    if (known) {
      count(request, known.status === 'not-exposed' ? known.status : 'unknown-server');
      return known;
    }
    const cached = await pageCache.get<OriginPeoplePage>(originPeopleKeys.page(pageId));
    if (cached) {
      count(request, 'cached');
      return cached;
    }
    const shared = inFlight.get(pageId);
    if (shared) {
      const answer = await shared;
      // Somebody else's spent bound is no answer for this reader.
      if (answer !== PERSON_REFUSED) return answer;
    }
    const pending = read(request, pageId).finally(() => inFlight.delete(pageId));
    inFlight.set(pageId, pending);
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
