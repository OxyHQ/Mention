/**
 * A post author's marks on its replies: the one pinned reply (`post_reply_pins`) and the replies
 * they hearted (`post_creator_hearts`). docs/api.mdx "Pinned reply and creator heart".
 *
 * WHO. Only the author of the post the reply answers — the same authority that edits or deletes
 * that post (`postManagementRefusal`): its owner, or a person allowed to act as the channel that
 * published it. Anyone else gets that check's answer (404 for a post they may not manage), so a
 * stranger learns nothing about the post.
 *
 * WHICH REPLY. A direct, published reply to that post. A reply further down the conversation
 * answers someone else's reply, and its creator heart is that reply author's to give.
 */

import { eq, inArray } from 'drizzle-orm';
import { isForeignKeyViolation } from '@oxy.so/db';
import { getDb } from '../../db/postgres';
import { loadPostRecord } from '../../db/posts/postRepository';
import { postCreatorHearts, postReplyPins } from '../../db/schema/replyHighlights';
import { ApiError } from '../../utils/error';
import type { AccountAccessReader } from '../accounts/publishAsAccount';
import { postManagementRefusal } from './access/postManagementAccess';

/** Who is asking, and how to ask Oxy which accounts they may act as. */
export interface HighlightCaller {
  callerId: string;
  accountAccess: AccountAccessReader | undefined;
}

/** The post, when the caller may manage it; otherwise the refusal as an error. */
async function managedPost(caller: HighlightCaller, postId: string) {
  const post = await loadPostRecord(postId);
  if (!post) throw new ApiError(404, 'Post not found', 'POST_NOT_FOUND');
  const refusal = await postManagementRefusal({
    post,
    callerId: caller.callerId,
    accountAccess: caller.accountAccess,
  });
  if (refusal) throw new ApiError(refusal.status, refusal.message, 'POST_NOT_MANAGEABLE');
  return post;
}

/** A published, direct reply to `postId`, or a 404. */
async function directReply(replyId: string, postId: string) {
  const reply = await loadPostRecord(replyId);
  if (!reply || reply.parentPostId !== postId || reply.status !== 'published') {
    throw new ApiError(404, 'Reply not found', 'REPLY_NOT_FOUND');
  }
  return reply;
}

function notFoundOnVanishedPost(error: unknown): never {
  if (isForeignKeyViolation(error)) throw new ApiError(404, 'Post not found', 'POST_NOT_FOUND');
  throw error;
}

/** Pin `replyId` to the top of `postId`'s replies, replacing the reply pinned before. */
export async function pinReply(
  caller: HighlightCaller,
  postId: string,
  replyId: string,
): Promise<void> {
  await managedPost(caller, postId);
  await directReply(replyId, postId);
  await getDb()
    .insert(postReplyPins)
    .values({ postId, replyId })
    .onConflictDoUpdate({
      target: postReplyPins.postId,
      set: { replyId, createdAt: new Date() },
    })
    .catch(notFoundOnVanishedPost);
}

export async function unpinReply(caller: HighlightCaller, postId: string): Promise<void> {
  await managedPost(caller, postId);
  await getDb().delete(postReplyPins).where(eq(postReplyPins.postId, postId));
}

/** The post a reply answers, when the caller may manage that post. */
async function managedParentOf(caller: HighlightCaller, replyId: string): Promise<string> {
  const reply = await loadPostRecord(replyId);
  if (reply?.status !== 'published') {
    throw new ApiError(404, 'Reply not found', 'REPLY_NOT_FOUND');
  }
  if (!reply.parentPostId) throw new ApiError(400, 'Not a reply', 'NOT_A_REPLY');
  await managedPost(caller, reply.parentPostId);
  return reply.parentPostId;
}

/** Heart a reply as the author of the post it answers. Idempotent. */
export async function heartReply(caller: HighlightCaller, replyId: string): Promise<void> {
  const postId = await managedParentOf(caller, replyId);
  await getDb()
    .insert(postCreatorHearts)
    .values({ replyId, postId })
    .onConflictDoNothing()
    .catch(notFoundOnVanishedPost);
}

export async function unheartReply(caller: HighlightCaller, replyId: string): Promise<void> {
  await managedParentOf(caller, replyId);
  await getDb().delete(postCreatorHearts).where(eq(postCreatorHearts.replyId, replyId));
}

/** The reply pinned under a post, if any. */
export async function loadPinnedReplyId(postId: string): Promise<string | undefined> {
  const [row] = await getDb()
    .select({ replyId: postReplyPins.replyId })
    .from(postReplyPins)
    .where(eq(postReplyPins.postId, postId))
    .limit(1);
  return row?.replyId;
}

/** Which of these replies the author of the post they answer hearted. */
export async function loadCreatorHearts(replyIds: readonly string[]): Promise<Set<string>> {
  if (replyIds.length === 0) return new Set();
  const rows = await getDb()
    .select({ replyId: postCreatorHearts.replyId })
    .from(postCreatorHearts)
    .where(inArray(postCreatorHearts.replyId, [...replyIds]));
  return new Set(rows.map((row) => row.replyId));
}
