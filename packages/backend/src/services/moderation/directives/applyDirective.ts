import { and, asc, eq, isNotNull, isNull, ne, sql } from 'drizzle-orm';
import { getDb, type DatabaseOrTransaction } from '../../../db/postgres';
import { posts } from '../../../db/schema/posts';
import { postMedia } from '../../../db/schema/postContent';
import {
  appliedModerationDirectives,
  postGeoRestrictions,
  type DirectiveOutcome,
} from '../../../db/schema/moderationDirectives';
import { isOxyFileId } from '../../media/MediaMetadataService';
import {
  MODERATION_DIRECTIVE_LIMITS,
  type ModerationDirectiveView,
} from '../legal/oxyModerationContract';
import {
  afterPostModerated,
  afterPostRestricted,
  writePostStatus,
  type PostStatus,
} from '../postModerationEffects';

/**
 * Carry out ONE moderation directive from Oxy (`oxy docs/moderation/legal-flows-design.md` §1.5)
 * and answer what the acknowledgement says.
 *
 * Everything a directive changes is written in ONE transaction with its row in
 * `applied_moderation_directives` (primary key = Oxy's directive id), so a redelivery, a
 * second ECS task or a leader hand-over finds the row and changes nothing. The caches and the
 * edge are told AFTER the commit (`postModerationEffects`), best-effort like every moderation
 * write: the row is the enforcement.
 *
 * What each action does to a POST:
 *  - `restrict`: `posts.status = 'restricted'` (the one implementation CrowdSource's decisions
 *    use), remembering the status it had.
 *  - `geo_restrict`: a `post_geo_restrictions` row; the status does not change (serving paths
 *    read the row, `postHydration/viewerContext.ts`).
 *  - `restore`: undoes the directive named by `supersedesId`: puts the status back (unless
 *    another directive still restricts the post, or the status was already restricted when the
 *    directive came) or lifts the geo restriction.
 *
 * Outcomes (the ack's): `applied` = something changed; `already` = it was in that state, the
 * directive expired, or it is not Mention's to apply (an `account` directive: Oxy owns accounts,
 * Mention records it and never acts); `not_found` = the entity does not exist here.
 */

/** The facts an ack must carry for a post: who wrote it and the Oxy files it shows. */
export interface PostAckFacts {
  author?: { userId: string };
  files?: { fileId: string }[];
}

export interface DirectiveResult {
  outcome: DirectiveOutcome;
  appliedAt: Date;
  /** Present for a post directive whose post exists. */
  facts: PostAckFacts;
  /** The directive had been applied before: nothing was written now. */
  replayed: boolean;
}

const POST_ENTITY = 'post';

/** Upper-case alpha-2 codes, unique and valid: what Mention stores and compares. */
export function normalizeCountries(countries: readonly string[] | null | undefined): string[] {
  const codes = new Set<string>();
  for (const country of countries ?? []) {
    const code = country.trim().toUpperCase();
    if (/^[A-Z]{2}$/.test(code)) codes.add(code);
  }
  return [...codes];
}

