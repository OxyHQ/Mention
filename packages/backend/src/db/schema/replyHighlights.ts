/**
 * What a post's author marks among its replies (`services/posts/replyHighlights.ts`, docs/api.mdx
 * "Pinned reply and creator heart").
 *
 * - `post_reply_pins` — the one reply a post's author pinned to the top of its replies.
 * - `post_creator_hearts` — the replies the author of the post they answer hearted ("liked by
 *   the creator").
 *
 * Small tables of their own rather than columns on `posts`: `posts` is a hot table, and both
 * facts are about a pair of posts, not one. Both sides CASCADE: a pin or a heart means nothing
 * once either post is gone. Neither row names an account — who may pin or heart is the post's
 * author, read from the post itself — so neither is in the erasure map.
 */

import { check, index, pgTable, text } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { createdAt } from '@oxy.so/db';
import { posts } from './posts';

/** `post_reply_pins` — the reply pinned to the top of a post's replies; one per post. */
export const postReplyPins = pgTable(
  'post_reply_pins',
  {
    postId: text()
      .primaryKey()
      .references(() => posts.id, { onDelete: 'cascade' }),
    replyId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [
    check('post_reply_pins_not_self_check', sql`${t.postId} <> ${t.replyId}`),
    // The cascade from a deleted reply.
    index('post_reply_pins_reply_idx').on(t.replyId),
  ],
);

/** `post_creator_hearts` — a reply hearted by the author of the post it answers. */
export const postCreatorHearts = pgTable(
  'post_creator_hearts',
  {
    replyId: text()
      .primaryKey()
      .references(() => posts.id, { onDelete: 'cascade' }),
    /** The post the reply answers, whose author gave the heart. */
    postId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
  },
  (t) => [
    check('post_creator_hearts_not_self_check', sql`${t.postId} <> ${t.replyId}`),
    // The cascade from a deleted post.
    index('post_creator_hearts_post_idx').on(t.postId),
  ],
);
