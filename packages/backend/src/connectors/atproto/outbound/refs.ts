import { findPostRecordRef } from '../../../db/atproto/accountRepository';
import { loadPostRecord } from '../../../db/posts/postRepository';
import { PUBLIC_APPVIEW } from '../constants';
import { type StrongRef, pdsClient } from '../pds/pdsClient';
import { xrpcGet } from '../xrpcClient';
import { POST_COLLECTION, type ReplyRefs } from './records';

/**
 * Strong references (`{ uri, cid }`) to the posts a record points at: the parent
 * and root of a reply, a quoted post, a liked or reposted post, a pinned post.
 *
 * A post has a record in two cases, and only then is anything written that
 * points at it (the ActivityPub rule: a chain stops at the first entry that does
 * not go out):
 *
 * - it is one of OUR records (`atproto_records`): a Mention post an account
 *   with a repository published;
 * - it is a Bluesky post, stored with its AT-URI as `federation_activity_id`;
 *   its CID is read from the AppView (`app.bsky.feed.getPosts`).
 */

/** A post's record and the root of the thread it is in (itself for a top-level post). */
export interface PostRefs {
  ref: StrongRef;
  root: StrongRef;
}

/** `at://<did>/<collection>/<rkey>`, split. */
export function parseAtUri(uri: string): { repo: string; collection: string; rkey: string } | null {
  const match = /^at:\/\/([^/]+)\/([^/]+)\/([^/?#]+)$/.exec(uri);
  return match ? { repo: match[1], collection: match[2], rkey: match[3] } : null;
}

function strongRef(value: unknown): StrongRef | null {
  const ref = value as { uri?: unknown; cid?: unknown } | null | undefined;
  return typeof ref?.uri === 'string' && typeof ref.cid === 'string'
    ? { uri: ref.uri, cid: ref.cid }
    : null;
}

/** The root a post record names in its `reply`, or null for a top-level post. */
function replyRoot(record: unknown): StrongRef | null {
  return strongRef((record as { reply?: { root?: unknown } } | null | undefined)?.reply?.root);
}

interface PostView {
  uri?: string;
  cid?: string;
  record?: unknown;
}

/** A Bluesky post's view, or null when the AppView no longer has it. */
async function blueskyPostView(uri: string): Promise<PostView | null> {
  const page = await xrpcGet<{ posts?: PostView[] }>(PUBLIC_APPVIEW, 'app.bsky.feed.getPosts', {
    uris: [uri],
  });
  return page?.posts?.find((view) => view.uri === uri) ?? null;
}

/**
 * The record of local post `postId` and its thread root, or null when the post
 * has no record. Our own record's root is read from the PDS (its `reply`); a
 * Bluesky post's from its view.
 */
export async function resolvePostRefs(postId: string): Promise<PostRefs | null> {
  const own = await findPostRecordRef(postId, POST_COLLECTION);
  if (own) {
    const ref = { uri: own.uri, cid: own.cid };
    const parts = parseAtUri(own.uri);
    const stored = parts ? await pdsClient.getRecord(parts) : null;
    return { ref, root: replyRoot(stored?.value) ?? ref };
  }

  const post = await loadPostRecord(postId);
  const uri = post?.federation?.activityId;
  if (!uri || parseAtUri(uri)?.collection !== POST_COLLECTION) return null;
  const view = await blueskyPostView(uri);
  const ref = strongRef(view);
  if (!ref) return null;
  return { ref, root: replyRoot(view?.record) ?? ref };
}

/** A reply's `{ root, parent }`, or null when its parent has no record. */
export async function resolveReplyRefs(parentPostId: string): Promise<ReplyRefs | null> {
  const parent = await resolvePostRefs(parentPostId);
  return parent ? { root: parent.root, parent: parent.ref } : null;
}
