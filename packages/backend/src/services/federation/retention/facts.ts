/**
 * What the retention rules know about posts, read by primary key in a bounded
 * number of statements per batch. Every probe of another table is a correlated
 * `EXISTS` on that table's index, and nothing here walks `posts`.
 */

import { chunk } from '@oxy.so/utils/text';
import { type SQL, sql } from 'drizzle-orm';
import { withStatementTimeout } from '../../../utils/withStatementTimeout';
import type { PostKeepReason } from './policy';
import { RETENTION_LIMITS } from './limits';

/** A list of ids as ONE `text[]` parameter, however many there are. */
export function textArray(ids: readonly string[]): SQL {
  return sql`${sql.param([...ids])}::text[]`;
}

/** The three names a post is referred to by: its id and its two source URIs. */
const POST_KEYS = sql`array[p.id, p.federation_activity_id, p.federation_url]`;

/** Whether the post aliased `row` is native: it carries no federation provenance. */
export function isNative(row: SQL): SQL {
  return sql`(${row}.federation_actor_uri is null and ${row}.federation_activity_id is null)`;
}

export type ReferenceColumn = 'repost_of' | 'quote_of' | 'parent_post_id' | 'thread_id';

/**
 * The posts `c` pointing at `target` through `column`, in the order of that
 * column's index. ALWAYS read them in that order with a limit: asked as a bare
 * `EXISTS`, a planner that overestimates how many point there walks the whole of
 * `posts` hoping to meet one early.
 */
export function referrers(column: ReferenceColumn, target: SQL, columns: SQL, limit: number): SQL {
  const indexOrder: Record<ReferenceColumn, SQL> = {
    repost_of: sql`c.created_at desc nulls last`,
    quote_of: sql`c.created_at desc nulls last`,
    parent_post_id: sql`c.visibility, c.status`,
    thread_id: sql`c.oxy_user_id`,
  };
  return sql`select ${columns} from posts c where c.${sql.identifier(column)} = ${target}
    order by ${indexOrder[column]} limit ${sql.raw(String(limit))}`;
}

/** Whether another post points at `p` through `column`. */
const pointedAt = (column: ReferenceColumn): SQL =>
  column === 'thread_id'
    ? // A thread root may carry its own id: that is not somebody threading under it.
      sql`(select r.id from (${referrers(column, sql`p.id`, sql`c.id`, 2)}) r
        where r.id <> p.id limit 1) is not null`
    : sql`(${referrers(column, sql`p.id`, sql`c.id`, 1)}) is not null`;

type SqlReason = Extract<
  PostKeepReason,
  | 'local'
  | 'notPublic'
  | 'pinnedOrCurated'
  | 'bookmarked'
  | 'referenced'
  | 'referencesLocal'
  | 'notified'
  | 'moderation'
  | 'feature'
  | 'interacted'
  | 'seen'
  | 'held'
  | 'unlinkedReply'
>;

/**
 * The reasons the database can answer alone, each a boolean over the post aliased
 * `p`. The DELETE evaluates the same ones again (`./removal.ts`).
 */
