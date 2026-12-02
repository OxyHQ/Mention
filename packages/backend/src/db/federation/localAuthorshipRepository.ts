/**
 * Whether a stored post is by an account HERE, as far as the rows held here say.
 */

import { eq, sql } from 'drizzle-orm';
import { qualified } from '@oxy.so/db';
import { getDb, type DatabaseOrTransaction } from '../postgres';
import { actorKeyPairs, federatedActors, federatedFollows } from '../schema/federation';
import { posts } from '../schema/posts';

/**
 * True for a post written here (no federation provenance), and for one carrying
 * provenance whose author is nevertheless an account here: no remote actor row
 * names it, or it left what only a local account leaves, a signing key or a
 * follow edge held as the local side (a Move or an identity projection re-owns a
 * source's posts to a person here). One query over indexed rows; Oxy is not
 * asked.
 */
export async function isPostByAccountHere(
  postId: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<boolean> {
  const author = qualified(posts.oxyUserId);
  const [row] = await db
    .select({
      here: sql<boolean>`(
        (${posts.federationActorUri} is null and ${posts.federationActivityId} is null)
        or (${posts.oxyUserId} is not null and (
          not exists (
            select 1 from ${federatedActors}
            where ${qualified(federatedActors.oxyUserId)} = ${author}
          )
          or exists (
            select 1 from ${actorKeyPairs}
            where ${qualified(actorKeyPairs.oxyUserId)} = ${author}
          )
          or exists (
            select 1 from ${federatedFollows}
            where ${qualified(federatedFollows.localUserId)} = ${author}
          )
        ))
      )`,
    })
    .from(posts)
    .where(eq(posts.id, postId))
    .limit(1);
  return row?.here === true;
}
