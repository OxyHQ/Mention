/**
 * A Bluesky post's direct replies, read from the AppView when somebody opens the
 * post here (`../remoteRepliesImport.ts`), and imported through the one atproto
 * import path ({@link importPostViews}): each reply becomes a post of its
 * author's federated account (created like any other import), its facets,
 * media (copied to Oxy) and indexing included.
 *
 * One `app.bsky.feed.getPostThread` at depth 1 lists them. It has no cursor: the
 * AppView answers with the direct replies it chooses to show (a few hundred at
 * most, about 300 KB for a post with 800 replies), in its own order. Mention
 * pages through that list itself, {@link REPLIES_PER_IMPORT} new replies at a
 * time.
 *
 * Left out before anything is imported: a reply that is not a post view (blocked,
 * deleted), one Bluesky's moderation hid, one whose author is labelled hidden or
 * taken down, and one whose author is on a blocked domain or is one of our own
 * users come back through a bridge (`isRefusedOriginPerson`). What remains goes
 * through the admission policy as `thread_replies` (probation for accounts
 * nobody here follows: the quality judge, the per-account cap, no account for a
 * mention).
 */

import { atprotoIdentityHandle } from '@oxy.so/federation';
import { asRecord } from '../activitypub/helpers';
import { type FetchFailure, xrpcFailure } from '../originEngagement/fetch';
import { HIDDEN_ACCOUNT_LABELS } from '../originEngagement/peopleFetch';
import { isRefusedOriginPerson } from '../originEngagement/personPolicy';
import { findPostsByFederatedObjects } from '../shared/upstreamPostKey';
import { BSKY_MODERATION_LABELER, isDid, POST_COLLECTION, PUBLIC_APPVIEW } from './constants';
import { atprotoLabelValues } from './labels';
import { type AtprotoPostView, importPostViews } from './post.mapper';
import { splitHandle } from './profile.mapper';
import { xrpcGet } from './xrpcClient';

/** New replies imported by one read: the first page a reader sees, or the next one. */
export const REPLIES_PER_IMPORT = 25;

const THREAD_VIEW_POST = 'app.bsky.feed.defs#threadViewPost';
/** Post labels from Bluesky's moderation that keep a reply out. */
const HIDDEN_POST_LABELS = ['!hide', '!takedown'] as const;

export type BlueskyRepliesAnswer = { kind: 'ok'; replies: AtprotoPostView[] } | FetchFailure;

/** Whether the AppView's reply view may be imported under the post `parentUri`. */
function admissibleReply(raw: unknown, parentUri: string): AtprotoPostView | undefined {
  const item = asRecord(raw);
  if (item?.$type !== THREAD_VIEW_POST) return undefined;
  const view = asRecord(item.post) as AtprotoPostView | null;
  const uri = view?.uri;
  const did = view?.author?.did;
  const handle = view?.author?.handle;
  if (typeof uri !== 'string' || !uri.includes(`/${POST_COLLECTION}/`)) return undefined;
  if (typeof did !== 'string' || !isDid(did) || typeof handle !== 'string' || !handle) {
    return undefined;
  }
  // A direct reply, and only to this post.
  if (view?.record?.reply?.parent?.uri !== parentUri) return undefined;

  const postLabels = atprotoLabelValues(view.labels, [BSKY_MODERATION_LABELER]);
  if (HIDDEN_POST_LABELS.some((label) => postLabels.has(label))) return undefined;
  const authorLabels = atprotoLabelValues(asRecord(view.author)?.labels, [
    did,
    BSKY_MODERATION_LABELER,
  ]);
  if (HIDDEN_ACCOUNT_LABELS.some((label) => authorLabels.has(label))) return undefined;
  const person = {
    key: did,
    resolve: did,
    handle: splitHandle(atprotoIdentityHandle(handle, did)).federatedUsername.toLowerCase(),
  };
  return isRefusedOriginPerson(person) ? undefined : view;
}

/**
 * The direct replies the AppView lists under the Bluesky post `uri`, in its
 * order, without those left out above. Asked once: the caller is a reader's
 * request, and its budget (`../originEngagement/limits.ts`) decides any retry.
 */
export async function fetchBlueskyReplies(uri: string): Promise<BlueskyRepliesAnswer> {
  let response: unknown;
  try {
    response = await xrpcGet(
      PUBLIC_APPVIEW,
      'app.bsky.feed.getPostThread',
      { uri, depth: 1, parentHeight: 0 },
      { attempts: 1 },
    );
  } catch (err) {
    return xrpcFailure(err);
  }
  const thread = asRecord(asRecord(response)?.thread);
  // `#notFoundPost` or `#blockedPost`: the post itself cannot be read.
  if (thread?.$type !== THREAD_VIEW_POST || asRecord(thread.post)?.uri !== uri) {
    return { kind: 'unusable' };
  }
  const listed = Array.isArray(thread.replies) ? thread.replies : [];
  return {
    kind: 'ok',
    replies: listed.flatMap((raw) => {
      const view = admissibleReply(raw, uri);
      return view ? [view] : [];
    }),
  };
}

export interface RepliesSlice {
  /** The replies of the slice that were not stored, in the AppView's order. */
  fresh: AtprotoPostView[];
  /** Where the next slice starts in the list. */
  end: number;
}

/**
 * The next {@link REPLIES_PER_IMPORT} replies not stored yet, from `start` in
 * the list. A stored reply is passed over without counting; one the admission
 * policy refused is counted and passed, so a refused run never holds the pages
 * back.
 */
export async function nextRepliesSlice(
  replies: readonly AtprotoPostView[],
  start: number,
): Promise<RepliesSlice> {
  const rest = replies.slice(start);
  const stored = await findPostsByFederatedObjects(
    rest.flatMap((view) => (typeof view.uri === 'string' ? [view.uri] : [])),
  );
  const fresh: AtprotoPostView[] = [];
  let end = start;
  for (const view of rest) {
    if (fresh.length >= REPLIES_PER_IMPORT) break;
    end += 1;
    if (typeof view.uri === 'string' && !stored.has(view.uri)) fresh.push(view);
  }
  return { fresh, end };
}

/** Import `replies` as posts under their parent; returns how many are stored now. */
export async function importBlueskyReplies(replies: readonly AtprotoPostView[]): Promise<number> {
  if (replies.length === 0) return 0;
  await importPostViews(replies, 'thread_replies');
  const stored = await findPostsByFederatedObjects(
    replies.flatMap((view) => (typeof view.uri === 'string' ? [view.uri] : [])),
  );
  return stored.size;
}
