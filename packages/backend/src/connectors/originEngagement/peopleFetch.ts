/**
 * One page of the people an origin lists as having liked or reposted a post: one
 * bounded GET of a public list, naming no reader.
 *
 * | Origin    | Likes                                  | Reposts                         |
 * | --------- | -------------------------------------- | ------------------------------- |
 * | Bluesky   | `app.bsky.feed.getLikes`               | `app.bsky.feed.getRepostedBy`   |
 * | Mastodon  | `/api/v1/statuses/:id/favourited_by`   | `.../reblogged_by`              |
 * | X         | not published                          | FxTwitter `/2/status/:id/reposts` |
 *
 * Only a Mastodon-compatible server that serves its public API without
 * credentials, and whose robots.txt leaves it open, is asked
 * (`mastodonApiSupport`). Every other ActivityPub server publishes totals at
 * most, so its list is `closed` and nothing is invented for it.
 *
 * A person is only what the list itself says about them: no profile is fetched,
 * and nothing is resolved or created in Oxy.
 */

import type { PostEngagementListKind } from '@mention/shared-types';
import { normalizeFederatedAcct } from '@mention/shared-types/federation';
import { cleanDisplayName } from '@oxy.so/core';
import { atprotoIdentityHandle } from '@oxy.so/federation';
import { asRecord } from '../activitypub/helpers';
import { getMastodonJson, mastodonApiSupport } from '../activitypub/mastodonPublicStatuses';
import { BSKY_MODERATION_LABELER, isDid, PUBLIC_APPVIEW } from '../atproto/constants';
import { atprotoLabelValues } from '../atproto/labels';
import { splitHandle } from '../atproto/profile.mapper';
import { xrpcGet } from '../atproto/xrpcClient';
import { fetchFxJson, type FetchFailure, xrpcFailure } from './fetch';
import type { OriginTarget } from './target';

/** People asked for in one page. */
export const ORIGIN_PAGE_SIZE: Readonly<Record<OriginTarget['source'], number>> = {
  atproto: 30,
  activitypub: 40,
  x: 40,
};
/** The most one page keeps: FxTwitter answers with more than it is asked for. */
const MAX_PEOPLE_PER_PAGE = 100;

const MAX_KEY_LENGTH = 300;
const MAX_HANDLE_LENGTH = 320;
const MAX_NAME_LENGTH = 80;
const MAX_AVATAR_URL_LENGTH = 300;
/** What no account handle holds: controls, zero-width and bidi characters. */
const HIDDEN_CHARACTERS = /[\p{Cc}\p{Cf}]/u;

const FXTWITTER_API = 'https://api.fxtwitter.com/2/status';
const X_DOMAIN = 'x.com';
const X_SCREEN_NAME = /^[A-Za-z0-9_]{1,30}$/;

/** Mastodon's object ids, with the status id its REST API takes last. */
const MASTODON_STATUS_PATH = /^\/(?:users\/[^/]+|ap\/users\/\d+)\/statuses\/(\d{1,30})$/;
const MASTODON_LIST_PATH = { likes: 'favourited_by', reposts: 'reblogged_by' } as const;
/** `Link: <...max_id=123...>; rel="next"`. */
const NEXT_MAX_ID = /<[^<>]*[?&]max_id=(\d{1,30})(?:&[^<>]*)?>\s*;\s*rel="next"/;
/** A server that wants credentials, or refuses us, for a list anyone else may not read. */
const CLOSED_STATUSES: ReadonlySet<number> = new Set([401, 403, 422]);

/** Labels that take an account out of every list (and its replies out of an imported thread). */
export const HIDDEN_ACCOUNT_LABELS = ['!takedown', '!suspend', '!hide'] as const;
/** Labels under which an account's picture is not shown unasked. */
const WITHHELD_AVATAR_LABELS = [
  '!warn',
  'porn',
  'sexual',
  'nudity',
  'graphic-media',
  'gore',
] as const;

export interface OriginPersonRecord {
  /** Their id on their network, which Oxy's identity lookup also takes. */
  key: string;
  /** `user@domain`, lower case. */
  handle: string;
  /** What Oxy's resolve takes for them. */
  resolve: string;
  displayName?: string;
  /** The origin's own URL; proxied when shown. */
  avatarUrl?: string;
}

export type OriginPeopleAnswer =
  | {
      kind: 'ok';
      people: OriginPersonRecord[];
      next?: string;
      /** The origin listed somebody who is left out. */
      omitted?: boolean;
    }
  /** The origin publishes no such list to us. */
  | { kind: 'closed' }
  /** The server would not say what it runs, so its list was never asked for. */
  | { kind: 'unknown-server' }
  | FetchFailure;

