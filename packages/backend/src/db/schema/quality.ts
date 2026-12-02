/**
 * What the quality judge (`services/quality/`) keeps: `post_quality` (the posts
 * whose verdict is not the default), `account_quality` (an account's note, read
 * from its recent posts) and `quality_signals` (what people and other judges say,
 * each revocable). `services/quality/store/` writes the first two behind
 * `QUALITY_STORE`.
 *
 * NO ROW MEANS NOTHING IS HELD AGAINST IT: not a post without a `post_quality`
 * row, and not an account without a note. Whatever consumes these must still never
 * hide what a person chose to see
 * (`mtn/feed/recommendation/viewerChoice.ts`).
 *
 * None of them is indexed on `posts`, and nothing here is copied to it.
 */

import { sql } from 'drizzle-orm';
import { check, index, pgTable, primaryKey, smallint, text, unique } from 'drizzle-orm/pg-core';
import { createdAt, generatedId, inList, timestamptz, updatedAt } from '@oxy.so/db';
import { posts } from './posts';

/**
 * Who judged a post: `rules` is the pure judge (`services/quality/judge.ts`),
 * `vision` a model that looks at the text and the picture. Each owns its own row,
 * so neither overwrites the other.
 */
export const POST_QUALITY_JUDGES = ['rules', 'vision'] as const;

export const QUALITY_VERDICTS = ['junk', 'keep'] as const;

/**
 * Where a signal came from: `jury` is a moderation decision about a post or an
 * account, `viewer` one person saying they want less of a post.
 */
export const QUALITY_SIGNAL_SOURCES = ['jury', 'viewer'] as const;

/** A note nobody has recomputed for this long goes: whoever needs it reads it again. */
export const ACCOUNT_QUALITY_RETENTION_SECONDS = 30 * 24 * 60 * 60;

/**
 * `post_quality`: ONLY the verdicts that differ from the default. The default of
 * a post is `keep`, so the rules store `junk` rows alone and delete theirs when a
 * post passes again. A `keep` row is another judge's, overruling them.
 *
 *  - `reason`: the judge's first reason. Each judge owns its vocabulary
 *    (`JunkReason` for the rules), so no CHECK names it.
 *  - `revision`: the judge's rules when it judged
 *    (`MtnConfig.feed.recommendationQuality.revision` for `rules`). A row of
 *    another revision says nothing.
 *
 * The primary key leads with `post_id`: it serves both the reads (by post ids)
 * and the cascade from `posts`.
 */
export const postQuality = pgTable(
  'post_quality',
  {
    postId: text()
      .notNull()
      .references(() => posts.id, { onDelete: 'cascade' }),
    judge: text({ enum: POST_QUALITY_JUDGES }).notNull(),
    verdict: text({ enum: QUALITY_VERDICTS }).notNull(),
    reason: text(),
    revision: smallint().notNull(),
    judgedAt: timestamptz().notNull(),
  },
  (t) => [
    primaryKey({ name: 'post_quality_pkey', columns: [t.postId, t.judge] }),
    check('post_quality_judge_check', sql`${t.judge} in (${sql.raw(inList(POST_QUALITY_JUDGES))})`),
    check(
      'post_quality_verdict_check',
      sql`${t.verdict} in (${sql.raw(inList(QUALITY_VERDICTS))})`,
    ),
    check(
      'post_quality_rules_exception_check',
      sql`${t.judge} <> 'rules' or ${t.verdict} = 'junk'`,
    ),
  ],
);

/**
 * `account_quality`: an account's note, what its recent original public posts look
 * like (`services/quality/accountNote.ts`). Stored as counts, never as a grade,
 * so a threshold change needs no rewrite. An account below the judge's minimum
 * sample has no row: it is new here and its posts are judged one by one.
 *
 *  - `sample`: original posts read.
 *  - `short_caption_images`: how many are short-captioned images.
 *  - `junk`: how many the judge rejects, knowing the two counts above.
 *  - `reviewed_at`: when the posts were last read.
 *
 * Native and fediverse accounts alike: the key is the Oxy account that wrote the
 * posts.
 */
export const accountQuality = pgTable(
  'account_quality',
  {
    /** An Oxy account id: no foreign key. */
    oxyUserId: text().primaryKey(),
    sample: smallint().notNull(),
    shortCaptionImages: smallint().notNull(),
    junk: smallint().notNull(),
    revision: smallint().notNull(),
    reviewedAt: timestamptz().notNull(),
  },
  (t) => [
    check(
      'account_quality_counts_check',
      sql`${t.sample} >= 0 and ${t.shortCaptionImages} between 0 and ${t.sample} and ${t.junk} between 0 and ${t.sample}`,
    ),
    // The expiry sweep (`db/expiry.ts`).
    index('account_quality_reviewed_at_idx').on(t.reviewedAt),
    // The quiet-hours review: the notes that weigh against somebody, oldest first.
    index('account_quality_review_due_idx').on(t.reviewedAt).where(sql`${t.junk} > 0`),
  ],
);

/**
 * `quality_signals`: what somebody other than the rules says about a post or an
 * account. A signal is never deleted to take it back: it is REVOKED
 * (`revoked_at`), so an appeal undoes exactly what the decision did and can be
 * undone itself.
 *
 *  - `source` / `source_ref` / `actor_oxy_user_id` name one signal, so recording
 *    it twice writes it once. `source_ref` is the source's own id for it: a case
 *    for `jury`, the post for `viewer`.
 *  - `post_id` and `subject_oxy_user_id`: what it is about. A post signal may
 *    name the author too; an account signal names no post. A post's signals go
 *    with the post.
 *  - `actor_oxy_user_id`: the person who said it. Only `viewer` signals have one.
 */
export const qualitySignals = pgTable(
  'quality_signals',
  {
    id: generatedId(),
    source: text({ enum: QUALITY_SIGNAL_SOURCES }).notNull(),
    sourceRef: text().notNull(),
    verdict: text({ enum: QUALITY_VERDICTS }).notNull(),
    reason: text(),
    postId: text().references(() => posts.id, { onDelete: 'cascade' }),
    /** An Oxy account id: no foreign key. */
    subjectOxyUserId: text(),
    /** An Oxy account id: no foreign key. */
    actorOxyUserId: text(),
    revokedAt: timestamptz(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    check(
      'quality_signals_source_check',
      sql`${t.source} in (${sql.raw(inList(QUALITY_SIGNAL_SOURCES))})`,
    ),
    check(
      'quality_signals_verdict_check',
      sql`${t.verdict} in (${sql.raw(inList(QUALITY_VERDICTS))})`,
    ),
    check(
      'quality_signals_subject_check',
      sql`${t.postId} is not null or ${t.subjectOxyUserId} is not null`,
    ),
    check(
      'quality_signals_actor_check',
      sql`(${t.source} = 'viewer') = (${t.actorOxyUserId} is not null)`,
    ),
    unique('quality_signals_source_key')
      .on(t.source, t.sourceRef, t.actorOxyUserId)
      .nullsNotDistinct(),
    index('quality_signals_post_id_idx').on(t.postId).where(sql`${t.postId} is not null`),
    index('quality_signals_subject_idx')
      .on(t.subjectOxyUserId)
      .where(sql`${t.subjectOxyUserId} is not null`),
    index('quality_signals_actor_idx')
      .on(t.actorOxyUserId)
      .where(sql`${t.actorOxyUserId} is not null`),
  ],
);
