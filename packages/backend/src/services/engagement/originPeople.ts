/**
 * What ONE viewer is shown of a page of people an imported post's own network
 * lists (`connectors/originEngagement/people`), after the list of likes or
 * reposts Mention holds. The page is shared by every viewer; everything about the
 * viewer is decided here, on each request:
 *
 *  - instance policy: nobody on a blocked domain, and none of our own users, who
 *    are in the local list already (their likes federate back to us);
 *  - the viewer's blocks, mutes and restrictions, through the Oxy account of a
 *    listed person when Oxy holds one under their id or their handle. One
 *    read-only lookup a page (two for the largest), which mints nothing; without
 *    its answer the page is not shown;
 *  - nobody twice: whoever the local list holds is left out.
 *
 * A person Oxy holds is returned as a `PostUser`, drawn like any account. Anybody
 * else is what the origin said about them, and gets an account only when a reader
 * opens them (`GET /federation/resolve`).
 */

import type { PostEngagementListKind, PostOriginPerson } from '@mention/shared-types';
import { and, eq, inArray } from 'drizzle-orm';
import {
  hasBlockedSource,
  isRefusedOriginPerson,
} from '../../connectors/originEngagement/personPolicy';
import type { OriginPersonRecord } from '../../connectors/originEngagement/peopleFetch';
import { type OriginTarget, originTarget } from '../../connectors/originEngagement/target';
import { lookupOxyIdentities } from '../../connectors/oxyIdentity';
import { config } from '../../config';
import type { PostRecord } from '../../db/posts/postRecord';
import { getDb } from '../../db/postgres';
import { likes } from '../../db/schema/engagement';
import { posts } from '../../db/schema/posts';
import { logger } from '../../utils/logger';
import { resolveUncachedAvatarUrl } from '../../utils/mediaResolver';
import { resolveUserSummaries } from '../posts/PostHydrationService';
import { loadEngagementCountPrivacy } from './engagementCountPrivacy';

/** The most identifiers one Oxy lookup takes. */
const LOOKUP_BATCH = 100;

type Identity = Awaited<ReturnType<typeof lookupOxyIdentities>>[number];

/** What Oxy answered for one listed person: under their id first, then their handle. */
interface Known {
  /** The account to draw them as, when Oxy holds one. */
  userId?: string;
  /** Every account id that is them, merged ones included. */
  ids: string[];
  sources: Identity['externalIdentities'];
}

/**
 * Who Oxy already holds among `people`. Both spellings are asked, so a block or a
 * local like is found when Oxy holds the person under one and not the other.
 */
async function knownAccounts(people: readonly OriginPersonRecord[]): Promise<Map<string, Known>> {
  const identifiers = [...new Set(people.flatMap((person) => [person.key, person.handle]))];
  const batches = Array.from({ length: Math.ceil(identifiers.length / LOOKUP_BATCH) }, (_, index) =>
    identifiers.slice(index * LOOKUP_BATCH, (index + 1) * LOOKUP_BATCH),
  );
  const answers = (await Promise.all(batches.map((batch) => lookupOxyIdentities(batch)))).flat();
  const byIdentifier = new Map(answers.map((identity) => [identity.identifier, identity]));
  return new Map(
    people.map((person) => {
      const found = [person.key, person.handle].flatMap((identifier) => {
        const identity = byIdentifier.get(identifier);
        return identity ? [identity] : [];
      });
      return [
        person.key,
        {
          userId: found.find((identity) => identity.userId)?.userId ?? undefined,
          ids: found.flatMap((identity) =>
            identity.userId ? [identity.userId, ...identity.redirectedUserIds] : [],
          ),
          sources: found.flatMap((identity) => identity.externalIdentities),
        },
      ];
    }),
  );
}

