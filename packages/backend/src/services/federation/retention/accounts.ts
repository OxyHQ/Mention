/**
 * Which posts an ACCOUNT keeps: one that belongs to, was liked by or mentions
 * somebody here, and one whose author (or community) somebody here follows.
 *
 * A follow is looked for everywhere one can be:
 *  - `federated_follows`, pending requests included, under every actor the post
 *    or its authors are known by here or in Oxy's identity registry, and under a
 *    handle: a Bluesky follow whose handle could not be resolved is stored as it
 *    was typed;
 *  - the Oxy graph, the authority on who follows whom here, whose follows may
 *    never have been bridged. A remote account's followers in Oxy are the follows
 *    made through Oxy. Oxy counts the followers of one account of a linked group,
 *    so an account with others linked to it counts as followed.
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

/** The run has asked Oxy as much as its night allows. */
export class RetentionOxyBudgetError extends Error {
  constructor() {
    super('This night has no Oxy requests left');
    this.name = 'RetentionOxyBudgetError';
  }
}

const OXY_TIMEOUT_MS = 10_000;
/** Accounts in one Oxy request (`users.lookupMany` splits longer lists). */
const ACCOUNTS_PER_REQUEST = 100;

/** The URIs one actor can be followed under: itself, and its Bridgy Fed form. */
function followedAs(actorUri: string): string[] {
  if (actorUri.startsWith(BRIDGY_BSKY_ACTOR_PREFIX)) {
    return [actorUri, actorUri.slice(BRIDGY_BSKY_ACTOR_PREFIX.length)];
  }
  return actorUri.startsWith('did:')
    ? [actorUri, `${BRIDGY_BSKY_ACTOR_PREFIX}${actorUri}`]
    : [actorUri];
}

/** A handle however it was typed: `@name`, `at://name`, any case. */
function plainHandle(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/^at:\/\//, '')
    .replace(/^@/, '')
    .replace(/\/+$/, '');
}

interface ActorRow extends Record<string, unknown> {
  oxy_user_id: string;
  uri: string;
  protocol: string;
  username: string;
  domain: string;
  acct: string;
}

/** The handles an actor row can have been followed by. */
function handlesOf(actor: ActorRow): string[] {
  const handles = [actor.acct, `${actor.username}@${actor.domain}`];
  if (actor.protocol === 'atproto') {
    // A default Bluesky handle is stored as its first label, any other whole.
    handles.push(
      actor.username.includes('.') ? actor.username : `${actor.username}.${actor.domain}`,
    );
  }
  return handles.map(plainHandle);
}

/**
 * The follows stored under neither a URL nor a DID: handles. A handful at most,
 * read whole.
 */
async function findHandleFollows(tx: Transaction): Promise<Set<string>> {
  const rows = await tx.execute<{ name: string }>(sql`
    select distinct remote_actor_uri as name from federated_follows
    where direction = 'outbound' and status in ('accepted', 'pending')
      and remote_actor_uri not like 'https://%' and remote_actor_uri not like 'http://%'
      and remote_actor_uri not like 'did:%'
  `);
  return new Set(rows.map((row) => plainHandle(row.name)));
}

interface AccountNames {
  uris: string[];
  handles: string[];
}

/** Names Oxy knows accounts by, beyond this database's actor rows. */
export type IdentityNames = ReadonlyMap<string, AccountNames>;

