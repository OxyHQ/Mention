import { qualified } from '@oxy.so/db';
import { eq, or, sql, type SQL } from 'drizzle-orm';
import { getDb } from '../../db/postgres';
import { postSourceKeys } from '../../db/schema/postContent';
import { posts } from '../../db/schema/posts';
import { mirrorPostKey } from '../../utils/federation/mirrorTransports';
import { atUriFromBridgyObjectUri } from '../activitypub/bridgy';
import { AT_URI_RE, ANY_DID_RE } from '../atproto/constants';

/**
 * ONE UPSTREAM POST, SEVERAL TRANSPORTS — AND THE KEY THAT MAKES THEM MEET.
 *
 * A person on another network reaches Mention through every transport that
 * carries them: an X account through bird.makeup (and mastox.eu), an Instagram
 * account through kilogram.makeup and Meta's Graph API, a Bluesky account
 * natively over atproto and through Bridgy Fed. Each transport names a post its
 * own way, so the object id alone stores one post once per transport.
 *
 * The upstream post key is the network's OWN id for the post, read off the
 * transport's object id wherever the transport embeds it:
 *
 *   `x:<tweet id>`              bird.makeup `…/users/<h>/statuses/<tweet id>`
 *   `instagram:<shortcode>`     kilogram.makeup `…/statuses/<shortcode>`, and the
 *                               Graph import's own activity id
 *   `bluesky:<at-uri>`          a native atproto post, and Bridgy Fed's
 *                               `https://bsky.brid.gy/convert/ap/<at-uri>`
 *
 * Every write of a federated post stores its key in `post_source_keys`, whose
 * `source_key` is UNIQUE, in the same transaction as the post: whichever
 * transport arrives second collides instead of duplicating, and every "is this
 * object already here?" gate ({@link postMatchesFederatedObjectSql},
 * {@link findPostsByFederatedObjects}) finds the first transport's row by key.
 *
 * A transport whose ids are its own (mastox.eu) yields no key. What that means
 * for its posts is `connectors/activitypub/transportHandoff.ts`.
 */

const BLUESKY_KEY_PREFIX = 'bluesky:';

/** The upstream post key of a federated object id, or undefined when it names none. */
export function upstreamPostKey(objectUri: string | null | undefined): string | undefined {
  if (!objectUri) return undefined;
  if (objectUri.startsWith('at://')) return blueskyKey(objectUri);
  if (objectUri.startsWith('https://bsky.brid.gy/')) {
    const atUri = atUriFromBridgyObjectUri(objectUri);
    return atUri ? blueskyKey(atUri) : undefined;
  }
  return mirrorPostKey(objectUri) ?? graphImportKey(objectUri);
}

/** A record at-URI under a DID authority; a handle authority is not stable enough to be a key. */
function blueskyKey(atUri: string): string | undefined {
  const match = AT_URI_RE.exec(atUri);
  if (!match || !ANY_DID_RE.test(match[1]) || !match[2] || !match[3]) return undefined;
  return `${BLUESKY_KEY_PREFIX}${atUri}`;
}

/** The Instagram Graph import stores its post under its key (`instagram:<shortcode>`). */
function graphImportKey(objectUri: string): string | undefined {
  return /^instagram:[A-Za-z0-9_-]{5,64}$/.test(objectUri) ? objectUri : undefined;
}

/**
 * "The stored post that IS this federated object": its own activity id, or the
 * post holding its upstream key — the same upstream post stored from another
 * transport. Every single-object "is this already here?" gate uses this.
 */
export function postMatchesFederatedObjectSql(objectUri: string): SQL {
  const sourceKey = upstreamPostKey(objectUri);
  const byActivityId = eq(posts.federationActivityId, objectUri);
  return sourceKey ? (or(byActivityId, postIsSourceKeySql(sourceKey)) as SQL) : byActivityId;
}