/** The post's author and Oxy files, for an ack. Empty for a post that is not there. */
export async function readPostAckFacts(
  postId: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<PostAckFacts> {
  const [post] = await db
    .select({ oxyUserId: posts.oxyUserId })
    .from(posts)
    .where(eq(posts.id, postId))
    .limit(1);
  if (!post) return {};
  const media = await db
    .select({ mediaId: postMedia.mediaId })
    .from(postMedia)
    .where(eq(postMedia.postId, postId))
    .orderBy(asc(postMedia.position));
  const fileIds = [...new Set(media.map((row) => row.mediaId).filter(isOxyFileId))].slice(
    0,
    MODERATION_DIRECTIVE_LIMITS.maxAckFiles,
  );
  return {
    ...(post.oxyUserId ? { author: { userId: post.oxyUserId } } : {}),
    files: fileIds.map((fileId) => ({ fileId })),
  };
}

type Tx = Parameters<Parameters<ReturnType<typeof getDb>['transaction']>[0]>[0];

interface Decision {
  outcome: DirectiveOutcome;
  skippedReason?: string;
  previousPostStatus?: PostStatus;
  /** What to tell the caches and the edge once the transaction has committed. */
  after?: 'restricted' | 'moderated';
}

/**
 * The status a `restrict` will put back: the post's own, or — when a directive already
 * restricted it — the status THAT directive remembered, so restoring them in any order ends
 * with the status the post had before any of them. A post restricted by something else
 * (a CrowdSource decision) stays restricted: `restricted`.
 */
async function statusBeforeRestrict(tx: Tx, postId: string, current: PostStatus) {
  if (current !== 'restricted') return current;
  const [earlier] = await tx
    .select({ previous: appliedModerationDirectives.previousPostStatus })
    .from(appliedModerationDirectives)
    .where(activeRestrictOf(postId))
    .orderBy(asc(appliedModerationDirectives.createdAt), asc(appliedModerationDirectives.id))
    .limit(1);
  return (earlier?.previous as PostStatus | null | undefined) ?? 'restricted';
}

/**
 * The `restrict` directives of a post that restrict it (they found it unrestricted or already
 * restricted: `previous_post_status` is set) and that no `restore` has reversed. The outer
 * table is named in full inside the subquery: a drizzle column there would bind to the inner one.
 */
function activeRestrictOf(postId: string, exceptId?: string) {
  return and(
    eq(appliedModerationDirectives.entityType, POST_ENTITY),
    eq(appliedModerationDirectives.entityId, postId),
    eq(appliedModerationDirectives.action, 'restrict'),
    isNotNull(appliedModerationDirectives.previousPostStatus),
    sql`not exists (select 1 from applied_moderation_directives reversal where reversal.supersedes_id = applied_moderation_directives.id and reversal.action = 'restore')`,
    ...(exceptId ? [ne(appliedModerationDirectives.id, exceptId)] : []),
  );
}

async function decidePost(
  tx: Tx,
  directive: ModerationDirectiveView,
  post: { status: PostStatus },
  now: Date,
): Promise<Decision> {
  const postId = directive.entityId;
  if (directive.action === 'restrict') {
    if (post.status === 'restricted') {
      return {
        outcome: 'already',
        previousPostStatus: await statusBeforeRestrict(tx, postId, post.status),
      };
    }
    await writePostStatus(postId, 'restricted', tx);
    return { outcome: 'applied', previousPostStatus: post.status, after: 'restricted' };
  }

  if (directive.action === 'geo_restrict') {
    const countries = normalizeCountries(directive.scopeCountries);
    if (countries.length === 0) return { outcome: 'already', skippedReason: 'no_countries' };
    await tx
      .insert(postGeoRestrictions)
      .values({ postId, countries, directiveId: directive.id })
      .onConflictDoNothing();
    return { outcome: 'applied', after: 'moderated' };
  }

  // restore
  const reversed = directive.supersedesId
    ? (
        await tx
          .select()
          .from(appliedModerationDirectives)
          .where(eq(appliedModerationDirectives.id, directive.supersedesId))
          .limit(1)
      )[0]
    : undefined;
  if (!reversed) return { outcome: 'already', skippedReason: 'superseded_unknown' };

  if (reversed.action === 'geo_restrict') {
    const lifted = await tx
      .update(postGeoRestrictions)
      .set({ liftedAt: now })
      .where(
        and(eq(postGeoRestrictions.directiveId, reversed.id), isNull(postGeoRestrictions.liftedAt)),
      )
      .returning({ id: postGeoRestrictions.id });
    return lifted.length > 0 ? { outcome: 'applied', after: 'moderated' } : { outcome: 'already' };
  }

  if (reversed.action === 'restrict') {
    const previous = reversed.previousPostStatus as PostStatus | null;
    // Another directive still restricts it, or it was restricted before this one: not this one's to lift.
    const [stillRestricted] = await tx
      .select({ id: appliedModerationDirectives.id })
      .from(appliedModerationDirectives)
      .where(activeRestrictOf(postId, reversed.id))
      .limit(1);
    if (post.status !== 'restricted' || !previous || previous === 'restricted' || stillRestricted)
      return { outcome: 'already' };
    await writePostStatus(postId, previous, tx);
    return { outcome: 'applied', after: 'moderated' };
  }
  return { outcome: 'already', skippedReason: 'superseded_not_reversible' };
}

/**
 * Apply `directive` once. A directive Mention has a row for is not applied again: its facts are
 * read afresh (the ack may be re-sent) and `replayed` says nothing was written.
 */
export async function applyDirective(
  directive: ModerationDirectiveView,
  now: Date = new Date(),
): Promise<DirectiveResult> {
  const db = getDb();
  const isPost = directive.entityType === POST_ENTITY;

  const written = await db.transaction(async (tx) => {
    const claimed = await tx
      .insert(appliedModerationDirectives)
      .values({
        id: directive.id,
        action: directive.action,
        entityType: directive.entityType,
        entityId: directive.entityId,
        supersedesId: directive.supersedesId,
        outcome: 'applied',
        effectiveAt: new Date(directive.effectiveAt),
        expiresAt: directive.expiresAt ? new Date(directive.expiresAt) : null,
        appliedAt: now,
      })
      .onConflictDoNothing()
      .returning({ id: appliedModerationDirectives.id });
    if (claimed.length === 0) return null;

    let decision: Decision;
    let author: string | null = null;
    if (directive.expiresAt && new Date(directive.expiresAt) <= now) {
      decision = { outcome: 'already', skippedReason: 'expired' };
    } else if (!isPost) {
      // Accounts are Oxy's; Mention only records that it was told.
      decision = { outcome: 'already', skippedReason: `${directive.entityType}_not_applied` };
    } else {
      // The post is locked for the rest of the transaction: its status is read and written as one step.
      const [post] = await tx
        .select({ status: posts.status, oxyUserId: posts.oxyUserId })
        .from(posts)
        .where(eq(posts.id, directive.entityId))
        .for('update')
        .limit(1);
      if (!post) {
        decision = { outcome: 'not_found' };
      } else {
        author = post.oxyUserId ?? null;
        decision = await decidePost(tx, directive, post, now);
      }
    }

    await tx
      .update(appliedModerationDirectives)
      .set({
        outcome: decision.outcome,
        skippedReason: decision.skippedReason ?? null,
        previousPostStatus: decision.previousPostStatus ?? null,
        authorOxyUserId: author,
        // The statement is recorded only where the author is known (the directive names it when it can).
        statementId: author ? directive.statementId : null,
      })
      .where(eq(appliedModerationDirectives.id, directive.id));
    return {
      decision,
      ...(isPost ? { facts: await readPostAckFacts(directive.entityId, tx) } : {}),
    };
  });

  if (written === null) {
    const [row] = await db
      .select()
      .from(appliedModerationDirectives)
      .where(eq(appliedModerationDirectives.id, directive.id))
      .limit(1);
    return {
      outcome: row.outcome,
      appliedAt: row.appliedAt,
      facts: isPost && row.outcome !== 'not_found' ? await readPostAckFacts(row.entityId) : {},
      replayed: true,
    };
  }

  if (written.decision.after === 'restricted') await afterPostRestricted(directive.entityId);
  else if (written.decision.after === 'moderated') await afterPostModerated(directive.entityId);
  return {
    outcome: written.decision.outcome,
    appliedAt: now,
    facts: written.decision.outcome === 'not_found' ? {} : (written.facts ?? {}),
    replayed: false,
  };
}

/** Record the statement the ack answered with, for the author the directive named. */
export async function recordDirectiveStatement(
  directiveId: string,
  statementId: string | null | undefined,
): Promise<void> {
  if (!statementId) return;
  await getDb()
    .update(appliedModerationDirectives)
    .set({ statementId })
    .where(
      and(
        eq(appliedModerationDirectives.id, directiveId),
        sql`${appliedModerationDirectives.authorOxyUserId} is not null`,
      ),
    );
}

/**
 * Whether an Oxy `restrict` directive that no `restore` has reversed holds this post restricted.
 * A CrowdSource correction (`ModerationEnforcementService`, `restore`) asks it first: a jury cannot
 * lift a legal order (a takedown, an authority order), only Oxy's own `restore` can.
 */
export async function isPostRestrictedByDirective(
  postId: string,
  db: DatabaseOrTransaction = getDb(),
): Promise<boolean> {
  const [row] = await db
    .select({ id: appliedModerationDirectives.id })
    .from(appliedModerationDirectives)
    .where(activeRestrictOf(postId))
    .limit(1);
  return row !== undefined;
}

/** Whether Mention holds a row for a directive: it has been applied (or recorded) here. */
export async function hasAppliedDirective(directiveId: string): Promise<boolean> {
  const [row] = await getDb()
    .select({ id: appliedModerationDirectives.id })
    .from(appliedModerationDirectives)
    .where(eq(appliedModerationDirectives.id, directiveId))
    .limit(1);
  return row !== undefined;
}
