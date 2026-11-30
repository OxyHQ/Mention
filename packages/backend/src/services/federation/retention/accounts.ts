/**
 * Which posts an ACCOUNT keeps: one that belongs to, was liked by or mentions
 * somebody here, and one whose author (or community) somebody here follows.
 *
 * A follow is looked for in both places it can be. `federated_follows` is what
 * Mention bridged to the other network, pending requests included, under any of
 * the actors the post or its authors are known by. The Oxy graph is the
 * authority on who follows whom here, and a follow made there may never have been
 * bridged, so an author Oxy reports followers for is followed too: a remote
 * account's followers in Oxy are the follows made through Oxy.
 */

import { chunk } from '@oxy.so/utils/text';
import { sql } from 'drizzle-orm';
import { BRIDGY_BSKY_ACTOR_PREFIX } from '../../../connectors/shared/bridgyActor';
import type { Transaction } from '../../../db/postgres';
import { lookupOxyUsers } from '../../../utils/oxyUserLookup';
import { withStatementTimeout } from '../../../utils/withStatementTimeout';
import { boundedUserLookup, createRemoteAccountClassifier } from '../remoteAccountClassifier';
import { type PostFacts, textArray } from './facts';
import { RETENTION_LIMITS } from './limits';
import type { PostKeepReason } from './policy';

/** Oxy could not say who an account is: nothing is decided on a guess. */
export class RetentionAccountsUnknownError extends Error {
  constructor() {
    super('Oxy could not answer for every account of a retention batch');
    this.name = 'RetentionAccountsUnknownError';
  }
}

/** How long an answer about an account is reused: a new follow is seen within it. */
export const ACCOUNT_MEMORY_MS = 10 * 60 * 1000;
const OXY_TIMEOUT_MS = 10_000;

/** The names one account can be followed under: itself, and its Bridgy Fed form. */
function followedAs(actorUri: string): string[] {
  if (actorUri.startsWith(BRIDGY_BSKY_ACTOR_PREFIX)) {
    return [actorUri, actorUri.slice(BRIDGY_BSKY_ACTOR_PREFIX.length)];
  }
  return actorUri.startsWith('did:')
    ? [actorUri, `${BRIDGY_BSKY_ACTOR_PREFIX}${actorUri}`]
    : [actorUri];
}

/** The posts among `posts` Mention holds a follow for, accepted or still pending. */
export async function findFollowedHere(
  posts: readonly PostFacts[],
  tx: Transaction,
): Promise<Set<string>> {
  const followed = new Set<string>();
  if (posts.length === 0) return followed;
  const authors = [...new Set(posts.flatMap((post) => post.authors))];
  const actorsOf = new Map<string, string[]>();
  if (authors.length > 0) {
    const rows = await tx.execute<{ oxy_user_id: string; uri: string }>(sql`
      select oxy_user_id, uri from federated_actors
      where oxy_user_id = any(${textArray(authors)})
    `);
    for (const row of rows) {
      actorsOf.set(row.oxy_user_id, [...(actorsOf.get(row.oxy_user_id) ?? []), row.uri]);
    }
  }
  const namesOf = new Map(
    posts.map((post) => [
      post.id,
      [...post.actorUris, ...post.authors.flatMap((id) => actorsOf.get(id) ?? [])].flatMap(
        followedAs,
      ),
    ]),
  );
  const names = [...new Set([...namesOf.values()].flat())];
  if (names.length === 0) return followed;
  const rows = await tx.execute<{ uri: string }>(sql`
    select distinct remote_actor_uri as uri from federated_follows
    where remote_actor_uri = any(${textArray(names)})
      and direction = 'outbound' and status in ('accepted', 'pending')
  `);
  const found = new Set(rows.map((row) => row.uri));
  for (const [postId, candidates] of namesOf) {
    if (candidates.some((name) => found.has(name))) followed.add(postId);
  }
  return followed;
}

export interface AccountStanding {
  /** Why an account keeps each post it keeps. A post not named is kept by none. */
  reasons: Map<string, PostKeepReason[]>;
  /** Every account asked about that is provably remote. */
  remote: Set<string>;
}

export type AccountReader = (posts: readonly PostFacts[]) => Promise<AccountStanding>;

export interface AccountReaderOptions {
  lookup?: typeof lookupOxyUsers;
  now?: () => number;
}

/**
 * Reads the standing of a batch's accounts. Answers are reused for
 * {@link ACCOUNT_MEMORY_MS}. Rejects when Oxy cannot answer.
 */
export function createAccountReader(options: AccountReaderOptions = {}): AccountReader {
  const lookup = boundedUserLookup(options.lookup ?? lookupOxyUsers, OXY_TIMEOUT_MS);
  const now = options.now ?? Date.now;
  let unanswered = false;

  /** What is remembered about accounts, from now until it is too old to trust. */
  const remember = () => {
    const followers = new Map<string, number | undefined>();
    const classify = createRemoteAccountClassifier(async (ids, source) => {
      try {
        const answer = await lookup(ids, source, { counts: true });
        for (const user of answer.found) followers.set(String(user.id), user._count?.followers);
        if (answer.failed.length > 0) unanswered = true;
        return answer;
      } catch (error) {
        unanswered = true;
        throw error;
      }
    });
    return { since: now(), followers, classify };
  };
  let memory = remember();

  return async (posts) => {
    if (now() - memory.since >= ACCOUNT_MEMORY_MS) memory = remember();
    const { followers, classify } = memory;
    const reasons = new Map<string, PostKeepReason[]>();
    const here = await withStatementTimeout(RETENTION_LIMITS.statementTimeoutMs, (tx) =>
      findFollowedHere(posts, tx),
    );
    for (const id of here) reasons.set(id, ['followed']);

    const open = posts.filter((post) => !here.has(post.id));
    unanswered = false;
    const remote = new Set<string>();
    const asked = [...new Set(open.flatMap((post) => [...post.authors, ...post.engaged]))];
    // In slices, so one Oxy read's deadline never covers a whole thread's likers.
    for (const slice of chunk(asked, RETENTION_LIMITS.accountsPerRead)) {
      for (const id of await classify(slice)) remote.add(id);
      if (unanswered) throw new RetentionAccountsUnknownError();
    }

    for (const post of open) {
      const kept: PostKeepReason[] = [];
      if ([...post.authors, ...post.engaged].some((id) => !remote.has(id))) {
        kept.push('localAccount');
      }
      // A count Oxy did not send is not a zero.
      if (post.authors.some((id) => remote.has(id) && followers.get(id) !== 0)) {
        kept.push('followed');
      }
      if (kept.length > 0) reasons.set(post.id, kept);
    }
    return { reasons, remote };
  };
}