/** The server and status id of a Mastodon object id, or undefined for any other shape. */
export function mastodonStatusRef(uri: string): { origin: string; id: string } | undefined {
  if (!URL.canParse(uri)) return undefined;
  const url = new URL(uri);
  const id = MASTODON_STATUS_PATH.exec(url.pathname)?.[1];
  return id && url.protocol === 'https:' ? { origin: url.origin, id } : undefined;
}

/** Whether this network publishes this list at all: answered without asking it. */
export function publishesList(target: OriginTarget, kind: PostEngagementListKind): boolean {
  if (target.source === 'atproto') return true;
  if (target.source === 'x') return kind === 'reposts';
  return mastodonStatusRef(target.uri) !== undefined;
}

/** Whether `cursor` is one this network could have handed out. */
export function isOriginCursor(source: OriginTarget['source'], cursor: string): boolean {
  return source === 'activitypub' ? /^\d{1,30}$/.test(cursor) : /^[\x21-\x7e]{1,512}$/.test(cursor);
}

/**
 * The name the original network gives a person Oxy does not know yet, cleaned by Oxy's own rule
 * for a synced name (`cleanDisplayName`: no emoji, symbols, digits, invisible or bidi characters,
 * fancy-font letters made plain), so it reads as the name Oxy would store for them. Nothing real
 * left: undefined, and the list shows the handle.
 */
function nameOf(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const name = Array.from(cleanDisplayName(value)).slice(0, MAX_NAME_LENGTH).join('').trim();
  return name || undefined;
}

function avatarOf(value: unknown): string | undefined {
  return typeof value === 'string' &&
    value.length <= MAX_AVATAR_URL_LENGTH &&
    value.startsWith('https://')
    ? value
    : undefined;
}

/** A record, unless its ids could not be an account's. */
function personOf(person: OriginPersonRecord): OriginPersonRecord[] {
  return person.key.length <= MAX_KEY_LENGTH &&
    person.handle.length <= MAX_HANDLE_LENGTH &&
    !HIDDEN_CHARACTERS.test(person.handle) &&
    !HIDDEN_CHARACTERS.test(person.key)
    ? [person]
    : [];
}

/** The page of `entries`, saying whether any of them is left out of it. */
function pageOf(
  entries: readonly unknown[],
  read: (entry: unknown) => OriginPersonRecord[],
  next: string | undefined,
): OriginPeopleAnswer {
  const people = entries.slice(0, MAX_PEOPLE_PER_PAGE).flatMap(read);
  return { kind: 'ok', people, next, omitted: people.length < entries.length || undefined };
}

function blueskyPerson(actor: unknown): OriginPersonRecord[] {
  const profile = asRecord(actor);
  const did = profile?.did;
  const handle = profile?.handle;
  if (typeof did !== 'string' || !isDid(did) || typeof handle !== 'string' || !handle) return [];
  // The account's own labels and Bluesky's moderation; no other labeler speaks here.
  const labels = atprotoLabelValues(profile?.labels, [did, BSKY_MODERATION_LABELER]);
  if (HIDDEN_ACCOUNT_LABELS.some((label) => labels.has(label))) return [];
  const withheld = WITHHELD_AVATAR_LABELS.some((label) => labels.has(label));
  return personOf({
    key: did,
    resolve: did,
    handle: splitHandle(atprotoIdentityHandle(handle, did)).federatedUsername.toLowerCase(),
    displayName: nameOf(profile?.displayName),
    // The CDN serves a small square of every avatar under this name.
    avatarUrl: withheld
      ? undefined
      : avatarOf(profile?.avatar)?.replace('/img/avatar/', '/img/avatar_thumbnail/'),
  });
}

async function blueskyPeople(
  uri: string,
  kind: PostEngagementListKind,
  cursor: string | undefined,
): Promise<OriginPeopleAnswer> {
  let response: Record<string, unknown> | null;
  try {
    response = asRecord(
      await xrpcGet(
        PUBLIC_APPVIEW,
        kind === 'likes' ? 'app.bsky.feed.getLikes' : 'app.bsky.feed.getRepostedBy',
        { uri, limit: ORIGIN_PAGE_SIZE.atproto, cursor },
        // A person is waiting: asked once, and the host is left alone if refused.
        { attempts: 1 },
      ),
    );
  } catch (err) {
    return xrpcFailure(err);
  }
  const entries = kind === 'likes' ? response?.likes : response?.repostedBy;
  if (!Array.isArray(entries)) return { kind: 'unusable' };
  const next = response?.cursor;
  return pageOf(
    entries,
    (entry) => blueskyPerson(kind === 'likes' ? asRecord(entry)?.actor : entry),
    entries.length > 0 && typeof next === 'string' && next ? next : undefined,
  );
}

/** A Mastodon display name without the custom emoji shortcodes it carries. */
function mastodonName(account: Record<string, unknown>): string | undefined {
  if (typeof account.display_name !== 'string') return undefined;
  const emojis = Array.isArray(account.emojis) ? account.emojis : [];
  let name = account.display_name;
  for (const emoji of emojis) {
    const shortcode = asRecord(emoji)?.shortcode;
    if (typeof shortcode === 'string') name = name.split(`:${shortcode}:`).join('');
  }
  return nameOf(name);
}