export const SQL_RULES: Readonly<Record<SqlReason, SQL>> = {
  local: isNative(sql`p`),
  notPublic: sql`(p.visibility <> 'public' or p.status <> 'published')`,
  pinnedOrCurated: sql`(p.metadata_is_pinned or coalesce(p.curated, false))`,
  bookmarked: sql`exists (select 1 from bookmarks b where b.post_id = p.id)`,
  // One probe per column so each uses its own index.
  referenced: sql`(${pointedAt('repost_of')} or ${pointedAt('quote_of')}
    or ${pointedAt('parent_post_id')} or ${pointedAt('thread_id')})`,
  referencesLocal: sql`exists (select 1 from posts t
    where t.id in (p.repost_of, p.quote_of, p.parent_post_id, p.thread_id)
      and ${isNative(sql`t`)})`,
  notified: sql`exists (select 1 from notifications n
    where n.entity_type in ('post', 'reply') and n.entity_id = p.id)`,
  moderation: sql`(exists (select 1 from reports r
      where r.reported_type in ('post', 'comment') and r.reported_id = p.id)
    or exists (select 1 from content_labels cl where cl.target_type = 'post' and cl.target_id = p.id)
    or exists (select 1 from moderation_enforcements me
      where me.subject_type in ('post', 'comment') and me.subject_id = p.id))`,
  // A boost is money behind the post and a payment of somebody's: the pot, each
  // contribution (paid or not) and each delivery keep it, whatever the balance.
  feature: sql`(exists (select 1 from polls pl where pl.post_id = p.id)
    or exists (select 1 from post_boost_pots bp where bp.post_id = p.id)
    or exists (select 1 from post_boost_contributions bc where bc.post_id = p.id)
    or exists (select 1 from post_boost_impressions bi where bi.post_id = p.id)
    or exists (select 1 from event_attendance ea where ea.post_id = p.id)
    or exists (select 1 from articles a where a.post_id = p.id)
    or exists (select 1 from commerce_post_daily_metrics cm where cm.post_id = p.id)
    or exists (select 1 from postgates pg where pg.post_id = p.id)
    or exists (select 1 from postgates pg where pg.post_uri = any(${POST_KEYS}))
    or exists (select 1 from threadgates tg where tg.post_id = p.id)
    or exists (select 1 from threadgates tg where tg.post_uri = any(${POST_KEYS}))
    or exists (select 1 from post_corrections pc where pc.post_id = p.id)
    or exists (select 1 from post_equivalence_members em where em.post_id = p.id)
    or exists (select 1 from post_imports pi where pi.post_id = p.id))`,
  // A translation is made when somebody here asks for it, and a quality signal
  // is a person's or a jury's judgement of this post.
  interacted: sql`(exists (select 1 from feed_interactions fi
      where fi.post_uri = any(${POST_KEYS}) and fi.event <> 'impression')
    or coalesce(cardinality(p.translated_languages), 0) > 0
    or exists (select 1 from quality_signals qs where qs.post_id = p.id))`,
  // `./holds.ts`: touched through something not recorded here, or named by an
  // unlinked reply somebody here touched (its siblings name the same parent).
  held: sql`(exists (select 1 from post_retention_holds h where h.ref = any(array[
      p.id, p.federation_activity_id, p.federation_url,
      case when p.parent_post_id is null then p.federation_in_reply_to end]))
    or exists (select 1 from post_source_keys k
      join post_retention_holds h on h.ref = k.source_key where k.post_id = p.id))`,
  // Scrolled past. Not an interaction: it keeps the post only while the log
  // entry lasts, and nothing is held for it.
  seen: sql`exists (select 1 from feed_interactions fi
    where fi.post_uri = any(${POST_KEYS}) and fi.event = 'impression')`,
  // A reply linked to nothing: no parent, no thread. The other replies to what it
  // answers cannot be found from here (`federation_in_reply_to` has no index), so
  // whether it is in the conversation around a kept post cannot be told.
  unlinkedReply: sql`(p.is_reply and p.parent_post_id is null and p.thread_id is null)`,
};

const SQL_REASONS = Object.keys(SQL_RULES) as SqlReason[];

const anyOf = (rules: readonly SQL[]): SQL =>
  sql.join(
    rules.map((rule) => sql`(${rule})`),
    sql` or `,
  );

/** Any SQL rule holds. */
export const ANY_SQL_RULE = anyOf(Object.values(SQL_RULES));

/**
 * Any rule that keeps a post for good holds: all but `referenced`, since a remote
 * reply keeps nobody.
 */
export const ANY_PERMANENT_SQL_RULE = anyOf(
  SQL_REASONS.filter((name) => name !== 'referenced').map((name) => SQL_RULES[name]),
);

/**
 * Whether a native post replies to, quotes or reposts `target`, or too many posts
 * do to tell.
 */
export function referredToHere(target: SQL): SQL {
  const { maxReferrers } = RETENTION_LIMITS.conversation;
  const provenance = sql`c.federation_actor_uri, c.federation_activity_id`;
  return anyOf(
    (['parent_post_id', 'quote_of', 'repost_of'] as const).map(
      (column) => sql`
        (select count(*) > ${maxReferrers} or coalesce(bool_or(${isNative(sql`r`)}), false)
         from (${referrers(column, target, provenance, maxReferrers + 1)}) r)`,
    ),
  );
}

export interface PostFacts {
  id: string;
  type: string;
  createdAt: Date;
  /** The import ledger's row, when there is one. */
  ledgerAt: Date | null;
  ownerId: string | null;
  parentPostId: string | null;
  quoteOf: string | null;
  repostOf: string | null;
  threadId: string | null;
  /** The parent's URI, for a reply whose parent was never linked. */
  inReplyTo: string | null;
  /** The actors it arrived from: its own, and every other transport's copy. */
  actorUris: string[];
  /** The URIs it is known by elsewhere. */
  uris: string[];
  /** Who wrote it or where it was written: a follow of any of these keeps it. */
  authors: string[];
  /** Who liked it or is mentioned by it: only their being local keeps it. */
  engaged: string[];
  /** What the database alone says keeps it. */
  reasons: PostKeepReason[];
  /** For the quality judge. */
  title: string | null;
  structured: boolean;
}

