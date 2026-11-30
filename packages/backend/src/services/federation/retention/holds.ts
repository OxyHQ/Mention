/**
 * Recording `post_retention_holds` (`db/schema/retention.ts`): what keeps an
 * imported post for good when no record of it reaches the post by itself.
 *
 * Two things are held. A stored post somebody here touched through something that
 * is not kept here (a community note, an expiring interaction-log entry). And the
 * ancestors of whatever somebody touched, where the chain is broken: a reply
 * never linked to its parent only NAMES it, and nothing can find such replies
 * from the parent's side (`posts.federation_in_reply_to` has no index). So the
 * walk goes up from the touched post, and holds every URI an unlinked reply on
 * the way names, whether or not its post is here yet.
 */

import { isLiveEntityId } from '@oxy.so/db';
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
  // Sorted: writers holding the same refs then lock them in one order, and do not
  // deadlock.
  const unique = [...new Set(refs.filter(holdable))].sort();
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

/** The stored posts these name: by id, or else by one of their URIs. */
async function findStored(names: readonly string[]): Promise<Link[]> {
  const byId = await loadLinks(names);
  const found = new Set(byId.map((post) => post.id));
  const uris = names.filter((name) => !found.has(name) && !isLiveEntityId(name) && holdable(name));
  const named = [...(await resolveParentUris(uris)).values()].filter((id) => !found.has(id));
  return [...byId, ...(await loadLinks([...new Set(named)]))];
}

/**
 * Hold what these posts answer wherever the chain is broken, and with `keepThem`
 * the posts too. A name no stored post answers to holds nothing: a client can
 * send any string.
 */
export async function holdAnswered(
  names: readonly string[],
  { keepThem }: HoldOptions,
): Promise<void> {
  if (names.length === 0) return;
  let level = await findStored([...new Set(names)]);
  const refs = new Set<string>(keepThem ? level.map((post) => post.id) : []);
  const seen = new Set<string>(level.map((post) => post.id));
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
  /** This part's total disagrees with an earlier one, or with what is imported. */
  contradicts: boolean;
}

async function recordNoteImport(total: number, imported: number, completed: boolean) {
  const saved = await recordAdminScriptCursor(RETENTION_SCRIPT_NAME, NOTE_IMPORT_SCOPE, {
    cursor: String(total),
    scanned: imported,
    completed,
  });
  if (!saved) throw new Error('[retention] could not record the community-note import');
}

/**
 * Hold the posts of these exported note subjects. `total` is the export's size:
 * the import is complete, and deletion allowed, once exactly that many distinct
 * subjects have been imported. Pass the same total with every part.
 *
 * Deletion is closed while a part is imported, and stays closed after one whose
 * total differs from the part before it or is under what is already imported. An
 * export of nothing is what a query without its tenant settings returns, so a
 * total of zero must be confirmed apart.
 */
export async function importCommunityNoteSubjects(
  subjects: readonly string[],
  total: number,
  { confirmEmpty = false }: { confirmEmpty?: boolean } = {},
): Promise<NoteImport> {
  if (total === 0 && !confirmEmpty) {
    throw new Error(
      '[retention] a total of 0 opens deletion with nothing held: confirm that the export, run with its tenant settings, is empty',
    );
  }
  const previous = await readAdminScriptCursor(RETENTION_SCRIPT_NAME, NOTE_IMPORT_SCOPE);
  // Closed first, so a part that fails half way leaves deletion refused.
  await recordNoteImport(total, previous?.scanned ?? 0, false);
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
  const contradicts =
    (previous !== null && Number(previous.cursor) !== total) || row.imported > total;
  const complete = !contradicts && row.imported === total;
  await recordNoteImport(total, row.imported, complete);
  return { imported: row.imported, complete, contradicts };
}