function mastodonPerson(raw: unknown, serverHost: string): OriginPersonRecord[] {
  const account = asRecord(raw);
  if (!account || account.suspended === true || typeof account.acct !== 'string') return [];
  const url =
    typeof account.url === 'string' && URL.canParse(account.url) ? new URL(account.url) : undefined;
  // A bare `acct` is an account of the server that listed it.
  const handle = normalizeFederatedAcct(
    account.acct.includes('@') ? account.acct : `${account.acct}@${url?.hostname ?? serverHost}`,
  );
  if (!handle || !/^[^\s/?#@]+@[^\s/?#@:]+\.[^\s/?#@:]+$/.test(handle)) return [];
  const uri =
    typeof account.uri === 'string' && account.uri.startsWith('https://') ? account.uri : undefined;
  const avatar = avatarOf(account.avatar_static) ?? avatarOf(account.avatar);
  return personOf({
    key: uri ?? handle,
    handle,
    resolve: handle,
    displayName: mastodonName(account),
    // Mastodon's placeholder is not the account's picture.
    avatarUrl: avatar?.endsWith('/missing.png') ? undefined : avatar,
  });
}

async function mastodonPeople(
  uri: string,
  kind: PostEngagementListKind,
  cursor: string | undefined,
): Promise<OriginPeopleAnswer> {
  const status = mastodonStatusRef(uri);
  if (!status) return { kind: 'closed' };
  const support = await mastodonApiSupport(status.origin);
  if (support === null) return { kind: 'unknown-server' };
  if (!support.statuses) return { kind: 'closed' };

  const query = new URLSearchParams({ limit: String(ORIGIN_PAGE_SIZE.activitypub) });
  if (cursor) query.set('max_id', cursor);
  const answer = await getMastodonJson(
    `${status.origin}/api/v1/statuses/${status.id}/${MASTODON_LIST_PATH[kind]}?${query}`,
  );
  if (answer.kind === 'failed') return { kind: 'unreachable' };
  if (answer.kind === 'http') {
    return CLOSED_STATUSES.has(answer.status)
      ? { kind: 'closed' }
      : { kind: 'status', status: answer.status, retryAfter: answer.retryAfter };
  }
  if (!Array.isArray(answer.body)) return { kind: 'unusable' };
  const host = new URL(status.origin).hostname;
  return pageOf(
    answer.body,
    (account) => mastodonPerson(account, host),
    answer.body.length > 0 ? NEXT_MAX_ID.exec(answer.link ?? '')?.[1] : undefined,
  );
}

function xPerson(raw: unknown): OriginPersonRecord[] {
  const user = asRecord(raw);
  const screenName = user?.screen_name;
  // A protected account's activity is not public.
  if (!user || user.protected === true) return [];
  if (typeof screenName !== 'string' || !X_SCREEN_NAME.test(screenName)) return [];
  const handle = `${screenName.toLowerCase()}@${X_DOMAIN}`;
  return personOf({
    key: handle,
    handle,
    resolve: handle,
    displayName: nameOf(user.name),
    avatarUrl: avatarOf(user.avatar_url),
  });
}

async function xReposters(
  tweetId: string,
  cursor: string | undefined,
): Promise<OriginPeopleAnswer> {
  const query = new URLSearchParams({ count: String(ORIGIN_PAGE_SIZE.x) });
  if (cursor) query.set('cursor', cursor);
  const answer = await fetchFxJson(`${FXTWITTER_API}/${tweetId}/reposts?${query}`);
  if (answer.kind !== 'ok') {
    // Past the last page FxTwitter answers 404; on the first it says nothing.
    return cursor && answer.kind === 'status' && answer.status === 404
      ? { kind: 'ok', people: [] }
      : answer;
  }
  const body = asRecord(answer.body);
  const results = body?.results;
  if (!Array.isArray(results)) return { kind: 'unusable' };
  const next = asRecord(body?.cursor)?.bottom;
  return pageOf(
    results,
    xPerson,
    results.length > 0 && typeof next === 'string' && next ? next : undefined,
  );
}

/** One page of one list. The caller has taken the claim that pays for it. */
export function fetchOriginPeople(
  target: OriginTarget,
  kind: PostEngagementListKind,
  cursor?: string,
): Promise<OriginPeopleAnswer> {
  switch (target.source) {
    case 'atproto':
      return blueskyPeople(target.uri, kind, cursor);
    case 'x':
      return kind === 'reposts'
        ? xReposters(target.tweetId, cursor)
        : Promise.resolve({ kind: 'closed' });
    case 'activitypub':
      return mastodonPeople(target.uri, kind, cursor);
  }
}