const date = (value: unknown): Date => new Date(value as string);
const text = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;
const present = (values: unknown[]): string[] => values.flatMap((value) => text(value) ?? []);

/**
 * Whether the accounts of a post still decide anything: no, once a reason that
 * keeps it for good holds. `referenced` is not one: a conversation reads past it.
 */
function peopleMatter(reasons: readonly PostKeepReason[]): boolean {
  return reasons.every((reason) => reason === 'referenced');
}

/**
 * The facts of the posts among `ids` that exist. A long list (the replies of
 * several threads) is read in slices, so no statement grows with it.
 */
export async function loadFacts(ids: readonly string[]): Promise<PostFacts[]> {
  const facts: PostFacts[] = [];
  for (const slice of chunk([...ids], RETENTION_LIMITS.factsPerStatement)) {
    facts.push(...(await loadFactsSlice(slice)));
  }
  return facts;
}

async function loadFactsSlice(ids: readonly string[]): Promise<PostFacts[]> {
  const flags = sql.join(
    SQL_REASONS.map((name) => sql`(${SQL_RULES[name]}) as ${sql.identifier(name)}`),
    sql`, `,
  );
  return withStatementTimeout(RETENTION_LIMITS.statementTimeoutMs, async (tx) => {
    const rows = await tx.execute<Record<string, unknown>>(sql`
      select p.id, p.type, p.created_at, p.oxy_user_id, p.community_oxy_user_id,
        p.written_by_oxy_user_id, p.parent_post_id, p.quote_of, p.repost_of, p.thread_id,
        p.federation_in_reply_to, p.federation_actor_uri, p.federation_activity_id,
        p.federation_url, p.content_title,
        (p.content_poll_id is not null or p.content_article_id is not null
          or p.content_article_title is not null or p.content_event_id is not null
          or p.content_room_id is not null
          or p.content_podcast_syra_id is not null) as structured,
        (select i.created_at from federation_post_imports i where i.post_id = p.id) as ledger_at,
        ${flags}
      from posts p
      where p.id = any(${textArray(ids)})
    `);

    const facts = rows.map((row): PostFacts => {
      const ownerId = text(row.oxy_user_id);
      const reasons: PostKeepReason[] = SQL_REASONS.filter((name) => row[name] === true);
      return {
        id: String(row.id),
        type: String(row.type),
        createdAt: date(row.created_at),
        ledgerAt: row.ledger_at ? date(row.ledger_at) : null,
        ownerId,
        parentPostId: text(row.parent_post_id),
        quoteOf: text(row.quote_of),
        repostOf: text(row.repost_of),
        threadId: text(row.thread_id),
        inReplyTo: text(row.federation_in_reply_to),
        actorUris: present([row.federation_actor_uri]),
        uris: present([row.federation_activity_id, row.federation_url]),
        authors: present([ownerId, row.community_oxy_user_id, row.written_by_oxy_user_id]),
        engaged: [],
        reasons,
        title: text(row.content_title),
        structured: row.structured === true,
      };
    });

    const byId = new Map(facts.map((fact) => [fact.id, fact]));
    const open = facts.filter((fact) => peopleMatter(fact.reasons)).map((fact) => fact.id);
    if (open.length === 0) return facts;

    const people = await tx.execute<{ post_id: string; value: string; kind: string }>(sql`
      select post_id, oxy_user_id as value, 'author' as kind
        from post_authorships where post_id = any(${textArray(open)})
      union all
      select post_id, user_id, 'engaged' from likes where post_id = any(${textArray(open)})
      union all
      select post_id, oxy_user_id, 'engaged'
        from post_mentions where post_id = any(${textArray(open)})
      union all
      select post_id, actor_uri, 'actor'
        from post_transport_copies where post_id = any(${textArray(open)})
    `);
    for (const row of people) {
      const fact = byId.get(row.post_id);
      if (!fact) continue;
      if (row.kind === 'author') fact.authors.push(row.value);
      else if (row.kind === 'engaged') fact.engaged.push(row.value);
      else fact.actorUris.push(row.value);
    }

    // `post_promotions` indexes only open promotions, and the outbox is asked
    // beside it: one read per batch, not one per post.
    const queued = await tx.execute<{ post_id: string; reason: PostKeepReason }>(sql`
      select distinct payload_post_id as post_id, 'pendingDelivery' as reason
        from engagement_outbox where payload_post_id = any(${textArray(open)})
      union all
      select distinct post_id, 'feature'
        from post_promotions where post_id = any(${textArray(open)})
    `);
    for (const row of queued) byId.get(row.post_id)?.reasons.push(row.reason);
    return facts;
  });
}
