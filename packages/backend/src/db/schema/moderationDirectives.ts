/**
 * What Mention did with each moderation directive Oxy sent it (`applied_moderation_directives`),
 * and the territorial restrictions those directives put on posts (`post_geo_restrictions`).
 *
 * Oxy cannot act on content it does not host (a Mention post, text included), so it
 * sends the application a directive and reads the application's acknowledgement
 * (`services/moderation/directives/`, oxy `docs/moderation/legal-flows-design.md` §1.5).
 *
 *  - `applied_moderation_directives.id` IS Oxy's directive id (a uuid v7, caller-supplied,
 *    so no generator): the primary key is the idempotency key. Several ECS tasks and a
 *    leader hand-over can deliver the same directive twice, and the second insert is the
 *    one that finds the row there. Everything a directive changes locally is written in
 *    the SAME transaction as its row, so a row without its effect (or the reverse) cannot
 *    exist.
 *  - `post_geo_restrictions` is what the serving paths read: one indexed lookup per batch
 *    of posts, only for a reader whose country is proven (`utils/readerCountry.ts`).
 *    `lifted_at` keeps the row after a `restore` (an audit trail, and the directive's own
 *    row still names it), so "restricted" is `lifted_at is null`.
 *
 * The cursor of Oxy's feed is a row of `oxy_account_event_cursors` (feed
 * `moderation-directives`), like every other Oxy pull feed.
 */

import { sql } from 'drizzle-orm';
import { check, index, pgTable, text } from 'drizzle-orm/pg-core';
import { createdAt, generatedId, inList, timestamptz } from '@oxy.so/db';
import { posts } from './posts';

/** `ModerationDirectiveAction`, as Oxy sends it. */
export const DIRECTIVE_ACTIONS = ['restrict', 'geo_restrict', 'restore'] as const;
export type DirectiveAction = (typeof DIRECTIVE_ACTIONS)[number];

/** What Mention answered to Oxy for the directive (the ack's `outcome`). */
export const DIRECTIVE_OUTCOMES = ['applied', 'already', 'not_found'] as const;
export type DirectiveOutcome = (typeof DIRECTIVE_OUTCOMES)[number];

export const appliedModerationDirectives = pgTable(
  'applied_moderation_directives',
  {
    /** Oxy's directive id (uuid v7, so id order is Oxy's feed order). Caller-supplied: this IS the dedupe. */
    id: text().primaryKey(),
    action: text({ enum: DIRECTIVE_ACTIONS }).notNull(),
    /** Opaque to Oxy: `post` + a post id, or `account` + an Oxy account id. */
    entityType: text().notNull(),
    entityId: text().notNull(),
    /** The directive a `restore` reverses. Not a foreign key: it may never have reached this table. */
    supersedesId: text(),
    outcome: text({ enum: DIRECTIVE_OUTCOMES }).notNull(),
    /** Why nothing was changed (an account-level directive, an expired one). Null when something was. */
    skippedReason: text(),
    /** The post's status before a `restrict`, which the `restore` puts back. */
    previousPostStatus: text(),
    /** The post's author (their Oxy account id), as the ack named them. Null for no author. */
    authorOxyUserId: text(),
    /**
     * The statement Oxy tells the author with: what the directive carried, then what the ack
     * answered. Stored only; mirroring it into notifications is a separate step.
     */
    statementId: text(),
    effectiveAt: timestamptz(),
    expiresAt: timestamptz(),
    /** When Mention changed (or found changed) the entity: the ack's `appliedAt`. */
    appliedAt: timestamptz().notNull().defaultNow(),
    createdAt: createdAt(),
  },
  (t) => [
    check(
      'applied_moderation_directives_action_check',
      sql`${t.action} in (${sql.raw(inList(DIRECTIVE_ACTIONS))})`,
    ),
    check(
      'applied_moderation_directives_outcome_check',
      sql`${t.outcome} in (${sql.raw(inList(DIRECTIVE_OUTCOMES))})`,
    ),
    // "The directives of this entity, oldest first": a restore reads what else still restricts a post.
    index('applied_moderation_directives_entity_idx').on(t.entityType, t.entityId, t.createdAt),
    // A restore finds the directive it reverses.
    index('applied_moderation_directives_supersedes_idx').on(t.supersedesId),
  ],
);

export const postGeoRestrictions = pgTable(
  'post_geo_restrictions',
  {
    id: generatedId(),
    postId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    /** ISO 3166-1 alpha-2 codes where the post is not served. */
    countries: text().array().notNull(),
    /** The `geo_restrict` directive that made it: one restriction per directive. */
    directiveId: text()
      .notNull()
      .unique('post_geo_restrictions_directive_id_key')
      .references(() => appliedModerationDirectives.id, { onDelete: 'cascade' }),
    createdAt: createdAt(),
    /** Set by the directive's `restore`. Null while the post is restricted. */
    liftedAt: timestamptz(),
  },
  (t) => [
    // The serving read: the posts of a batch that are restricted somewhere.
    index('post_geo_restrictions_active_post_idx').on(t.postId).where(sql`${t.liftedAt} is null`),
    // An empty list restricts nothing and would read as a restriction: refuse it. The codes are
    // normalized to upper-case alpha-2 at the call site (CONVENTIONS.md: normalization lives there).
    check('post_geo_restrictions_countries_check', sql`cardinality(${t.countries}) > 0`),
  ],
);
