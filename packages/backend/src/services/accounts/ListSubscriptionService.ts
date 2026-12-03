/**
 * List Subscription Service
 *
 * Owns the "follow a list" (subscribe) domain boundary. Following a list is a
 * SUBSCRIPTION: the subscriber sees posts from the list's members in their main
 * feed WITHOUT establishing any follow relationship with those members. It never
 * touches follower/following counts.
 *
 * Two responsibilities:
 *  1. Maintain `account_lists.subscriber_count` atomically when a 'list'
 *     `entity_follows` row is created/removed.
 *  2. Resolve the deduplicated set of member oxyUserIds across all lists a user
 *     subscribes to, for merging into the main feed's author candidate set.
 */

import { and, eq, gt, sql } from 'drizzle-orm';
import { getDb } from '../../db/postgres';
import { accountListMembers, accountLists } from '../../db/schema/lists';
import { entityFollows } from '../../db/schema/engagement';
import { canViewListCondition } from './listAccess';
import { logger } from '../../utils/logger';

/** `entity_follows.entity_type` value for list subscriptions. */
export const LIST_ENTITY_TYPE = 'list';

/**
 * Upper bound on the number of distinct lists a user's subscriptions are resolved
 * from when building the main feed. A user may subscribe to many lists; resolving
 * an unbounded number would balloon the feed candidate query. Truncation is logged.
 */
export const MAX_SUBSCRIBED_LISTS_FOR_FEED = 200;

/**
 * Upper bound on the number of extra author ids contributed to the main feed from
 * subscribed lists. Keeps the author set (and the resulting feed query) within
 * sane limits even when subscribed lists are very large. Truncation is logged.
 */
export const MAX_SUBSCRIBED_LIST_AUTHORS_FOR_FEED = 5000;

export class ListSubscriptionService {
  /**
   * Increment a list's subscriber count by one. Called when a 'list' entity
   * follow is successfully created. Best-effort: a count drift must never break
   * the follow operation, so failures are logged rather than thrown.
   *
   * No id-shape guard: ids are 24-char hex OR uuid v7, and a hex-only guard
   * would silently skip the maintenance for every uuid-keyed list. An id that
   * names no list simply updates no row.
   */
  async incrementSubscriberCount(listId: string): Promise<void> {
    try {
      await getDb()
        .update(accountLists)
        .set({ subscriberCount: sql`${accountLists.subscriberCount} + 1` })
        .where(eq(accountLists.id, listId));
    } catch (error) {
      logger.error('[ListSubscriptionService] Failed to increment subscriberCount', {
        listId,
        error,
      });
    }
  }

  /**
   * Decrement a list's subscriber count by one, flooring at zero. Called when a
   * 'list' entity follow is removed. Best-effort, same rationale as increment,
   * and the same reason for carrying no id-shape guard.
   */
  async decrementSubscriberCount(listId: string): Promise<void> {
    try {
      // Floor at zero in the PREDICATE, not with `greatest(...)`: a row already
      // at zero must not be touched at all — `updated_at` is a sort
      // key for `GET /lists`, so a no-op write would reshuffle the list order.
      // `account_lists_subscriber_count_check` refuses a negative value anyway.
      await getDb()
        .update(accountLists)
        .set({ subscriberCount: sql`${accountLists.subscriberCount} - 1` })
        .where(and(eq(accountLists.id, listId), gt(accountLists.subscriberCount, 0)));
    } catch (error) {
      logger.error('[ListSubscriptionService] Failed to decrement subscriberCount', {
        listId,
        error,
      });
    }
  }

  /**
   * Resolve the deduplicated set of member oxyUserIds across all lists the given
   * user subscribes to. Both the number of lists and the number of resolved
   * authors are capped, with a warning when either bound truncates the result.
   *
   * Re-checks list visibility per row rather than trusting the subscription. The
   * write path gates a new subscription, but a subscription outlives the state
   * it was created under: a list can be flipped to private after the fact, and
   * rows predating the gate are already in the table. Since membership is
   * inferable from whose posts land in the feed, the check has to be here — at
   * the point of use — not only at the point of subscription.
   *
   * @returns deduplicated member oxyUserIds (empty on no subscriptions)
   */
  async getSubscribedListMemberIds(userId: string): Promise<string[]> {
    // Take the oldest subscriptions before checking list access, so a deleted
    // or newly private list within the cap is not replaced by a newer one.
    // Reading access and membership in the same statement also gives them one
    // Postgres snapshot. The extra row at each limit detects truncation.
    const [result] = await getDb().execute<{ truncatedLists: boolean; memberIds: string[] }>(sql`
      with subscriptions (list_id, subscribed_at, follow_id) as (
        select ${entityFollows.entityId}, ${entityFollows.createdAt}, ${entityFollows.id}
        from ${entityFollows}
        where ${and(eq(entityFollows.userId, userId), eq(entityFollows.entityType, LIST_ENTITY_TYPE))}
        order by ${entityFollows.createdAt}, ${entityFollows.id}
        limit ${MAX_SUBSCRIBED_LISTS_FOR_FEED + 1}
      )
      select exists (
        select 1 from subscriptions offset ${MAX_SUBSCRIBED_LISTS_FOR_FEED}
      ) as "truncatedLists",
      array(
        select distinct ${accountListMembers.oxyUserId}
        from (
          select list_id from subscriptions
          order by subscribed_at, follow_id
          limit ${MAX_SUBSCRIBED_LISTS_FOR_FEED}
        ) as selected_lists
        join ${accountLists} on ${accountLists.id} = selected_lists.list_id
        join ${accountListMembers} on ${accountListMembers.listId} = ${accountLists.id}
        where ${canViewListCondition(userId)}
        order by ${accountListMembers.oxyUserId}
        limit ${MAX_SUBSCRIBED_LIST_AUTHORS_FOR_FEED + 1}
      ) as "memberIds"
    `);

    if (result.truncatedLists) {
      logger.warn('[ListSubscriptionService] Subscribed-list count exceeds cap; truncating', {
        userId,
        subscribedLists: MAX_SUBSCRIBED_LISTS_FOR_FEED + 1,
        cap: MAX_SUBSCRIBED_LISTS_FOR_FEED,
      });
    }

    if (result.memberIds.length > MAX_SUBSCRIBED_LIST_AUTHORS_FOR_FEED) {
      logger.warn(
        '[ListSubscriptionService] Subscribed-list author count exceeds cap; truncating',
        {
          userId,
          cap: MAX_SUBSCRIBED_LIST_AUTHORS_FOR_FEED,
        },
      );
      return result.memberIds.slice(0, MAX_SUBSCRIBED_LIST_AUTHORS_FOR_FEED);
    }

    return result.memberIds;
  }
}

export const listSubscriptionService = new ListSubscriptionService();