/** Whoever of `userIds` the local list of this post already holds. */
async function listedLocally(
  postId: string,
  kind: PostEngagementListKind,
  userIds: string[],
): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  if (kind === 'likes') {
    // One seek per id on the unique `(user_id, post_id)` index.
    const rows = await getDb()
      .select({ userId: likes.userId })
      .from(likes)
      .where(and(inArray(likes.userId, userIds), eq(likes.postId, postId), eq(likes.value, 1)));
    return new Set(rows.map((row) => row.userId));
  }
  // The rows `GET /posts/:id/reposts` lists.
  const rows = await getDb()
    .select({ userId: posts.oxyUserId })
    .from(posts)
    .where(
      and(
        eq(posts.repostOf, postId),
        inArray(posts.oxyUserId, userIds),
        eq(posts.visibility, 'public'),
        eq(posts.status, 'published'),
      ),
    );
  return new Set(rows.flatMap((row) => (row.userId ? [row.userId] : [])));
}

/**
 * Where the people who liked or reposted `post` can be read, or `undefined` when
 * there is no such list to show: the switch is off, the post has no origin of its
 * own, or the post or its author hides that count (a list of people is a count).
 */
export async function originListTarget(
  post: PostRecord,
  kind: PostEngagementListKind,
): Promise<OriginTarget | undefined> {
  if (config.federation.originPeople === 'off' || post.metadata.hideEngagementCounts) {
    return undefined;
  }
  const target = originTarget(post);
  if (!target) return undefined;
  const privacy = await loadEngagementCountPrivacy(post.oxyUserId);
  const hidden = kind === 'likes' ? privacy.hideLikeCounts : privacy.hideShareCounts;
  return hidden ? undefined : target;
}

export interface PresentedOriginPeople {
  people: PostOriginPerson[];
  /** Somebody listed is withheld from this viewer; whoever the local list holds aside. */
  omitted: boolean;
}

/**
 * `records` as this viewer sees them, or `null` when who they are could not be
 * checked.
 */
export async function presentOriginPeople(input: {
  postId: string;
  kind: PostEngagementListKind;
  records: readonly OriginPersonRecord[];
  /** The accounts the viewer blocked, muted or restricted. */
  excluded: ReadonlySet<string>;
}): Promise<PresentedOriginPeople | null> {
  const { postId, kind, excluded } = input;
  const listed = [...new Map(input.records.map((record) => [record.key, record])).values()];
  const allowed = listed.filter((record) => !isRefusedOriginPerson(record));
  const refused = listed.length > allowed.length;
  if (allowed.length === 0) return { people: [], omitted: refused };

  let accounts: Map<string, Known>;
  try {
    accounts = await knownAccounts(allowed);
  } catch (error) {
    logger.warn('[OriginEngagement] could not check who a list names', {
      error: error instanceof Error ? error.message : String(error),
    });
    return null;
  }

  const idsOf = (record: OriginPersonRecord) => accounts.get(record.key)?.ids ?? [];
  const visible = allowed.filter(
    (record) =>
      !idsOf(record).some((id) => excluded.has(id)) &&
      // Every transport of the same person is held to the instance policy.
      !hasBlockedSource(accounts.get(record.key)?.sources ?? []),
  );

  const local = await listedLocally(postId, kind, [...new Set(visible.flatMap(idsOf))]);
  const seen = new Set<string>();
  const kept = visible.filter((record) => {
    if (idsOf(record).some((id) => local.has(id))) return false;
    // Two transports of one person on one page are one person.
    const userId = accounts.get(record.key)?.userId;
    if (!userId) return true;
    if (seen.has(userId)) return false;
    seen.add(userId);
    return true;
  });

  const summaries = await resolveUserSummaries([...seen]);
  const people = kept.map((record) => {
    const userId = accounts.get(record.key)?.userId;
    // An account Oxy cannot show just now is drawn from the origin's own words.
    const user = userId ? summaries.get(userId)?.user : undefined;
    return {
      key: record.key,
      handle: user?.username ?? record.handle,
      resolve: record.resolve,
      displayName: record.displayName,
      avatar: user || !record.avatarUrl ? undefined : resolveUncachedAvatarUrl(record.avatarUrl),
      user: user?.username ? user : undefined,
    };
  });
  return { people, omitted: refused || allowed.length > visible.length };
}