/**
 * "This post is the one holding source key `sourceKey`".
 *
 * An UNCORRELATED scalar subquery, on purpose. The obvious spelling — a
 * correlated `exists (… post_id = posts.id …)` — cannot be driven by any index
 * on `posts` inside the `or` above, so every keyed object turned the inbox
 * dedupe, Delete, Update and object resolution into a sequential scan of
 * `posts` (it stayed one even with `enable_seqscan = off`). This form is
 * evaluated ONCE (an InitPlan through `post_source_keys_source_key_key`), and
 * the `or` becomes a BitmapOr of the activity-id index and the primary key.
 * `source_key` is UNIQUE, so the subquery yields at most one row; a claim
 * (NULL `post_id`) matches nothing.
 */
export function postIsSourceKeySql(sourceKey: string): SQL {
  return sql`${qualified(posts.id)} = (
    select ${qualified(postSourceKeys.postId)} from ${postSourceKeys}
    where ${qualified(postSourceKeys.sourceKey)} = ${sourceKey}
  )`;
}

/** A stored post as the batch lookup returns it. */
export interface FederatedObjectPost {
  id: string;
  threadId: string | null;
  /** The stored post's own activity id: another URI when it was matched by key. */
  activityId: string | null;
}

// A match by key may be a different transport's copy. Consumers that
// need only identity can read its id directly from the foreign key.
interface FederatedObjectMatch {
  id: string;
  viaKey: boolean;
}

export function findPostsByFederatedObjects(
  objectUris: readonly string[],
  projection: 'match',
): Promise<Map<string, FederatedObjectMatch>>;
export function findPostsByFederatedObjects(
  objectUris: readonly string[],
): Promise<Map<string, FederatedObjectPost>>;
/** Direct activity ids take precedence. Only missing aliases need a second scan.
 * Bind the batch as one array so SQL size stays constant for large imports. */
export async function findPostsByFederatedObjects(
  objectUris: readonly string[],
  projection: 'match' | 'full' = 'full',
): Promise<Map<string, FederatedObjectPost | FederatedObjectMatch>> {
  const found = new Map<string, FederatedObjectPost | FederatedObjectMatch>();
  const uris = [...new Set(objectUris.filter(Boolean))];
  if (!uris.length) return found;
  const columns = { id: posts.id, activityId: posts.federationActivityId };
  const full = { ...columns, threadId: posts.threadId };
  const db = getDb();
  const byUri = new Map<string, FederatedObjectPost | FederatedObjectMatch>();
  const targets = sql`${posts.federationActivityId} = any(${sql.param(uris)}::text[])`;
  if (projection === 'match') {
    for (const { id, activityId } of await db.select(columns).from(posts).where(targets))
      if (activityId) byUri.set(activityId, { id, viaKey: false });
  } else {
    for (const row of await db.select(full).from(posts).where(targets))
      if (row.activityId) byUri.set(row.activityId, row);
  }
  const unresolved = new Map<string, string[]>();
  for (const uri of uris) {
    if (byUri.has(uri)) continue;
    const key = upstreamPostKey(uri);
    if (!key) continue;
    const aliases = unresolved.get(key);
    if (aliases) aliases.push(uri);
    else unresolved.set(key, [uri]);
  }
  if (unresolved.size) {
    const keys = sql`${postSourceKeys.sourceKey} = any(${sql.param([...unresolved.keys()])}::text[])`;
    // A NULL post_id is an outstanding claim. Filled keys reference a
    // stored post and cascade on deletion, so the join is only for metadata.
    const add = (sourceKey: string, post: FederatedObjectPost | FederatedObjectMatch) => {
      for (const uri of unresolved.get(sourceKey) ?? []) byUri.set(uri, post);
    };
    if (projection === 'match') {
      const matches = await db
        .select({ id: postSourceKeys.postId, sourceKey: postSourceKeys.sourceKey })
        .from(postSourceKeys)
        .where(keys);
      for (const { sourceKey, id } of matches) if (id) add(sourceKey, { id, viaKey: true });
    } else {
      const matches = await db
        .select({ ...full, sourceKey: postSourceKeys.sourceKey })
        .from(postSourceKeys)
        .innerJoin(posts, eq(posts.id, postSourceKeys.postId))
        .where(keys);
      for (const { sourceKey, ...post } of matches) add(sourceKey, post);
    }
  }
  // Preserve the caller's order, independent of the two index scans.
  for (const uri of uris) {
    const post = byUri.get(uri);
    if (post) found.set(uri, post);
  }
  return found;
}
