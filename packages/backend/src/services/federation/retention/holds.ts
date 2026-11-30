/**
 * Recording `post_retention_holds` (`db/schema/retention.ts`): what keeps an
 * imported post for good when no record of it reaches the post by itself.
 *
 * Two things are held. A post somebody here touched through something that is
 * not kept here (a community note, an expiring interaction-log entry). And the
 * ancestors of whatever somebody touched, where the chain is broken: a reply
 * never linked to its parent only NAMES it, and nothing can find such replies
 * from the parent's side (`posts.federation_in_reply_to` has no index). So the
 * walk goes up from the touched post, and holds every URI an unlinked reply on
 * the way names, whether or not its post is here yet.
 */

import { chunk } from '@oxy.so/utils/text';
import { sql } from 'drizzle-orm';
import {
  findPostsByFederatedObjects,
  upstreamPostKey,
} from '../../../connectors/shared/upstreamPostKey';
import { postRetentionHolds } from '../../../db/schema/retention';
import {
  readAdminScriptCursor,
  recordAdminScriptCursor,
} from '../../../scripts/lib/adminScriptCursor';
import { withStatementTimeout } from '../../../utils/withStatementTimeout';
import { textArray } from './facts';
import { RETENTION_LIMITS } from './limits';
import { RETENTION_SCRIPT_NAME } from './night';

/**
 * A remote server chooses the URI a reply names, and one too long for a btree
 * entry fails the insert. No post can be stored under such a URI either: its own
 * URI columns are indexed.
 */
const holdable = (ref: string): boolean =>
  ref.length > 0 && Buffer.byteLength(ref) <= RETENTION_LIMITS.maxHeldRefBytes;

export async function holdRefs(refs: readonly string[]): Promise<void> {
  const unique = [...new Set(refs.filter(holdable))];
  for (const slice of chunk(unique, RETENTION_LIMITS.factsPerStatement)) {
    await withStatementTimeout(RETENTION_LIMITS.statementTimeoutMs, (tx) =>
      tx
        .insert(postRetentionHolds)
        .values(slice.map((ref) => ({ ref })))
        .onConflictDoNothing(),
    );
  }
}

/** The posts naming these web URLs, one index probe each. */
async function findByUrl(uris: readonly string[]): Promise<Array<[string, string]>> {
  if (uris.length === 0) return [];
  // A scalar subquery per URI, so `posts` is never joined.
  const rows = await withStatementTimeout(RETENTION_LIMITS.statementTimeoutMs, (tx) =>
    tx.execute<{ uri: string; id: string | null }>(sql`
      select u.uri, (select w.id from posts w where w.federation_url = u.uri limit 1) as id
      from unnest(${textArray(uris)}) as u(uri)
    `),
  );
  return rows.flatMap((row) => (row.id ? [[row.uri, row.id] as [string, string]] : []));
}

/**
 * The stored post each parent URI names: by activity id or upstream key (the
 * resolver every "is this already here?" gate uses, so a copy that arrived by
 * another transport counts), else by web URL. A URI with no post here is absent.
 */
export async function resolveParentUris(uris: readonly string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  for (const slice of chunk([...new Set(uris)], RETENTION_LIMITS.factsPerStatement)) {
    const stored = await withStatementTimeout(RETENTION_LIMITS.statementTimeoutMs, (tx) =>
      findPostsByFederatedObjects(slice, tx),
    );
    for (const [uri, post] of stored) found.set(uri, post.id);
    for (const [uri, id] of await findByUrl(slice.filter((uri) => !found.has(uri)))) {
      found.set(uri, id);
    }
  }
  return found;
}

interface Link {
  id: string;
  parentPostId: string | null;
  /** The quoted and reposted posts. */
  referred: string[];
  inReplyTo: string | null;
}

async function loadLinks(ids: readonly string[]): Promise<Link[]> {
  const links: Link[] = [];
  for (const slice of chunk([...ids], RETENTION_LIMITS.factsPerStatement)) {
    const rows = await withStatementTimeout(RETENTION_LIMITS.statementTimeoutMs, (tx) =>
      tx.execute<{
        id: string;
        parent_post_id: string | null;
        quote_of: string | null;
        repost_of: string | null;
        in_reply_to: string | null;
      }>(sql`
        select id, parent_post_id, quote_of, repost_of, federation_in_reply_to as in_reply_to
        from posts where id = any(${textArray(slice)})
      `),
    );
    links.push(
      ...rows.map((row) => ({
        id: row.id,
        parentPostId: row.parent_post_id,
        referred: [row.quote_of, row.repost_of].flatMap((id) => id ?? []),
        inReplyTo: row.in_reply_to,
      })),
    );
  }
  return links;
}

