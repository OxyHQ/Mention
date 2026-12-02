/** The rows of `account_quality`: one note per account the judge has read. */

import { and, eq, gt, inArray, lt, notInArray, sql } from 'drizzle-orm';
import type { DatabaseOrTransaction } from '../postgres';
import { federatedActors } from '../schema/federation';
import { posts } from '../schema/posts';
import { accountQuality } from '../schema/quality';

export type AccountNoteRow = typeof accountQuality.$inferSelect;

export async function findAccountNotes(
  oxyUserIds: readonly string[],
  executor: DatabaseOrTransaction,
): Promise<AccountNoteRow[]> {
  if (oxyUserIds.length === 0) return [];
  return executor
    .select()
    .from(accountQuality)
    .where(inArray(accountQuality.oxyUserId, [...oxyUserIds]));
}

/**
 * The notes of remote accounts, by the actor URI (or DID) an import knows them
 * by: one unique-index probe of `federated_actors` and one of this table's key
 * per URI.
 */
export function actorAccountNotesQuery(
  input: { actorUris: readonly string[]; revision: number; reviewedAfter: Date },
  executor: DatabaseOrTransaction,
) {
  return executor
    .select({
      uri: federatedActors.uri,
      sample: accountQuality.sample,
      shortCaptionImages: accountQuality.shortCaptionImages,
    })
    .from(federatedActors)
    .innerJoin(accountQuality, eq(accountQuality.oxyUserId, federatedActors.oxyUserId))
    .where(
      and(
        inArray(federatedActors.uri, [...input.actorUris]),
        eq(accountQuality.revision, input.revision),
        gt(accountQuality.reviewedAt, input.reviewedAfter),
      ),
    );
}

/**
 * Store these notes in one statement; returns the rows written. A note is written
 * only while its account still has a published public post (one probe of
 * `posts_owner_chrono_idx` each), so a note computed just before an erasure or a
 * channel deletion cannot name the account again afterwards. An older reading
 * never replaces a newer one.
 */
export async function writeAccountNotes(
  notes: readonly AccountNoteRow[],
  executor: DatabaseOrTransaction,
): Promise<number> {
  if (notes.length === 0) return 0;
  const column = <K extends keyof AccountNoteRow>(key: K) => notes.map((note) => note[key]);
  const written = await executor.execute(sql`
    insert into ${accountQuality}
      (oxy_user_id, sample, short_caption_images, junk, revision, reviewed_at)
    select note.oxy_user_id, note.sample, note.short_caption_images, note.junk,
      note.revision, note.reviewed_at::timestamptz
    from unnest(
      ${sql.param(column('oxyUserId'))}::text[],
      ${sql.param(column('sample'))}::int[],
      ${sql.param(column('shortCaptionImages'))}::int[],
      ${sql.param(column('junk'))}::int[],
      ${sql.param(column('revision'))}::int[],
      ${sql.param(notes.map((note) => note.reviewedAt.toISOString()))}::text[]
    ) as note(oxy_user_id, sample, short_caption_images, junk, revision, reviewed_at)
    where exists (
      select 1 from ${posts}
      where ${posts.oxyUserId} = note.oxy_user_id
        and ${posts.visibility} = 'public'
        and ${posts.status} = 'published'
    )
    order by note.oxy_user_id
    on conflict (oxy_user_id) do update set
      sample = excluded.sample,
      short_caption_images = excluded.short_caption_images,
      junk = excluded.junk,
      revision = excluded.revision,
      reviewed_at = excluded.reviewed_at
    where ${accountQuality.reviewedAt} < excluded.reviewed_at
    returning oxy_user_id
  `);
  return written.length;
}

export async function deleteAccountNotes(
  oxyUserIds: readonly string[],
  executor: DatabaseOrTransaction,
): Promise<number> {
  if (oxyUserIds.length === 0) return 0;
  const gone = await executor
    .delete(accountQuality)
    .where(inArray(accountQuality.oxyUserId, [...oxyUserIds]))
    .returning({ oxyUserId: accountQuality.oxyUserId });
  return gone.length;
}

/**
 * The accounts whose note weighs against them and was read before `reviewedBefore`,
 * oldest first, off `account_quality_review_due_idx`. `junk > 0` is spelled in the
 * statement: a bound parameter would not match the partial index.
 */
export function accountsDueForReviewQuery(
  input: { reviewedBefore: Date; limit: number; excluding?: readonly string[] },
  executor: DatabaseOrTransaction,
) {
  return executor
    .select({ oxyUserId: accountQuality.oxyUserId })
    .from(accountQuality)
    .where(
      and(
        sql`${accountQuality.junk} > 0`,
        lt(accountQuality.reviewedAt, input.reviewedBefore),
        input.excluding?.length
          ? notInArray(accountQuality.oxyUserId, [...input.excluding])
          : undefined,
      ),
    )
    .orderBy(accountQuality.reviewedAt)
    .limit(input.limit);
}

export async function findAccountNote(
  oxyUserId: string,
  executor: DatabaseOrTransaction,
): Promise<AccountNoteRow | undefined> {
  const [row] = await executor
    .select()
    .from(accountQuality)
    .where(eq(accountQuality.oxyUserId, oxyUserId));
  return row;
}