/** The posts among `posts` Mention holds a follow for, accepted or still pending. */
export async function findFollowedHere(
  posts: readonly PostFacts[],
  tx: Transaction,
  identities: IdentityNames = new Map(),
): Promise<Set<string>> {
  const followed = new Set<string>();
  if (posts.length === 0) return followed;
  const authors = [...new Set(posts.flatMap((post) => post.authors))];
  const accounts = new Map<string, AccountNames>(
    authors.map((id) => {
      const identity = identities.get(id);
      return [
        id,
        {
          uris: [...(identity?.uris ?? [])],
          handles: (identity?.handles ?? []).map(plainHandle),
        },
      ];
    }),
  );
  for (const slice of chunk(authors, RETENTION_LIMITS.factsPerStatement)) {
    const rows = await tx.execute<ActorRow>(sql`
      select oxy_user_id, uri, protocol, username, domain, acct from federated_actors
      where oxy_user_id = any(${textArray(slice)})
    `);
    for (const row of rows) {
      const names = accounts.get(row.oxy_user_id);
      names?.uris.push(row.uri);
      names?.handles.push(...handlesOf(row));
    }
  }
  const namesOf = posts.map((post) => {
    const own = post.authors.flatMap((id) => accounts.get(id) ?? []);
    return {
      id: post.id,
      uris: [...post.actorUris, ...own.flatMap((names) => names.uris)].flatMap(followedAs),
      handles: own.flatMap((names) => names.handles),
    };
  });
  const found = new Set<string>();
  const uris = [...new Set(namesOf.flatMap((names) => names.uris))];
  for (const slice of chunk(uris, RETENTION_LIMITS.factsPerStatement)) {
    const rows = await tx.execute<{ uri: string }>(sql`
      select distinct remote_actor_uri as uri from federated_follows
      where remote_actor_uri = any(${textArray(slice)})
        and direction = 'outbound' and status in ('accepted', 'pending')
    `);
    for (const row of rows) found.add(row.uri);
  }
  const handles = await findHandleFollows(tx);
  for (const names of namesOf) {
    if (
      names.uris.some((uri) => found.has(uri)) ||
      names.handles.some((handle) => handles.has(handle))
    ) {
      followed.add(names.id);
    }
  }
  return followed;
}

export interface AccountStanding {
  /** Why an account keeps each post it keeps. A post not named is kept by none. */
  reasons: Map<string, PostKeepReason[]>;
  /** Every account asked about that is provably remote. */
  remote: Set<string>;
}

export interface AccountReader {
  /** The standing of these posts' accounts. Answers are reused for a while. */
  read(posts: readonly PostFacts[]): Promise<AccountStanding>;
  /**
   * Which of these posts their authors keep, asked of Oxy and this database
   * again with nothing remembered: the last question before a delete.
   */
  keptByAuthorsNow(posts: readonly PostFacts[]): Promise<Set<string>>;
  /** Oxy requests made so far. */
  requests(): number;
  /** The names Oxy gave for the accounts read, for the delete's own follow check. */
  identities(): IdentityNames;
}

export interface AccountReaderOptions {
  lookup?: typeof lookupOxyUsers;
  now?: () => number;
  /** The most Oxy requests this reader may make. */
  maxRequests?: number;
}

/** What Oxy adds to a user on a bulk read. */
interface LinkedUser {
  externalIdentities?: ReadonlyArray<{
    actorUri?: string;
    transportAcct?: string;
    canonicalAcct?: string;
  }>;
  redirectedUserIds?: readonly string[];
}

interface Memory {
  since: number;
  followers: Map<string, number | undefined>;
  /** Accounts with others linked to them. */
  linked: Set<string>;
  identities: Map<string, AccountNames>;
  classify: ReturnType<typeof createRemoteAccountClassifier>;
}