export interface HoldOptions {
  /** Hold the posts themselves too: what touched them is not recorded here. */
  keepThem: boolean;
}

/**
 * Hold what `postIds` answer wherever the chain is broken, and with `keepThem`
 * the posts too. Ids naming no post here are held as they are (`keepThem`).
 */
export async function holdAnswered(
  postIds: readonly string[],
  { keepThem }: HoldOptions,
): Promise<void> {
  if (postIds.length === 0) return;
  const refs = new Set<string>(keepThem ? postIds : []);
  const seen = new Set<string>(postIds);
  let level = await loadLinks([...seen]);
  for (
    let depth = 0;
    level.length > 0 && depth < RETENTION_LIMITS.conversation.maxDepth;
    depth += 1
  ) {
    const unlinked = level.filter((post) => !post.parentPostId && post.inReplyTo);
    const parents = await resolveParentUris(unlinked.flatMap((post) => post.inReplyTo ?? []));
    const above = level.flatMap((post) =>
      post.parentPostId ? [post.parentPostId, ...post.referred] : post.referred,
    );
    for (const { inReplyTo } of unlinked) {
      if (!inReplyTo) continue;
      refs.add(inReplyTo);
      const key = upstreamPostKey(inReplyTo);
      if (key) refs.add(key);
      const parent = parents.get(inReplyTo);
      if (parent) {
        refs.add(parent);
        above.push(parent);
      }
    }
    const next = [...new Set(above)].filter((id) => !seen.has(id));
    for (const id of next) seen.add(id);
    level = await loadLinks(next);
  }
  await holdRefs([...refs]);
}

// ── Community notes written before holds were recorded ─────────────────────

/**
 * CrowdSource holds those notes and lists their subjects to no app: an operator
 * exports them (`docs/federation-behaviors.md`) and imports them here. A subject
 * held this way is named by {@link NOTE_IMPORT_PREFIX} too, so the import can
 * count itself.
 */
const NOTE_IMPORT_PREFIX = 'note-export:';
const NOTE_IMPORT_SCOPE = 'holds:community-notes';

/** Whether every earlier note's post is held: until then nothing is deleted. */
export async function communityNotesImported(): Promise<boolean> {
  const cursor = await readAdminScriptCursor(RETENTION_SCRIPT_NAME, NOTE_IMPORT_SCOPE);
  return Boolean(cursor?.completedAt);
}

export interface NoteImport {
  /** Subjects of this and every earlier import. */
  imported: number;
  /** Whether that is all the export holds. */
  complete: boolean;
}

/**
 * Hold the posts of these exported note subjects. `total` is the export's size:
 * the import is complete, and deletion allowed, once exactly that many distinct
 * subjects have been imported. Pass the same total with every part.
 */
export async function importCommunityNoteSubjects(
  subjects: readonly string[],
  total: number,
): Promise<NoteImport> {
  for (const slice of chunk([...new Set(subjects)], RETENTION_LIMITS.factsPerStatement)) {
    await holdAnswered(slice, { keepThem: true });
    await holdRefs(slice.map((subject) => `${NOTE_IMPORT_PREFIX}${subject}`));
  }
  const [row] = await withStatementTimeout(RETENTION_LIMITS.statementTimeoutMs, (tx) =>
    tx.execute<{ imported: number }>(sql`
      select count(*)::int as imported from post_retention_holds
      where starts_with(ref, ${NOTE_IMPORT_PREFIX})
    `),
  );
  const complete = row.imported === total;
  if (complete) {
    const saved = await recordAdminScriptCursor(RETENTION_SCRIPT_NAME, NOTE_IMPORT_SCOPE, {
      cursor: String(total),
      scanned: row.imported,
      completed: true,
    });
    if (!saved) throw new Error('[retention] could not record the community-note import');
  }
  return { imported: row.imported, complete };
}