/** Rejects when Oxy cannot answer, or may not be asked any more. */
export function createAccountReader(options: AccountReaderOptions = {}): AccountReader {
  const lookup = boundedUserLookup(options.lookup ?? lookupOxyUsers, OXY_TIMEOUT_MS);
  const now = options.now ?? Date.now;
  const maxRequests = options.maxRequests ?? RETENTION_LIMITS.maxOxyRequestsPerNight;
  let requests = 0;
  let failure: Error | undefined;

  /** An empty memory of accounts, good from now. */
  const remember = (): Memory => {
    const followers = new Map<string, number | undefined>();
    const linked = new Set<string>();
    const identities = new Map<string, AccountNames>();
    const classify = createRemoteAccountClassifier(async (ids, source) => {
      const needed = Math.ceil(ids.length / ACCOUNTS_PER_REQUEST);
      if (requests + needed > maxRequests) {
        failure = new RetentionOxyBudgetError();
        throw failure;
      }
      requests += needed;
      try {
        const answer = await lookup(ids, source, { counts: true });
        for (const user of answer.found) {
          const id = String(user.id);
          const { externalIdentities = [], redirectedUserIds = [] } = user as LinkedUser;
          followers.set(id, user._count?.followers);
          if (redirectedUserIds.length > 0) linked.add(id);
          identities.set(id, {
            uris: externalIdentities.flatMap((identity) => identity.actorUri ?? []),
            handles: externalIdentities.flatMap((identity) =>
              [identity.transportAcct, identity.canonicalAcct].flatMap((acct) => acct ?? []),
            ),
          });
        }
        if (answer.failed.length > 0) failure = new RetentionAccountsUnknownError();
        return answer;
      } catch (error) {
        failure = new RetentionAccountsUnknownError();
        throw error;
      }
    });
    return { since: now(), followers, linked, identities, classify };
  };
  let memory = remember();

  const classifyAll = async (from: Memory, ids: readonly string[]): Promise<Set<string>> => {
    failure = undefined;
    const remote = new Set<string>();
    // In slices, so one Oxy read's deadline never covers a whole thread's likers.
    for (const slice of chunk([...new Set(ids)], RETENTION_LIMITS.accountsPerRead)) {
      for (const id of await from.classify(slice)) remote.add(id);
      if (failure) throw failure;
    }
    return remote;
  };

  const followedIn = (posts: readonly PostFacts[], identities?: IdentityNames) =>
    withStatementTimeout(RETENTION_LIMITS.statementTimeoutMs, (tx) =>
      findFollowedHere(posts, tx, identities),
    );

  const read = async (from: Memory, posts: readonly PostFacts[]): Promise<AccountStanding> => {
    const reasons = new Map<string, PostKeepReason[]>();
    // This database first: what it settles is not asked of Oxy.
    for (const id of await followedIn(posts)) reasons.set(id, ['followed']);

    const open = posts.filter((post) => !reasons.has(post.id));
    const remote = await classifyAll(
      from,
      open.flatMap((post) => [...post.authors, ...post.engaged]),
    );
    // Again under every name Oxy gave for their authors.
    const named = open.filter((post) =>
      post.authors.some((id) => {
        const names = from.identities.get(id);
        return Boolean(names && names.uris.length + names.handles.length > 0);
      }),
    );
    const alsoFollowed =
      named.length > 0 ? await followedIn(named, from.identities) : new Set<string>();

    for (const post of open) {
      const kept: PostKeepReason[] = [];
      if ([...post.authors, ...post.engaged].some((id) => !remote.has(id))) {
        kept.push('localAccount');
      }
      // A count Oxy did not send is not a zero.
      const followedInOxy = post.authors.some(
        (id) => remote.has(id) && (from.followers.get(id) !== 0 || from.linked.has(id)),
      );
      if (followedInOxy || alsoFollowed.has(post.id)) kept.push('followed');
      if (kept.length > 0) reasons.set(post.id, kept);
    }
    return { reasons, remote };
  };

  return {
    async read(posts) {
      if (now() - memory.since >= RETENTION_LIMITS.accountMemoryMs) memory = remember();
      return read(memory, posts);
    },
    async keptByAuthorsNow(posts) {
      // Likers and mentions are not asked again: a new one is seen by the delete.
      const authorsOnly = posts.map((post) => ({ ...post, engaged: [] }));
      return new Set((await read(remember(), authorsOnly)).reasons.keys());
    },
    requests: () => requests,
    identities: () => memory.identities,
  };
}
